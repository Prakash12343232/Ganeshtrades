const axios = require('axios');
const mongoose = require('mongoose');
const { normalizeMobile } = require('./security');
const { getCircuitBreaker, CircuitOpenError } = require('./circuitBreaker');

const GRAPH_API_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v20.0';
const whatsappBreaker = getCircuitBreaker('whatsapp_cloud_api', {
  failureThreshold: 5,
  resetTimeoutMs: 30000
});

function getWhatsAppConfig() {
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  return {
    accessToken,
    phoneNumberId,
    configured: Boolean(accessToken && phoneNumberId)
  };
}

function isWhatsAppConfigured() {
  return getWhatsAppConfig().configured;
}

function isTransientWhatsAppError(err) {
  if (err instanceof CircuitOpenError) return true;
  const status = err?.response?.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408) {
    return false;
  }
  return true;
}

async function queueRetryNotification(params, targetMeta = {}) {
  if (mongoose.connection?.readyState !== 1) return null;
  try {
    const { enqueueJob } = require('../services/jobQueue');
    const { job } = await enqueueJob(
      'whatsapp_notification',
      {
        mobile: params.mobile,
        hasConsent: Boolean(params.hasConsent),
        text: params.text,
        templateName: params.templateName || '',
        templateParams: params.templateParams || [],
        targetModel: targetMeta.targetModel || null,
        targetId: targetMeta.targetId || null
      },
      { maxAttempts: 4, backoffMs: 5000, delayMs: 2000 }
    );
    return job._id ? String(job._id) : null;
  } catch {
    return null;
  }
}

/**
 * Send a message via Official Meta WhatsApp Business Cloud API.
 * Protected by a circuit breaker and auto-queues transient failures for retry.
 */
async function sendWhatsAppMessage({
  mobile,
  hasConsent = false,
  text,
  templateName = '',
  templateParams = [],
  skipAutoRetryQueue = false,
  targetModel = null,
  targetId = null
}) {
  const attemptedAt = new Date();
  const { accessToken, phoneNumberId, configured } = getWhatsAppConfig();

  if (!hasConsent) {
    return {
      attempted: false,
      sent: false,
      status: 'skipped_no_consent',
      configured,
      provider: 'whatsapp_cloud_api',
      messageId: null,
      error: 'Customer has not opted in to WhatsApp notifications',
      attemptedAt
    };
  }

  const normalized = normalizeMobile(mobile);
  if (!normalized) {
    return {
      attempted: false,
      sent: false,
      status: 'invalid_number',
      configured,
      provider: 'whatsapp_cloud_api',
      messageId: null,
      error: 'Valid 10-digit Indian mobile number is required for WhatsApp delivery',
      attemptedAt
    };
  }

  if (!configured) {
    return {
      attempted: false,
      sent: false,
      status: 'not_configured',
      configured: false,
      provider: 'whatsapp_cloud_api',
      messageId: null,
      error: 'WhatsApp Business Cloud API is not configured (set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID)',
      attemptedAt
    };
  }

  const to = `91${normalized}`;
  const trimmedTemplate = (templateName || '').trim();
  const payload = trimmedTemplate
    ? {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
          name: trimmedTemplate,
          language: { code: process.env.WHATSAPP_TEMPLATE_LANG || 'en' },
          ...(Array.isArray(templateParams) && templateParams.length > 0
            ? {
                components: [
                  {
                    type: 'body',
                    parameters: templateParams.map((val) => ({ type: 'text', text: String(val) }))
                  }
                ]
              }
            : {})
        }
      }
    : {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body: String(text || '').slice(0, 4096) }
      };

  try {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`;
    const response = await whatsappBreaker.execute(() =>
      axios.post(url, payload, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 10000
      })
    );

    const messageId = response?.data?.messages?.[0]?.id || null;
    if (!messageId) {
      return {
        attempted: true,
        sent: false,
        status: 'failed',
        configured: true,
        provider: 'whatsapp_cloud_api',
        messageId: null,
        error: 'WhatsApp Cloud API did not return a message ID',
        attemptedAt
      };
    }

    return {
      attempted: true,
      sent: true,
      status: 'sent',
      configured: true,
      provider: 'whatsapp_cloud_api',
      messageId,
      error: null,
      attemptedAt
    };
  } catch (err) {
    const isCircuitOpen = err instanceof CircuitOpenError;
    const retryable = isTransientWhatsAppError(err);
    const apiErr = err?.response?.data?.error?.message || err?.message || 'WhatsApp delivery error';

    let retryJobId = null;
    if (retryable && !skipAutoRetryQueue) {
      retryJobId = await queueRetryNotification(
        { mobile: normalized, hasConsent, text, templateName, templateParams },
        { targetModel, targetId }
      );
    }

    return {
      attempted: !isCircuitOpen,
      sent: false,
      status: isCircuitOpen ? 'circuit_open' : 'failed',
      configured: true,
      provider: 'whatsapp_cloud_api',
      messageId: null,
      error: apiErr,
      retryable,
      retryQueued: Boolean(retryJobId),
      retryJobId,
      attemptedAt
    };
  }
}

module.exports = {
  getWhatsAppConfig,
  isWhatsAppConfigured,
  sendWhatsAppMessage
};
