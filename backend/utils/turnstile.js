const axios = require('axios');

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function getTurnstileSecret() {
  return (process.env.TURNSTILE_SECRET_KEY || '').trim();
}

function isTurnstileEnabled() {
  return Boolean(getTurnstileSecret());
}

async function verifyTurnstileToken(token, remoteIp) {
  const secret = getTurnstileSecret();
  if (!secret) {
    return { success: true, skipped: true };
  }

  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken) {
    return {
      success: false,
      message: 'Please complete the human verification check.'
    };
  }

  const body = new URLSearchParams();
  body.append('secret', secret);
  body.append('response', trimmedToken);
  if (remoteIp) {
    body.append('remoteip', String(remoteIp));
  }

  try {
    const response = await axios.post(TURNSTILE_VERIFY_URL, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: Number(process.env.TURNSTILE_TIMEOUT_MS) || 5000
    });
    if (response?.data?.success === true) {
      return { success: true };
    }
    return {
      success: false,
      codes: response?.data?.['error-codes'] || [],
      message: 'Security verification failed. Please refresh the check and try again.'
    };
  } catch (error) {
    console.warn('⚠️ Turnstile verification request failed:', error?.message || error);
    return {
      success: false,
      message: 'Unable to verify security check right now. Please try again.'
    };
  }
}

async function requireTurnstile(req, res, next) {
  if (!isTurnstileEnabled()) {
    return next();
  }

  const token = req.body?.turnstileToken
    || req.body?.['cf-turnstile-response']
    || req.get('x-turnstile-token')
    || '';

  const result = await verifyTurnstileToken(token, req.ip);
  if (!result.success) {
    return res.status(400).json({
      success: false,
      code: 'TURNSTILE_FAILED',
      message: result.message
    });
  }
  return next();
}

module.exports = {
  TURNSTILE_VERIFY_URL,
  isTurnstileEnabled,
  verifyTurnstileToken,
  requireTurnstile
};
