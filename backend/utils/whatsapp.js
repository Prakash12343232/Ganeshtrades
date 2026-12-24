const axios = require('axios');
const { normalizeMobile } = require('./security');

const GRAPH_API_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v20.0';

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

/**
 * Send a message via Official Meta WhatsApp Business Cloud API.
 * Never simulates success when unconfigured or when consent is absent.
 *
 * @param {object} params
 * @param {string} params.mobile - 10-digit Indian mobile number
 * @param {boolean} params.hasConsent - explicit customer WhatsApp opt-in
 * @param {string} params.text - message body
 * @param {string} [params.templateName] - optional approved Meta template name
 * @param {string[]} [params.templateParams] - optional template body parameters
 * @returns {Promise<{attempted: boolean, sent: boolean, status: string, configured: boolean, provider: string, messageId: string|null, error: string|null, attemptedAt: Date}>}
 */
async function sendWhatsAppMessage({
  mobile,
  hasConsent = false,
  text,
  templateName = '',
  templateParams = []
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
    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      timeout: 10000
    });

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
    const apiErr = err?.response?.data?.error?.message || err?.message || 'WhatsApp delivery error';
    return {
      attempted: true,
      sent: false,
      status: 'failed',
      configured: true,
      provider: 'whatsapp_cloud_api',
      messageId: null,
      error: apiErr,
      attemptedAt
    };
  }
}

module.exports = {
  getWhatsAppConfig,
  isWhatsAppConfigured,
  sendWhatsAppMessage
};
