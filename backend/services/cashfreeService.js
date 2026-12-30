const { Cashfree, CFEnvironment } = require('cashfree-pg');
const { getCircuitBreaker } = require('../utils/circuitBreaker');
const logger = require('../utils/logger');

const DEFAULT_TIMEOUT_MS = Math.max(3000, Number(process.env.CASHFREE_TIMEOUT_MS) || 12000);

const cashfreeBreaker = getCircuitBreaker('cashfree_pg', {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
  halfOpenMaxProbes: 1
});

function getCashfreeCredentials() {
  const appId = String(process.env.CASHFREE_APP_ID || '').trim();
  const secretKey = String(process.env.CASHFREE_SECRET_KEY || '').trim();
  return { appId, secretKey };
}

function isCashfreeConfigured() {
  const { appId, secretKey } = getCashfreeCredentials();
  return Boolean(appId && secretKey);
}

function getCashfreeMode() {
  const raw = String(process.env.CASHFREE_ENV || '').trim().toLowerCase();
  if (raw === 'production' || raw === 'prod') return 'production';
  if (raw === 'sandbox' || raw === 'test') return 'sandbox';
  const { appId } = getCashfreeCredentials();
  if (/^TEST/i.test(appId)) return 'sandbox';
  return process.env.NODE_ENV === 'production' ? 'production' : 'sandbox';
}

function createCashfreeClient() {
  const { appId, secretKey } = getCashfreeCredentials();
  if (!appId || !secretKey) {
    const err = new Error('Cashfree payment gateway is not configured');
    err.status = 503;
    err.exposed = true;
    throw err;
  }

  const mode = getCashfreeMode();
  const env = mode === 'production' ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX;
  const client = new Cashfree(env, appId, secretKey);

  const apiVersion = String(process.env.CASHFREE_API_VERSION || '').trim();
  if (apiVersion) {
    client.XApiVersion = apiVersion;
  }

  return client;
}

function normalizeCashfreeError(err, operation) {
  const status = err?.response?.status || err?.statusCode || err?.status;
  const cfMessage = err?.response?.data?.message || err?.message || 'Cashfree request failed';
  const cfCode = err?.response?.data?.code || err?.code || 'CASHFREE_ERROR';

  logger.warn('Cashfree gateway call failed', {
    operation,
    status: status || undefined,
    code: cfCode
  });

  if (err?.name === 'CircuitOpenError') {
    return err;
  }

  const wrapped = new Error(
    status && status >= 400 && status < 500
      ? `Payment gateway rejected the request: ${cfMessage}`
      : 'Payment gateway is temporarily unavailable. Please try again shortly.'
  );
  wrapped.status = status && status >= 400 && status < 500 ? status : (status === 408 || err?.code === 'ECONNABORTED' ? 504 : 502);
  wrapped.statusCode = wrapped.status;
  wrapped.code = cfCode;
  wrapped.exposed = true;
  return wrapped;
}

async function runWithTimeoutAndBreaker(operation, fn) {
  const timeoutMs = DEFAULT_TIMEOUT_MS;
  try {
    return await cashfreeBreaker.execute(async () => {
      let timer;
      try {
        return await Promise.race([
          fn(timeoutMs),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error(`Cashfree ${operation} timed out after ${timeoutMs}ms`);
              err.status = 504;
              err.statusCode = 504;
              err.code = 'ECONNABORTED';
              reject(err);
            }, timeoutMs);
            if (typeof timer.unref === 'function') timer.unref();
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    });
  } catch (err) {
    throw normalizeCashfreeError(err, operation);
  }
}

async function createCashfreeOrder({
  gatewayOrderId,
  amount,
  customer,
  returnUrl,
  notifyUrl,
  orderNote
}) {
  const client = createCashfreeClient();

  const customerDetails = {
    customer_id: String(customer.id),
    customer_phone: String(customer.phone)
  };
  if (customer.name) customerDetails.customer_name = String(customer.name).slice(0, 100);
  if (customer.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customer.email))) {
    customerDetails.customer_email = String(customer.email).trim();
  }

  const orderMeta = {};
  if (returnUrl) orderMeta.return_url = returnUrl;
  if (notifyUrl) orderMeta.notify_url = notifyUrl;

  const request = {
    order_id: gatewayOrderId,
    order_amount: Number(amount),
    order_currency: 'INR',
    customer_details: customerDetails,
    ...(Object.keys(orderMeta).length > 0 ? { order_meta: orderMeta } : {}),
    ...(orderNote ? { order_note: String(orderNote).slice(0, 200) } : {})
  };

  const response = await runWithTimeoutAndBreaker('create_order', (timeoutMs) =>
    client.PGCreateOrder(request, undefined, gatewayOrderId, { timeout: timeoutMs })
  );

  const data = response?.data || {};
  if (!data.payment_session_id) {
    const err = new Error('Cashfree did not return a payment session');
    err.status = 502;
    err.exposed = true;
    throw err;
  }

  return {
    gatewayOrderId: data.order_id || gatewayOrderId,
    paymentSessionId: data.payment_session_id,
    orderStatus: data.order_status || 'ACTIVE',
    cfOrderId: data.cf_order_id ? String(data.cf_order_id) : undefined
  };
}

async function fetchCashfreeOrder(gatewayOrderId) {
  const client = createCashfreeClient();
  const response = await runWithTimeoutAndBreaker('fetch_order', (timeoutMs) =>
    client.PGFetchOrder(String(gatewayOrderId), undefined, undefined, { timeout: timeoutMs })
  );
  return response?.data || null;
}

async function fetchCashfreePayments(gatewayOrderId) {
  const client = createCashfreeClient();
  const response = await runWithTimeoutAndBreaker('fetch_payments', (timeoutMs) =>
    client.PGOrderFetchPayments(String(gatewayOrderId), undefined, undefined, { timeout: timeoutMs })
  );
  return Array.isArray(response?.data) ? response.data : [];
}

function verifyCashfreeWebhookSignature(signature, rawBody, timestamp) {
  if (!signature || !timestamp || typeof rawBody !== 'string' || !rawBody.length) {
    const err = new Error('Missing Cashfree webhook signature headers or payload');
    err.status = 400;
    err.exposed = true;
    throw err;
  }

  const client = createCashfreeClient();
  return client.PGVerifyWebhookSignature(String(signature), rawBody, String(timestamp));
}

function mapCashfreePaymentMethod(cfPayment = {}) {
  const group = String(cfPayment.payment_group || '').toLowerCase();
  if (group.includes('upi')) {
    return { paymentMethod: 'upi', paymentMode: 'upi' };
  }
  if (group.includes('credit_card')) {
    return { paymentMethod: 'card', paymentMode: 'credit_card' };
  }
  if (group.includes('debit_card')) {
    return { paymentMethod: 'card', paymentMode: 'debit_card' };
  }
  if (group.includes('card')) {
    return { paymentMethod: 'card', paymentMode: 'debit_card' };
  }
  if (group.includes('net_banking')) {
    return { paymentMethod: 'bank_transfer', paymentMode: 'net_banking' };
  }
  if (group.includes('wallet')) {
    return { paymentMethod: 'upi', paymentMode: 'wallet' };
  }
  return {};
}

module.exports = {
  cashfreeBreaker,
  isCashfreeConfigured,
  getCashfreeMode,
  createCashfreeOrder,
  fetchCashfreeOrder,
  fetchCashfreePayments,
  verifyCashfreeWebhookSignature,
  mapCashfreePaymentMethod
};
