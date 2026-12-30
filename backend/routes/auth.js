const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const Order = require('../models/Order');
const Otp = require('../models/Otp');
const OtpClient = require('../utils/otpClient');
const { sendOtpSms } = require('../utils/sms');
const { checkServiceability } = require('../utils/distance');
const { protect } = require('../middleware/auth');
const { authLimiter, otpLimiter, refreshLimiter, passwordStrengthLimiter } = require('../middleware/rateLimiters');
const { createAuditLog } = require('../utils/auditLogger');
const connectDB = require('../config/db');
const { pickFields, normalizeMobile, generateOTP, hashOTP, verifyOTP, validatePasswordStrength, sanitizeUserForResponse } = require('../utils/security');
const { clientErrorMessage } = require('../utils/errors');
const { isTrustedCookieRequest } = require('../utils/origin');
const googleAuth = require('../utils/googleAuth');
const { requireTurnstile } = require('../utils/turnstile');

const ACCESS_TOKEN_EXPIRE = process.env.JWT_ACCESS_EXPIRE || '15m';
const REFRESH_TOKEN_DAYS = Math.max(1, Number(process.env.JWT_REFRESH_DAYS || 30));
const REFRESH_COOKIE = 'gt_refresh';

const hashRefreshToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const diagnosticFingerprint = (value) => value
  ? crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
  : null;

const logGoogleDuplicateDiagnostic = async (error, googleProfile, req) => {
  const email = googleProfile?.email?.toLowerCase?.().trim() || null;
  const googleId = googleProfile?.sub || null;
  const keyPattern = error?.keyPattern && Object.keys(error.keyPattern);
  const keyValueFields = error?.keyValue && Object.keys(error.keyValue);
  const matches = [];

  try {
    const query = [];
    if (googleId) query.push({ googleId });
    if (email) query.push({ email });
    if (query.length) {
      const records = await User.find({ $or: query })
        .select('_id email googleId role authProvider isActive mobile createdAt')
        .lean();
      matches.push(...records.map((record) => ({
        idSuffix: String(record._id).slice(-6),
        emailFingerprint: diagnosticFingerprint(record.email),
        googleIdFingerprint: diagnosticFingerprint(record.googleId),
        role: record.role || null,
        authProvider: record.authProvider || null,
        isActive: record.isActive !== false,
        hasMobile: Boolean(record.mobile),
        createdAt: record.createdAt || null
      })));
    }
  } catch (lookupError) {
    console.error('[AUTH_DIAGNOSTIC] Google duplicate lookup failed:', lookupError.message);
  }

  console.warn('[AUTH_DIAGNOSTIC] Google duplicate-key conflict', {
    keyFields: keyPattern || keyValueFields || [],
    emailFingerprint: diagnosticFingerprint(email),
    googleIdFingerprint: diagnosticFingerprint(googleId),
    matchCount: matches.length,
    matches,
    requestId: req.get('x-request-id') || null
  });
};

// A duplicate-key can happen when two Google sign-ins race, or when a legacy
// email was stored with different casing. Recover the already-created account
// instead of showing the generic duplicate-account error.
const recoverGoogleDuplicateUser = async (googleProfile) => {
  const byGoogleId = await User.findOne({ googleId: googleProfile.sub });
  if (byGoogleId) return { user: byGoogleId };

  const byEmail = await User.findOne({ email: googleProfile.email })
    .collation({ locale: 'en', strength: 2 });
  if (!byEmail) return { user: null };

  if (byEmail.googleId && byEmail.googleId !== googleProfile.sub) {
    return { user: byEmail, conflict: 'different-google-id' };
  }

  try {
    byEmail.googleId = googleProfile.sub;
    byEmail.authProvider = 'google';
    byEmail.isEmailVerified = true;
    if (!byEmail.avatar && googleProfile.picture) byEmail.avatar = googleProfile.picture;
    await byEmail.save();
    return { user: byEmail };
  } catch (saveError) {
    if (saveError?.code !== 11000) throw saveError;
    const linked = await User.findOne({ googleId: googleProfile.sub });
    return { user: linked || null };
  }
};

