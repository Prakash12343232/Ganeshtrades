const { OAuth2Client } = require('google-auth-library');
const logger = require('./logger');

const GOOGLE_AUTH_TIMEOUT_MS = Math.max(2000, Number(process.env.GOOGLE_AUTH_TIMEOUT_MS) || 10000);

let cachedClient = null;
let cachedClientId = null;

/**
 * Parse GOOGLE_CLIENT_ID — supports comma-separated Web client IDs (e.g. prod + preview).
 */
function getGoogleClientIds() {
  const raw = process.env.GOOGLE_CLIENT_ID || '';
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

function getPrimaryGoogleClientId() {
  return getGoogleClientIds()[0] || '';
}

function getOAuthClient(clientId) {
  if (!cachedClient || cachedClientId !== clientId) {
    cachedClient = new OAuth2Client(clientId);
    cachedClientId = clientId;
  }
  return cachedClient;
}

/**
 * Verify a Google ID token from Google Identity Services
 * @param {string} idToken Google ID token (JWT)
 * @param {string} [customAudience] Optional custom audience (defaults to GOOGLE_CLIENT_ID env var)
 * @returns {Promise<{ sub: string, email: string, emailVerified: boolean, name: string, picture: string }>}
 */
async function verifyGoogleToken(idToken, customAudience) {
  if (!idToken || typeof idToken !== 'string' || !idToken.trim()) {
    const err = new Error('Google credential token is required');
    err.statusCode = 400;
    err.exposed = true;
    throw err;
  }

  const allowedAudiences = customAudience
    ? [String(customAudience).trim()]
    : getGoogleClientIds();

  if (!allowedAudiences.length) {
    const err = new Error('Google authentication is not configured on this server. Please set GOOGLE_CLIENT_ID in environment variables.');
    err.statusCode = 503;
    err.exposed = true;
    throw err;
  }

  const client = getOAuthClient(allowedAudiences[0]);

  let ticket;
  let timeoutId;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const timeoutErr = new Error(`Google token verification timed out after ${GOOGLE_AUTH_TIMEOUT_MS}ms`);
        timeoutErr.code = 'ETIMEDOUT';
        reject(timeoutErr);
      }, GOOGLE_AUTH_TIMEOUT_MS);
    });
    ticket = await Promise.race([
      client.verifyIdToken({
        idToken: idToken.trim(),
        audience: allowedAudiences.length === 1 ? allowedAudiences[0] : allowedAudiences
      }),
      timeoutPromise
    ]);
  } catch (verifyError) {
    logger.warn('Google token verification failed', { error: verifyError });
    const err = new Error('Invalid or expired Google token. Please try again or use mobile & password sign-in.');
    err.statusCode = verifyError?.code === 'ETIMEDOUT' ? 504 : 401;
    err.exposed = true;
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  const payload = ticket.getPayload();
  if (!payload) {
    const err = new Error('Invalid token payload received from Google');
    err.statusCode = 401;
    err.exposed = true;
    throw err;
  }

  // Validate issuer
  const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
  if (!validIssuers.includes(payload.iss)) {
    const err = new Error('Invalid token issuer. Token was not issued by Google.');
    err.statusCode = 401;
    err.exposed = true;
    throw err;
  }

  // Validate email presence and verification status
  if (!payload.email || typeof payload.email !== 'string') {
    const err = new Error('Google token does not contain an email address');
    err.statusCode = 400;
    err.exposed = true;
    throw err;
  }

  if (payload.email_verified !== true) {
    const err = new Error('Google account email is not verified. Please verify your email with Google first.');
    err.statusCode = 400;
    err.exposed = true;
    throw err;
  }

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase().trim(),
    emailVerified: true,
    name: payload.name || payload.email.split('@')[0],
    picture: payload.picture || ''
  };
}

module.exports = {
  verifyGoogleToken,
  getOAuthClient,
  getGoogleClientIds,
  getPrimaryGoogleClientId
};
