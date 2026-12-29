/**
 * Circuit Breaker utility with CLOSED -> OPEN -> HALF_OPEN state machine
 * for protecting outbound calls to third-party APIs and microservices.
 */

class CircuitOpenError extends Error {
  constructor(serviceName, nextAttemptAt) {
    const retryAfterSeconds = Math.max(1, Math.ceil((nextAttemptAt - Date.now()) / 1000));
    super(`${serviceName} circuit breaker is open. Retry after ${retryAfterSeconds}s.`);
    this.name = 'CircuitOpenError';
    this.code = 'CIRCUIT_OPEN';
    this.serviceName = serviceName;
    this.status = 503;
    this.statusCode = 503;
    this.exposed = true;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function defaultIsFailure(err) {
  if (!err) return false;
  // Don't trip circuit for deterministic 4xx client/validation errors (except 429 rate limits)
  const status = err.statusCode || err.status || err.response?.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408) {
    return false;
  }
  return true;
}

class CircuitBreaker {
  constructor(options = {}) {
    this.name = options.name || 'external-service';
    this.failureThreshold = Math.max(1, Number(options.failureThreshold) || 5);
    this.resetTimeoutMs = Math.max(100, Number(options.resetTimeoutMs) || 30000);
    this.halfOpenMaxProbes = Math.max(1, Number(options.halfOpenMaxProbes) || 1);
    this.isFailure = typeof options.isFailure === 'function' ? options.isFailure : defaultIsFailure;

    this.state = 'CLOSED';
    this.failureCount = 0;
    this.successCount = 0;
    this.totalFailures = 0;
    this.totalSuccesses = 0;
    this.totalRejected = 0;
    this.halfOpenInFlight = 0;
    this.openedAt = null;
    this.nextAttemptAt = 0;
    this.lastFailureAt = null;
    this.lastSuccessAt = null;
    this.lastError = null;
  }

  _syncHalfOpenState() {
    if (this.state === 'OPEN' && Date.now() >= this.nextAttemptAt) {
      this.state = 'HALF_OPEN';
      this.halfOpenInFlight = 0;
    }
  }

  canRequest() {
    this._syncHalfOpenState();
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') return false;
    return this.halfOpenInFlight < this.halfOpenMaxProbes;
  }

  beginRequest() {
    this._syncHalfOpenState();
    if (this.state === 'OPEN') {
      this.totalRejected += 1;
      throw new CircuitOpenError(this.name, this.nextAttemptAt);
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenInFlight >= this.halfOpenMaxProbes) {
        this.totalRejected += 1;
        throw new CircuitOpenError(this.name, Date.now() + 1000);
      }
      this.halfOpenInFlight += 1;
      return true;
    }
    return false;
  }

  recordSuccess() {
    const wasHalfOpen = this.state === 'HALF_OPEN';
    if (wasHalfOpen && this.halfOpenInFlight > 0) {
      this.halfOpenInFlight -= 1;
    }
    this.state = 'CLOSED';
    this.failureCount = 0;
    this.successCount += 1;
    this.totalSuccesses += 1;
    this.openedAt = null;
    this.nextAttemptAt = 0;
    this.lastSuccessAt = new Date();
  }

  recordFailure(err, wasHalfOpenProbe = false) {
    if ((wasHalfOpenProbe || this.state === 'HALF_OPEN') && this.halfOpenInFlight > 0) {
      this.halfOpenInFlight -= 1;
    }

    if (!this.isFailure(err)) {
      // If a HALF_OPEN probe got a clean 4xx business error, the upstream is reachable -> close circuit
      if (this.state === 'HALF_OPEN') {
        this.state = 'CLOSED';
        this.failureCount = 0;
        this.openedAt = null;
        this.nextAttemptAt = 0;
      }
      return;
    }

    this.totalFailures += 1;
    this.lastFailureAt = new Date();
    this.lastError = err?.message ? String(err.message).slice(0, 200) : 'Upstream error';

    if (this.state === 'HALF_OPEN') {
      this._tripOpen();
      return;
    }

    this.failureCount += 1;
    if (this.failureCount >= this.failureThreshold) {
      this._tripOpen();
    }
  }

  _tripOpen() {
    this.state = 'OPEN';
    this.openedAt = new Date();
    this.nextAttemptAt = Date.now() + this.resetTimeoutMs;
  }

  async execute(fn) {
    const isProbe = this.beginRequest();
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure(err, isProbe);
      throw err;
    }
  }

  reset() {
    this.state = 'CLOSED';
    this.failureCount = 0;
    this.halfOpenInFlight = 0;
    this.openedAt = null;
    this.nextAttemptAt = 0;
    this.lastError = null;
  }

  getState() {
    this._syncHalfOpenState();
    return {
      name: this.name,
      state: this.state,
      failureCount: this.failureCount,
      failureThreshold: this.failureThreshold,
      resetTimeoutMs: this.resetTimeoutMs,
      totalSuccesses: this.totalSuccesses,
      totalFailures: this.totalFailures,
      totalRejected: this.totalRejected,
      openedAt: this.openedAt,
      nextAttemptAt: this.state === 'OPEN' ? new Date(this.nextAttemptAt) : null,
      lastFailureAt: this.lastFailureAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError
    };
  }
}

const breakerRegistry = new Map();

function getCircuitBreaker(name, options = {}) {
  if (!breakerRegistry.has(name)) {
    breakerRegistry.set(name, new CircuitBreaker({ name, ...options }));
  } else if (options && (options.failureThreshold || options.resetTimeoutMs)) {
    const existing = breakerRegistry.get(name);
    if (options.failureThreshold) existing.failureThreshold = Math.max(1, Number(options.failureThreshold));
    if (options.resetTimeoutMs) existing.resetTimeoutMs = Math.max(100, Number(options.resetTimeoutMs));
  }
  return breakerRegistry.get(name);
}

function getAllCircuitBreakerStates() {
  const states = {};
  for (const [name, breaker] of breakerRegistry.entries()) {
    states[name] = breaker.getState();
  }
  return states;
}

function resetCircuitBreaker(name) {
  const breaker = breakerRegistry.get(name);
  if (breaker) breaker.reset();
}

function resetAllCircuitBreakers() {
  for (const breaker of breakerRegistry.values()) {
    breaker.reset();
  }
}

module.exports = {
  CircuitBreaker,
  CircuitOpenError,
  getCircuitBreaker,
  getAllCircuitBreakerStates,
  resetCircuitBreaker,
  resetAllCircuitBreakers
};