const getRefreshCookie = (req) => {
  const header = req.headers.cookie || '';
  const pair = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${REFRESH_COOKIE}=`));
  if (!pair) return null;
  try {
    return decodeURIComponent(pair.slice(REFRESH_COOKIE.length + 1));
  } catch {
    return null;
  }
};

const isValidRefreshToken = (token) => (
  typeof token === 'string' &&
  token.length >= 16 &&
  token.length <= 256 &&
  /^[A-Za-z0-9_-]+$/.test(token)
);

const setNoStoreHeaders = (res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Pragma': 'no-cache'
  });
};

// Generate a short-lived access JWT. Refresh state is held server-side.
const generateToken = (id) => {
  const jwtSecret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'test' ? 'testsecret' : undefined);
  if (!jwtSecret) throw new Error('Authentication is not configured');
  return jwt.sign({ id, type: 'access', jti: crypto.randomUUID() }, jwtSecret, { expiresIn: ACCESS_TOKEN_EXPIRE, algorithm: 'HS256' });
};

const resolveRefreshCookieSettings = (req) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const forwardedProto = String(req?.get?.('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const isHttps = isProduction || Boolean(req?.secure) || forwardedProto === 'https';

  const configuredSameSite = String(process.env.COOKIE_SAMESITE || '').trim().toLowerCase();
  let sameSite;
  if (['strict', 'lax', 'none'].includes(configuredSameSite)) {
    sameSite = configuredSameSite;
  } else {
    sameSite = isProduction ? 'none' : 'lax';
  }

  // Browsers reject SameSite=None cookies unless Secure=true
  const secure = sameSite === 'none' ? true : Boolean(isHttps);

  const opts = {
    httpOnly: true,
    secure,
    sameSite,
    path: '/api/auth'
  };
  if (process.env.COOKIE_DOMAIN) {
    opts.domain = process.env.COOKIE_DOMAIN.trim();
  }
  return opts;
};

const refreshCookieOptions = (req) => ({
  ...resolveRefreshCookieSettings(req),
  maxAge: REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000
});

const clearRefreshCookie = (req, res) => {
  res.clearCookie(REFRESH_COOKIE, resolveRefreshCookieSettings(req));
};

const issueRefreshSession = async (user, req, res, familyId = crypto.randomUUID()) => {
  const rawToken = crypto.randomBytes(48).toString('base64url');
  const session = await AuthSession.create({
    user: user._id,
    tokenHash: hashRefreshToken(rawToken),
    familyId,
    userAgent: req.get('user-agent') || '',
    ipAddress: req.ip,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000)
  });
  res.cookie(REFRESH_COOKIE, rawToken, refreshCookieOptions(req));
  return session;
};

const revokeUserSessions = (userId) => AuthSession.updateMany(
  { user: userId, revokedAt: null },
  { revokedAt: new Date() }
);

const revokeRefreshCookie = async (req, res) => {
  const rawToken = getRefreshCookie(req);
  if (isValidRefreshToken(rawToken)) {
    await AuthSession.findOneAndUpdate(
      { tokenHash: hashRefreshToken(rawToken), revokedAt: null },
      { revokedAt: new Date() }
    );
  }
  clearRefreshCookie(req, res);
};

const sendAuthResult = async (user, req, res, statusCode = 200, message = 'Login successful') => {
  setNoStoreHeaders(res);
  const token = generateToken(user._id);
  await issueRefreshSession(user, req, res);
  const safeUser = sanitizeUserForResponse(user);
  return res.status(statusCode).json({
    success: true,
    message,
    token,
    expiresIn: ACCESS_TOKEN_EXPIRE,
    user: {
      id: safeUser._id,
      name: safeUser.name,
      mobile: safeUser.mobile,
      email: safeUser.email,
      customerType: safeUser.customerType,
      role: safeUser.role,
      address: safeUser.address,
      avatar: safeUser.avatar,
      distanceFromShop: safeUser.distanceFromShop,
      creditLimit: safeUser.creditLimit,
      creditBalance: safeUser.creditBalance,
      pendingAmount: safeUser.pendingAmount,
      khataLocked: Boolean(safeUser.khataLocked),
      khataLockReason: safeUser.khataLockReason || '',
      khataLockedAt: safeUser.khataLockedAt || null,
      whatsappConsent: Boolean(safeUser.whatsappConsent),
      whatsappNumber: safeUser.whatsappNumber || ''
    }
  });
};

// Check if account is locked
const checkLock = async (user) => {
  if (user.lockUntil && user.lockUntil > Date.now()) {
    const minutesLeft = Math.ceil((user.lockUntil - Date.now()) / 60000);
    throw new Error(`Account locked due to multiple failed attempts. Try again in ${minutesLeft} minutes.`);
  }
};

// @route   GET /api/auth/google/config
// @desc    Get Google OAuth public configuration (client ID availability)
// @access  Public
router.get('/google/config', (req, res) => {
  const clientId = googleAuth.getPrimaryGoogleClientId();
  res.json({
    success: true,
    configured: Boolean(clientId),
    clientId: clientId || null,
    authVersion: 'google-login-v5-index-repair'
  });
});

// @route   POST /api/auth/google
// @desc    Authenticate or register user with Google Identity Services token
// @access  Public
router.post('/google', authLimiter, async (req, res) => {
  let googleProfile = null;
  try {
    const { credential, idToken } = req.body;
    const tokenToVerify = credential || idToken;

    if (!tokenToVerify) {
      return res.status(400).json({
        success: false,
        message: 'Google credential token is required'
      });
    }

    if (mongoose.connection.readyState !== 1) {
      await connectDB();
    }

    // 1. Verify token signature, issuer, audience, and email verification
    googleProfile = await googleAuth.verifyGoogleToken(tokenToVerify);

    // 2. Find existing user by googleId
    let user = await User.findOne({ googleId: googleProfile.sub });

    // 3. Google has already verified ownership of this email. Existing
    // accounts may therefore be connected on first Google login so users are
    // not stranded on the mobile/password login path. The token's verified
    // email must match the existing account exactly; a different Google ID
    // already linked to that email is still rejected.
    if (!user) {
      const existingWithEmail = await User.findOne({ email: googleProfile.email })
        .collation({ locale: 'en', strength: 2 });
      if (existingWithEmail) {
        if (existingWithEmail.googleId && existingWithEmail.googleId !== googleProfile.sub) {
          return res.status(409).json({
            success: false,
            message: 'This email is already linked to another Google account. Please use the linked Google account or sign in with mobile and password.'
          });
        }

        existingWithEmail.googleId = googleProfile.sub;
        existingWithEmail.authProvider = 'google';
        existingWithEmail.isEmailVerified = true;
        if (!existingWithEmail.avatar && googleProfile.picture) {
          existingWithEmail.avatar = googleProfile.picture;
        }
        await existingWithEmail.save();
        user = existingWithEmail;
      }
    }

    // 4. If user still does not exist, create a new customer record
    if (!user) {
      user = await User.create({
        name: googleProfile.name || 'Customer',
        email: googleProfile.email,
        googleId: googleProfile.sub,
        avatar: googleProfile.picture || '',
        role: 'customer', // STRICT: new Google users are ALWAYS customers
        customerType: 'public',
        isEmailVerified: true,
        isActive: true,
        authProvider: 'google'
      });
    }

    // Check account status
    if (!user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Account has been deactivated. Please contact support.'
      });
    }

    if (user.lockUntil && user.lockUntil > Date.now()) {
      const minutesLeft = Math.ceil((user.lockUntil - Date.now()) / 60000);
      return res.status(401).json({
        success: false,
        message: `Account temporarily locked. Try again in ${minutesLeft} minutes.`
      });
    }

    // Reset failed login attempts on successful authentication
    if (user.loginAttempts > 0) {
      user.loginAttempts = 0;
      user.lockUntil = undefined;
      await user.save();
    }

    await createAuditLog(user._id, 'user_login', 'user', user._id, { method: 'google', email: user.email }, req);

    return sendAuthResult(user, req, res, 200, 'Google login successful');
  } catch (error) {
    // A Google identity can race with another sign-in, or the email can already
    // exist in a legacy account with different casing. Do not turn this expected
    // account-linking condition into an opaque 500 error.
    if (error?.code === 11000) {
      try {
        const recovered = await recoverGoogleDuplicateUser(googleProfile);
        if (recovered.conflict === 'different-google-id') {
          await logGoogleDuplicateDiagnostic(error, googleProfile, req);
          return res.status(409).json({
            success: false,
            message: 'This email is already linked to a different Google account. Sign in with that Google account or use mobile and password.'
          });
        }
        if (recovered.user) {
          if (!recovered.user.isActive) {
            return res.status(401).json({ success: false, message: 'Account has been deactivated. Please contact support.' });
          }
          await createAuditLog(recovered.user._id, 'user_login', 'user', recovered.user._id, { method: 'google', email: recovered.user.email }, req);
          return sendAuthResult(recovered.user, req, res, 200, 'Google login successful');
        }
      } catch (recoveryError) {
        console.error('[AUTH_DIAGNOSTIC] Google duplicate recovery failed:', recoveryError.message);
      }
      await logGoogleDuplicateDiagnostic(error, googleProfile, req);
      return res.status(409).json({
        success: false,
        message: 'This Google account is already associated with a Ganesh Trades account. Sign in with mobile and password, then link Google from your profile if needed.'
      });
    }
    console.error('❌ /auth/google error:', error?.message || 'unknown error');
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      message: error.exposed ? error.message : clientErrorMessage(error, 'Google authentication failed. Please try again.')
    });
  }
});

// @route   POST /api/auth/google/link
// @desc    Link an existing authenticated account to a verified Google account
// @access  Private (requires existing Bearer token)
router.post('/google/link', authLimiter, protect, async (req, res) => {
  try {
    const { credential, idToken } = req.body;
    const tokenToVerify = credential || idToken;

    if (!tokenToVerify) {
      return res.status(400).json({ success: false, message: 'Google credential token is required' });
    }

    const googleProfile = await googleAuth.verifyGoogleToken(tokenToVerify);

    // Verify this Google ID is not already linked to another account
    const existingWithGoogle = await User.findOne({
      googleId: googleProfile.sub,
      _id: { $ne: req.user._id }
    });

    if (existingWithGoogle) {
      return res.status(409).json({
        success: false,
        message: 'This Google account is already linked to another Ganesh Trades account.'
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // If this account has no email, do not attach an email that belongs to a
    // different account. This also gives a clear response instead of relying
    // on the database unique-index error.
    if (!user.email) {
      const existingWithEmail = await User.findOne({
        email: googleProfile.email,
        _id: { $ne: user._id }
      });
      if (existingWithEmail) {
        return res.status(409).json({
          success: false,
          message: 'This Google email is already used by another Ganesh Trades account.'
        });
      }
    }

    user.googleId = googleProfile.sub;
    if (!user.email) {
      user.email = googleProfile.email;
    }
    user.isEmailVerified = true;
    if (!user.avatar && googleProfile.picture) {
      user.avatar = googleProfile.picture;
    }

    await user.save();

    await createAuditLog(user._id, 'user_update', 'user', user._id, { method: 'google_link', email: googleProfile.email }, req);

    res.json({
      success: true,
      message: 'Google account linked successfully',
      user: {
        id: user._id,
        name: user.name,
        mobile: user.mobile,
        email: user.email,
        role: user.role,
        googleId: user.googleId,
        avatar: user.avatar
      }
    });
  } catch (error) {
    console.error('❌ /auth/google/link error:', error);
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      message: error.exposed ? error.message : clientErrorMessage(error, 'Failed to link Google account.')
    });
  }
});

// @route   POST /api/auth/refresh
// @desc    Rotate the httpOnly refresh cookie and issue a short-lived access token
// @access  Public (refresh cookie required)
router.post('/refresh', refreshLimiter, async (req, res) => {
  setNoStoreHeaders(res);
  try {
    if (!isTrustedCookieRequest(req)) {
      return res.status(403).json({ success: false, message: 'Cross-site session request rejected.' });
    }

    const rawToken = getRefreshCookie(req);
    if (!rawToken) {
      return res.status(401).json({ success: false, message: 'Session expired. Please sign in again.' });
    }

    if (!isValidRefreshToken(rawToken)) {
      clearRefreshCookie(req, res);
      return res.status(401).json({ success: false, message: 'Session expired. Please sign in again.' });
    }

    const now = new Date();
    const tokenHash = hashRefreshToken(rawToken);
    // Atomically claim the active token so concurrent refresh calls cannot both rotate it.
    const claimed = await AuthSession.findOneAndUpdate(
      { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { revokedAt: now } },
      { new: false }
    );

    if (!claimed) {
      const existing = await AuthSession.findOne({ tokenHash }).select('familyId revokedAt expiresAt');
      if (existing?.revokedAt) {
        await AuthSession.updateMany(
          { familyId: existing.familyId, revokedAt: null },
          { $set: { revokedAt: now } }
        );
        clearRefreshCookie(req, res);
        return res.status(401).json({ success: false, message: 'Session security check failed. Please sign in again.' });
      }
      if (existing && existing.expiresAt <= now) {
        await AuthSession.findByIdAndUpdate(existing._id, { $set: { revokedAt: now } });
      }
      clearRefreshCookie(req, res);
      return res.status(401).json({ success: false, message: 'Session expired. Please sign in again.' });
    }

    const user = await User.findById(claimed.user);
    if (!user || !user.isActive) {
      await AuthSession.updateMany(
        { familyId: claimed.familyId, revokedAt: null },
        { $set: { revokedAt: now } }
      );
      clearRefreshCookie(req, res);
      return res.status(401).json({ success: false, message: 'Account is not active.' });
    }

    const replacement = await issueRefreshSession(user, req, res, claimed.familyId);
    await AuthSession.findByIdAndUpdate(claimed._id, { $set: { replacedBy: replacement._id } });

    const safeUser = sanitizeUserForResponse(user);
    return res.json({
      success: true,
      message: 'Session refreshed',
      token: generateToken(user._id),
      expiresIn: ACCESS_TOKEN_EXPIRE,
      user: {
        ...safeUser,
        id: safeUser._id
      }
    });
  } catch (error) {
    console.error('❌ /auth/refresh error:', error);
    clearRefreshCookie(req, res);
    return res.status(401).json({ success: false, message: 'Session refresh failed. Please sign in again.' });
  }
});

// @route   POST /api/auth/logout
// @desc    Revoke the current refresh session
// @access  Public (works even when access token has expired)
router.post('/logout', async (req, res) => {
  setNoStoreHeaders(res);
  try {
    if (!isTrustedCookieRequest(req)) {
      return res.status(403).json({ success: false, message: 'Cross-site session request rejected.' });
    }
    await revokeRefreshCookie(req, res);
    return res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    console.error('❌ /auth/logout error:', error);
    return res.status(500).json({ success: false, message: 'Logout failed. Please try again.' });
  }
});

router.post('/logout-all', protect, async (req, res) => {
  setNoStoreHeaders(res);
  try {
    await revokeUserSessions(req.user._id);
    clearRefreshCookie(req, res);
    return res.json({ success: true, message: 'All sessions logged out successfully' });
  } catch (error) {
    console.error('❌ /auth/logout-all error:', error);
    return res.status(500).json({ success: false, message: 'Logout failed. Please try again.' });
  }
});

// @route   DELETE /api/auth/account
// @desc    Self-service account deletion (DPDP right to erasure). Personal
//          identifiers are erased; order/invoice records are retained as
//          required by tax and accounting laws.
// @access  Private
router.delete('/account', authLimiter, protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (user.role !== 'customer') {
      return res.status(403).json({ success: false, message: 'Staff and admin accounts cannot be deleted here. Please contact support.' });
    }

    if (Number(user.pendingAmount) > 0) {
      return res.status(400).json({ success: false, message: 'Please clear your pending dues before deleting your account.' });
    }

    const activeOrder = await Order.findOne({
      user: user._id,
      orderStatus: { $in: ['pending', 'confirmed', 'processing', 'out_for_delivery'] }
    }).select('_id');

    if (activeOrder) {
      return res.status(400).json({ success: false, message: 'You have an active order. Please wait until it is delivered or cancel it before deleting your account.' });
    }

    await revokeUserSessions(user._id);

    await User.collection.updateOne(
      { _id: user._id },
      {
        $set: {
          name: 'Deleted User',
          isActive: false,
          deletedAt: new Date()
        },
        $unset: {
          mobile: '',
          email: '',
          googleId: '',
          password: '',
          avatar: '',
          address: '',
          distanceFromShop: '',
          isEmailVerified: '',
          emailVerificationToken: '',
          emailVerificationExpires: '',
          passwordResetToken: '',
          passwordResetExpires: '',
          loginAttempts: '',
          lockUntil: ''
        }
      }
    );

    clearRefreshCookie(req, res);
    await createAuditLog(user._id, 'account_self_delete', 'user', user._id, { personalDataErased: true }, req);

    return res.json({ success: true, message: 'Account deleted. Your personal data has been erased.' });
  } catch (error) {
    console.error('❌ /auth/account delete error:', error);
    return res.status(500).json({ success: false, message: clientErrorMessage(error, 'Account deletion failed. Please try again later.') });
  }
});

// @route   POST /api/auth/send-otp
// @desc    Send OTP for registration or login
// @access  Public
router.post('/send-otp', otpLimiter, requireTurnstile, async (req, res) => {
  try {
    const { mobile, purpose } = req.body;
    const normMobile = normalizeMobile(mobile);

    if (!normMobile) {
      return res.status(400).json({ success: false, message: 'Invalid mobile number format. Please provide a valid 10-digit Indian mobile number.' });
    }
    if (!['register', 'login', 'password_reset'].includes(purpose)) {
      return res.status(400).json({ success: false, message: 'Invalid OTP purpose' });
    }

    if (mongoose.connection.readyState !== 1) {
      await connectDB();
    }

    const existingUser = await User.findOne({ mobile: normMobile });

    // Anti-enumeration: return the same generic success body regardless of
    // whether the mobile is registered, and dispatch no OTP in the "wrong
    // purpose" branches — mirroring /forgot-password below. A client can no
    // longer probe which numbers have accounts via distinct status codes or
    // messages. Genuine users reach OTP dispatch for their correct purpose.
    if ((purpose === 'register' && existingUser) || ((purpose === 'login' || purpose === 'password_reset') && !existingUser)) {
      return res.json({ success: true, message: 'OTP sent successfully' });
    }

    if (existingUser) {
      try {
        await checkLock(existingUser);
      } catch (err) {
        // Locked account: return the exact same generic body as the mismatch
        // branch above so a number's lock state is not distinguishable.
        return res.json({ success: true, message: 'OTP sent successfully' });
      }
    }

    // Forward to independent OTP Server if configured
    if (OtpClient.isConfigured()) {
      console.log(`[BACKEND -> OTP SERVER] Forwarding send-otp request for ${normMobile} (${purpose})`);
      const otpResult = await OtpClient.sendOtp(normMobile, purpose);
      return res.json(otpResult);
    }

    // Delete existing unverified OTP for this purpose
    if (mongoose.connection.readyState !== 1) {
      await connectDB();
    }
    await Otp.deleteMany({ mobile: normMobile, purpose });

    const otpCode = generateOTP();
    const { salt, hash } = hashOTP(otpCode);

    await Otp.create({
      mobile: normMobile,
      otp: hash,
      salt,
      purpose,
      expiresAt: new Date(Date.now() + 5 * 60000) // 5 minutes
    });

    const { smsSent, smsProvider, error: smsError, unconfigured } = await sendOtpSms(normMobile, otpCode);

    if (unconfigured) {
      return res.status(503).json({
        success: false,
        message: 'SMS service is currently unconfigured in production. Please set FAST2SMS_API_KEY or Twilio credentials in backend environment variables.'
      });
    }

    if (!smsSent) {
      return res.status(502).json({
        success: false,
        message: `Failed to deliver OTP SMS via ${smsProvider || 'configured provider'}. ${smsError ? (smsProvider === 'TWILIO' ? 'Twilio error: ' + smsError : smsError) : 'Please check SMS provider credentials/balance.'}`
      });
    }

    res.json({ success: true, message: 'OTP sent successfully' });
  } catch (error) {
    console.error('❌ send-otp route error:', error);
    const statusCode = error.exposed && error.statusCode ? error.statusCode : 500;
    res.status(statusCode).json({ success: false, message: clientErrorMessage(error, 'An error occurred while processing OTP request.') });
  }
});

// @route   POST /api/auth/verify-otp
// @desc    Verify OTP
// @access  Public
router.post('/verify-otp', authLimiter, async (req, res) => {
  try {
    const { mobile, otp, purpose } = req.body;
    const normMobile = normalizeMobile(mobile);

    if (!normMobile || !otp || !purpose) {
      return res.status(400).json({ success: false, message: 'Please provide mobile, OTP, and purpose' });
    }

    // Forward to independent OTP Server if configured.
    // Password-reset OTPs are created in THIS server's Otp collection and
    // delivered by its own SMS gateway (see /forgot-password), so they are
    // always verified locally — the remote otp-server has no such record.
    const REMOTE_OTP_PURPOSES = ['register', 'login'];
    if (OtpClient.isConfigured() && REMOTE_OTP_PURPOSES.includes(purpose)) {
      console.log(`[BACKEND -> OTP SERVER] Forwarding verify-otp request for ${normMobile} (${purpose})`);
      const otpResult = await OtpClient.verifyOtp(normMobile, otp, purpose);
      if (otpResult.verified || otpResult.success) {
        // The OTP was verified on the remote otp-server, which keeps its own
        // database. /register and /login confirm verification against THIS
        // server's otps collection, so persist a short-lived verified receipt
        // (expiring via the TTL index) to bridge the two servers.
        const receipt = await Otp.findOne({
          mobile: normMobile, purpose, verified: true
        });
        if (!receipt) {
          await Otp.create({
            mobile: normMobile,
            otp: 'remote-verified',
            purpose,
            verified: true,
            expiresAt: new Date(Date.now() + 5 * 60000)
          });
        }
        return res.json({ success: true, message: 'OTP verified successfully' });
      } else {
        return res.status(400).json({ success: false, message: otpResult.message || 'Invalid or expired OTP' });
      }
    }

    const otpRecord = await Otp.findOne({ mobile: normMobile, purpose, verified: false });

    if (!otpRecord) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }

    otpRecord.attempts += 1;

    if (otpRecord.attempts > 3) {
      await Otp.deleteOne({ _id: otpRecord._id });
      return res.status(400).json({ success: false, message: 'Maximum attempts reached. Please request a new OTP.' });
    }

    if (!verifyOTP(String(otp).trim(), otpRecord.otp, otpRecord.salt)) {
      await otpRecord.save();
      return res.status(400).json({ success: false, message: 'Incorrect OTP' });
    }

    // Mark verified
    otpRecord.verified = true;
    await otpRecord.save();

    res.json({ success: true, message: 'OTP verified successfully' });
  } catch (error) {
    console.error('❌ verify-otp route error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   POST /api/auth/register
// @desc    Register a new user
// @access  Public
router.post('/register', authLimiter, async (req, res) => {
  try {
    const { name, mobile, email, password, address, customerType } = req.body;
    const normMobile = normalizeMobile(mobile);

    if (!normMobile) {
      return res.status(400).json({ success: false, message: 'Invalid mobile number' });
    }

    let verifiedOtp;
    // Ensure OTP was verified (skip during tests)
    if (process.env.NODE_ENV !== 'test') {
      verifiedOtp = await Otp.findOne({ mobile: normMobile, purpose: 'register', verified: true });
      if (!verifiedOtp) {
        return res.status(401).json({ success: false, message: 'Mobile number not verified. Please verify OTP first.' });
      }
    }

    // Double check duplicate
    const existingUser = await User.findOne({ mobile: normMobile });
    if (existingUser) {
      return res.status(400).json({ success: false, message: 'Mobile number already registered' });
    }

    let distanceFromShop = 0;

    // Validate delivery radius
    if (address && address.lat != null && address.lng != null) {
      const serviceCheck = await checkServiceability(address.lat, address.lng);
      distanceFromShop = serviceCheck.distance;

      if (!serviceCheck.serviceable) {
        return res.status(400).json({
          success: false,
          message: serviceCheck.message,
          serviceability: {
            serviceable: false,
            distance: serviceCheck.distance,
            radius: serviceCheck.radius,
            shopLocation: serviceCheck.shopLocation
          }
        });
      }
    } else {
      return res.status(400).json({ success: false, message: 'Please allow location access to verify delivery serviceability.' });
    }

    // Strict Role Enforcement
    const role = 'customer'; // Force role to customer for public registration
    const validCustomerType = ['public', 'hotel', 'pg_hostel'].includes(customerType) ? customerType : 'public';

    const userData = pickFields({ name, email, password, address }, ['name', 'email', 'password', 'address']);
    userData.mobile = normMobile;
    userData.customerType = validCustomerType;
    userData.distanceFromShop = distanceFromShop;
    userData.role = role;

    const user = await User.create(userData);

    // Clean up OTP
    if (verifiedOtp) {
      await Otp.deleteOne({ _id: verifiedOtp._id });
    }
    await createAuditLog(user._id, 'user_register', 'user', user._id, { name, mobile: normMobile, customerType: validCustomerType }, req);

    return sendAuthResult(user, req, res, 201, 'Registration successful');
  } catch (error) {
    console.error('❌ register route error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Registration failed. Please try again later.') });
  }
});

// @route   POST /api/auth/login
// @desc    Login user (supports password or OTP)
// @access  Public
router.post('/login', authLimiter, requireTurnstile, async (req, res) => {
  try {
    const { mobile, password, useOtp } = req.body;
    const normMobile = normalizeMobile(mobile);

    if (!normMobile) {
      return res.status(400).json({ success: false, message: 'Invalid mobile number' });
    }

    const user = await User.findOne({ mobile: normMobile }).select('+password +loginAttempts +lockUntil');

    // Uniform response for unknown, locked, or deactivated accounts prevents an
    // attacker from probing which numbers have accounts via the login endpoint.
    // Lock and deactivation still block the flow; the user simply isn't told why.
    if (!user || (user.lockUntil && user.lockUntil > Date.now()) || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    // Handle OTP Login flow
    if (useOtp) {
      const verifiedOtp = await Otp.findOne({ mobile: normMobile, purpose: 'login', verified: true });
      if (!verifiedOtp) {
        return res.status(401).json({ success: false, message: 'Mobile number not verified or OTP expired.' });
      }
      
      // Clean up OTP
      await Otp.deleteOne({ _id: verifiedOtp._id });
      
      // Reset login attempts
      if (user.loginAttempts > 0) {
        user.loginAttempts = 0;
        user.lockUntil = undefined;
        await user.save();
      }
    } 
    // Handle Password Login flow
    else {
      if (!password) {
        return res.status(400).json({ success: false, message: 'Please provide password' });
      }

      if (!user.password) {
        return res.status(401).json({ success: false, message: 'Account setup incomplete. Please use OTP login.' });
      }

      const { matched, needsUpgrade } = await user.verifyPasswordWithUpgrade(password);
      if (!matched) {
        user.loginAttempts += 1;
        
        // Lock account after 5 failed attempts for 15 minutes
        if (user.loginAttempts >= 5) {
          user.lockUntil = new Date(Date.now() + 15 * 60000);
        }
        await user.save();
        
        return res.status(401).json({ success: false, message: 'Invalid credentials' });
      }

      // Successful password login: reset attempts and transparently upgrade legacy bcrypt hashes to Argon2id
      let userDirty = false;
      if (user.loginAttempts > 0 || user.lockUntil) {
        user.loginAttempts = 0;
        user.lockUntil = undefined;
        userDirty = true;
      }
      if (needsUpgrade) {
        user.password = password;
        userDirty = true;
      }
      if (userDirty) {
        await user.save();
      }
    }

    await createAuditLog(user._id, 'user_login', 'user', user._id, { mobile: normMobile, method: useOtp ? 'otp' : 'password' }, req);

    return sendAuthResult(user, req, res, 200, 'Login successful');
  } catch (error) {
    console.error('❌ login route error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   GET /api/auth/me
// @desc    Get current user
// @access  Private
router.get('/me', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    res.json({ success: true, user: sanitizeUserForResponse(user) });
  } catch (error) {
    console.error('❌ /auth/me route error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error) });
  }
});

// @route   PUT /api/auth/profile
// @desc    Update profile (with delivery radius check on address change)
// @access  Private
router.put('/profile', protect, async (req, res) => {
  try {
    const { name, email, address, whatsappConsent, whatsappNumber } = req.body;
    const updateData = pickFields({ name, email }, ['name', 'email']);

    if (whatsappConsent !== undefined) {
      updateData.whatsappConsent = Boolean(whatsappConsent);
    }

    if (whatsappNumber !== undefined) {
      const trimmed = String(whatsappNumber || '').trim();
      if (!trimmed) {
        updateData.whatsappNumber = undefined;
      } else {
        const normWa = normalizeMobile(trimmed);
        if (!normWa) {
          return res.status(400).json({ success: false, message: 'Invalid WhatsApp mobile number (10-digit Indian mobile required).' });
        }
        updateData.whatsappNumber = normWa;
      }
    }

    if (address) {
      if (address.lat != null && address.lng != null) {
        const serviceCheck = await checkServiceability(address.lat, address.lng);

        if (!serviceCheck.serviceable) {
          return res.status(400).json({
            success: false,
            message: serviceCheck.message,
            serviceability: { serviceable: false, distance: serviceCheck.distance, radius: serviceCheck.radius, shopLocation: serviceCheck.shopLocation }
          });
        }

        updateData.address = address;
        updateData.distanceFromShop = serviceCheck.distance;
      } else {
        const existingUser = await User.findById(req.user._id);
        if (existingUser.address && existingUser.address.lat && existingUser.address.lng) {
          updateData.address = { ...address, lat: existingUser.address.lat, lng: existingUser.address.lng };
        } else {
          return res.status(400).json({ success: false, message: 'Please detect your location to verify delivery serviceability.' });
        }
      }
    }

    const user = await User.findByIdAndUpdate(req.user._id, updateData, { new: true, runValidators: true });
    res.json({ success: true, message: 'Profile updated', user: sanitizeUserForResponse(user) });
  } catch (error) {
    console.error('❌ profile route error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Profile update failed. Please try again later.') });
  }
});

// @route   PUT /api/auth/password
// @desc    Change password
// @access  Private
router.put('/password', authLimiter, protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Current and new password are required' });
    }
    const pwCheck = validatePasswordStrength(newPassword);
    if (!pwCheck.valid) {
      return res.status(400).json({ success: false, message: 'Password too weak', errors: pwCheck.errors });
    }
    const user = await User.findById(req.user._id).select('+password');

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Current password is incorrect' });
    }

    user.password = newPassword;
    await user.save();
    await revokeUserSessions(user._id);
    setNoStoreHeaders(res);
    clearRefreshCookie(req, res);

    res.json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    console.error('❌ password route error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Password update failed. Please try again later.') });
  }
});

// @route   POST /api/auth/forgot-password
// @desc    Send OTP for password reset
// @access  Public
router.post('/forgot-password', otpLimiter, requireTurnstile, async (req, res) => {
  try {
    const normMobile = normalizeMobile(req.body.mobile);
    if (!normMobile) {
      return res.status(400).json({ success: false, message: 'Invalid mobile number' });
    }

    const user = await User.findOne({ mobile: normMobile });
    if (!user) {
      // Don't reveal whether account exists
      return res.json({ success: true, message: 'If an account exists with this number, an OTP has been sent.' });
    }

    // Delete existing OTPs for password reset
    await Otp.deleteMany({ mobile: normMobile, purpose: 'password_reset' });

    const otpCode = generateOTP();
    const { salt, hash } = hashOTP(otpCode);
    await Otp.create({
      mobile: normMobile,
      otp: hash,
      salt,
      purpose: 'password_reset',
      expiresAt: new Date(Date.now() + 10 * 60000) // 10 minutes
    });

    const { smsSent, smsProvider, error: smsError, unconfigured } = await sendOtpSms(normMobile, otpCode);

    if (unconfigured) {
      return res.status(503).json({
        success: false,
        message: 'SMS service is currently unconfigured in production. Please set FAST2SMS_API_KEY or Twilio credentials in backend environment variables.'
      });
    }

    if (!smsSent) {
      return res.status(502).json({
        success: false,
        message: `Failed to deliver OTP SMS via ${smsProvider || 'configured provider'}. ${smsError ? (smsProvider === 'TWILIO' ? 'Twilio error: ' + smsError : smsError) : 'Please check SMS provider credentials/balance.'}`
      });
    }

    res.json({ success: true, message: 'If an account exists with this number, an OTP has been sent.' });
  } catch (error) {
    console.error('❌ forgot-password route error:', error);
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Error processing password reset request. Please try again later.') });
  }
});

// @route   POST /api/auth/reset-password
// @desc    Reset password with OTP verification
// @access  Public
router.post('/reset-password', authLimiter, async (req, res) => {
  try {
    const { mobile, otp, newPassword } = req.body;
    const normMobile = normalizeMobile(mobile);

    if (!normMobile || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'Mobile, OTP, and new password are required' });
    }

    // Validate password strength
    const pwCheck = validatePasswordStrength(newPassword);
    if (!pwCheck.valid) {
      return res.status(400).json({ success: false, message: 'Password too weak', errors: pwCheck.errors });
    }

    // Verify OTP. The record may have already been confirmed by a prior
    // /verify-otp call (purpose 'password_reset'), in which case re-checking
    // the code is skipped — lookups accept both verified and unverified records.
    const otpRecord = await Otp.findOne({ mobile: normMobile, purpose: 'password_reset' });
    if (!otpRecord) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP. Please request a new one.' });
    }

    if (!otpRecord.verified) {
      otpRecord.attempts += 1;
      if (otpRecord.attempts > 3) {
        await Otp.deleteOne({ _id: otpRecord._id });
        return res.status(400).json({ success: false, message: 'Maximum attempts reached. Please request a new OTP.' });
      }

      if (!verifyOTP(String(otp).trim(), otpRecord.otp, otpRecord.salt)) {
        await otpRecord.save();
        return res.status(400).json({ success: false, message: 'Incorrect OTP' });
      }

      otpRecord.verified = true;
      await otpRecord.save();
    }

    // OTP is correct — find user and reset password
    const user = await User.findOne({ mobile: normMobile }).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }

    user.password = newPassword;
    user.loginAttempts = 0;
    user.lockUntil = undefined;
    await user.save();
    await revokeUserSessions(user._id);

    // Clean up OTP
    await Otp.deleteMany({ mobile: normMobile, purpose: 'password_reset' });

    await createAuditLog(user._id, 'password_reset', 'user', user._id, { mobile: normMobile }, req);

    res.json({ success: true, message: 'Password reset successfully. You can now login with your new password.' });
  } catch (error) {
    console.error('❌ reset-password route error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(500).json({ success: false, message: clientErrorMessage(error, 'Password reset failed. Please try again later.') });
  }
});

// @route   POST /api/auth/validate-password
// @desc    Check password strength (no auth required — used in registration form)
// @access  Public
router.post('/validate-password', passwordStrengthLimiter, (req, res) => {
  const result = validatePasswordStrength(req.body.password);
  res.json({ success: true, data: result });
});

module.exports = router;
