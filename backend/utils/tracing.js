const crypto = require('crypto');
const otel = require('@opentelemetry/api');
const { W3CTraceContextPropagator } = require('@opentelemetry/core');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } = require('@opentelemetry/semantic-conventions');
const {
  NodeTracerProvider,
  SimpleSpanProcessor,
  BatchSpanProcessor,
  InMemorySpanExporter
} = require('@opentelemetry/sdk-trace-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const logger = require('./logger');
const { INSTANCE_ID } = require('./distributedLock');

let provider = null;
let memoryExporter = null;
let initialized = false;

function initTracing() {
  if (initialized) {
    return { provider, memoryExporter };
  }

  const spanProcessors = [];

  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/+$/, '');
    const traceUrl = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint}/v1/traces`;
    const exporter = new OTLPTraceExporter({
      url: traceUrl,
      timeoutMillis: Number(process.env.OTEL_EXPORTER_TIMEOUT_MS) || 5000
    });
    spanProcessors.push(new BatchSpanProcessor(exporter));
  }

  // Keep an in-memory span buffer in test mode or when explicitly enabled for diagnostics
  if (process.env.NODE_ENV === 'test' || process.env.OTEL_IN_MEMORY_EXPORTER === 'true') {
    memoryExporter = new InMemorySpanExporter();
    spanProcessors.push(new SimpleSpanProcessor(memoryExporter));
  }

  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || 'ganesh-trades-api',
      [ATTR_SERVICE_VERSION]: '1.0.0',
      'deployment.environment': process.env.NODE_ENV || 'development',
      'service.instance.id': INSTANCE_ID
    }),
    spanProcessors
  });

  provider.register({
    propagator: new W3CTraceContextPropagator()
  });

  initialized = true;
  return { provider, memoryExporter };
}

function getTracer(name = 'ganesh-trades-api') {
  if (!initialized) initTracing();
  return otel.trace.getTracer(name, '1.0.0');
}

function getInMemorySpans() {
  return memoryExporter ? memoryExporter.getFinishedSpans() : [];
}

function resetInMemorySpans() {
  if (memoryExporter) {
    memoryExporter.reset();
  }
}

async function shutdownTracing() {
  if (provider) {
    await provider.shutdown().catch(() => {});
  }
}

/**
 * Express middleware that:
 * 1) Extracts incoming W3C `traceparent` / `tracestate`
 * 2) Starts an OpenTelemetry SERVER span per request
 * 3) Propagates `requestId`, `traceId`, `spanId`, `instanceId` into AsyncLocalStorage logger context
 * 4) Sets `X-Request-Id` and `X-Trace-Id` response headers
 */
function tracingMiddleware(req, res, next) {
  if (!initialized) initTracing();
  const tracer = getTracer('http.server');

  const requestId = req.get('x-request-id') || crypto.randomUUID();
  req.requestId = requestId;

  const extractedCtx = otel.propagation.extract(otel.context.active(), req.headers);
  const pathOnly = String(req.originalUrl || req.url || '/').split('?')[0];

  const span = tracer.startSpan(
    `${req.method} ${pathOnly}`,
    {
      kind: otel.SpanKind.SERVER,
      attributes: {
        'http.method': req.method,
        'http.target': pathOnly,
        'http.scheme': req.protocol || 'http',
        'http.request_id': requestId,
        'gt.instance_id': INSTANCE_ID
      }
    },
    extractedCtx
  );

  const spanContext = span.spanContext();
  req.traceId = spanContext.traceId;
  req.spanId = spanContext.spanId;
  res.setHeader('X-Request-Id', requestId);
  if (spanContext && otel.isSpanContextValid(spanContext)) {
    res.setHeader('X-Trace-Id', spanContext.traceId);
  }

  const activeCtx = otel.trace.setSpan(extractedCtx, span);
  const startNs = process.hrtime.bigint();
  let ended = false;

  const finishSpan = (errorMessage = null) => {
    if (ended) return;
    ended = true;
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const routePattern = req.route?.path ? `${req.baseUrl || ''}${req.route.path}` : pathOnly;
    span.setAttribute('http.route', routePattern);
    span.setAttribute('http.status_code', res.statusCode || 0);
    span.setAttribute('http.duration_ms', Math.round(durationMs * 100) / 100);

    if (errorMessage || res.statusCode >= 500) {
      span.setStatus({
        code: otel.SpanStatusCode.ERROR,
        message: errorMessage || `HTTP ${res.statusCode}`
      });
    } else {
      span.setStatus({ code: otel.SpanStatusCode.OK });
    }
    span.end();
  };

  res.on('finish', () => finishSpan());
  res.on('close', () => {
    if (!res.writableEnded) {
      finishSpan('client_closed');
    }
  });

  return otel.context.with(activeCtx, () =>
    logger.runWithLogContext(
      {
        requestId,
        instanceId: INSTANCE_ID,
        traceId: spanContext.traceId,
        spanId: spanContext.spanId
      },
      () => next()
    )
  );
}

/**
 * Run an async operation inside a child OpenTelemetry span.
 */
async function withSpan(name, attributes = {}, fn, kind = otel.SpanKind.INTERNAL) {
  const tracer = getTracer('ganesh-trades-api');
  return tracer.startActiveSpan(name, { kind, attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: otel.SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: otel.SpanStatusCode.ERROR, message: err.message });
      throw err;
    } finally {
      span.end();
    }
  });
}

/**
 * Inject active W3C `traceparent` + `X-Request-Id` into outgoing HTTP headers.
 */
function injectTraceHeaders(headers = {}) {
  const carrier = { ...headers };
  otel.propagation.inject(otel.context.active(), carrier);
  const ctx = logger.getLogContext();
  if (ctx?.requestId && !carrier['X-Request-Id'] && !carrier['x-request-id']) {
    carrier['X-Request-Id'] = ctx.requestId;
  }
  return carrier;
}

/**
 * Attach OpenTelemetry CLIENT span instrumentation + traceparent propagation to an Axios instance.
 */
function instrumentAxios(axiosInstance) {
  if (
    !axiosInstance ||
    !axiosInstance.interceptors ||
    !axiosInstance.interceptors.request ||
    typeof axiosInstance.interceptors.request.use !== 'function' ||
    axiosInstance.__otelInstrumented
  ) {
    return axiosInstance;
  }
  axiosInstance.__otelInstrumented = true;

  axiosInstance.interceptors.request.use((config) => {
    const method = String(config.method || 'GET').toUpperCase();
    let targetHost = 'external';
    let targetPath = String(config.url || '');
    try {
      const parsed = new URL(config.url, config.baseURL || 'http://localhost');
      targetHost = parsed.host;
      targetPath = parsed.pathname;
    } catch {
      // keep raw path
    }

    const tracer = getTracer('http.client');
    const span = tracer.startSpan(`HTTP ${method} ${targetHost}${targetPath}`, {
      kind: otel.SpanKind.CLIENT,
      attributes: {
        'http.method': method,
        'net.peer.name': targetHost,
        'url.path': targetPath
      }
    });

    const spanCtx = otel.trace.setSpan(otel.context.active(), span);
    config.headers = config.headers || {};
    otel.propagation.inject(spanCtx, config.headers);
    const logCtx = logger.getLogContext();
    if (logCtx?.requestId && !config.headers['X-Request-Id']) {
      config.headers['X-Request-Id'] = logCtx.requestId;
    }
    config.__otelSpan = span;
    return config;
  });

  axiosInstance.interceptors.response.use(
    (response) => {
      const span = response?.config?.__otelSpan;
      if (span) {
        span.setAttribute('http.status_code', response.status);
        span.setStatus({ code: otel.SpanStatusCode.OK });
        span.end();
      }
      return response;
    },
    (error) => {
      const span = error?.config?.__otelSpan;
      if (span) {
        if (error?.response?.status) {
          span.setAttribute('http.status_code', error.response.status);
        }
        span.setStatus({ code: otel.SpanStatusCode.ERROR, message: error?.message || 'HTTP client error' });
        span.end();
      }
      return Promise.reject(error);
    }
  );

  return axiosInstance;
}

const DB_QUERY_OPS = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'countDocuments',
  'distinct',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany'
];

/**
 * Global Mongoose plugin creating child DB spans (`db.system = mongodb`) when an HTTP/trace context is active.
 */
function mongooseTracingPlugin(schema) {
  for (const op of DB_QUERY_OPS) {
    schema.pre(op, function preTraceQuery() {
      const activeSpan = otel.trace.getSpan(otel.context.active());
      if (!activeSpan) return;
      const collectionName = this.mongooseCollection?.collectionName || this.model?.collection?.collectionName || 'unknown';
      const tracer = getTracer('mongoose');
      this.__otelSpan = tracer.startSpan(`mongodb.${op} ${collectionName}`, {
        kind: otel.SpanKind.CLIENT,
        attributes: {
          'db.system': 'mongodb',
          'db.operation': op,
          'db.collection.name': collectionName
        }
      });
    });

    schema.post(op, function postTraceQuery(_res, next) {
      if (this.__otelSpan) {
        this.__otelSpan.setStatus({ code: otel.SpanStatusCode.OK });
        this.__otelSpan.end();
        this.__otelSpan = null;
      }
      if (typeof next === 'function') next();
    });
  }

  schema.pre('aggregate', function preTraceAgg() {
    const activeSpan = otel.trace.getSpan(otel.context.active());
    if (!activeSpan) return;
    const collectionName = this._model?.collection?.collectionName || 'unknown';
    const tracer = getTracer('mongoose');
    this.__otelSpan = tracer.startSpan(`mongodb.aggregate ${collectionName}`, {
      kind: otel.SpanKind.CLIENT,
      attributes: {
        'db.system': 'mongodb',
        'db.operation': 'aggregate',
        'db.collection.name': collectionName
      }
    });
  });

  schema.post('aggregate', function postTraceAgg(_res, next) {
    if (this.__otelSpan) {
      this.__otelSpan.setStatus({ code: otel.SpanStatusCode.OK });
      this.__otelSpan.end();
      this.__otelSpan = null;
    }
    if (typeof next === 'function') next();
  });
}

module.exports = {
  initTracing,
  getTracer,
  getInMemorySpans,
  resetInMemorySpans,
  shutdownTracing,
  tracingMiddleware,
  withSpan,
  injectTraceHeaders,
  instrumentAxios,
  mongooseTracingPlugin
};
