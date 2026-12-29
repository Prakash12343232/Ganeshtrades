const rateLimit = require('express-rate-limit');
const { getRedisClient, isRedisReady } = require('../utils/cache');

/**
 * Shared Redis-backed rate limit store (compatible with express-rate-limit v7 Store interface).
 * Dynamically delegates to Redis whenever REDIS_URL is connected so rate-limit counters
 * synchronize across horizontal replicas, and seamlessly falls back to local MemoryStore
 * in single-node dev/test environments or during transient Redis outages.
 */
class ResilientRateLimitStore {
  constructor(prefix = 'gt:rl:') {
    this.prefix = prefix;
    this.windowMs = 15 * 60 * 1000;
    this.fallback = new rateLimit.MemoryStore();
  }

  init(options) {
    this.windowMs = options.windowMs || 15 * 60 * 1000;
    if (typeof this.fallback.init === 'function') {
      this.fallback.init(options);
    }
  }

  _redisKey(key) {
    return `${this.prefix}${key}`;
  }

  async increment(key) {
    if (isRedisReady()) {
      const client = getRedisClient();
      const fullKey = this._redisKey(key);
      try {
        const totalHits = await client.incr(fullKey);
        let pttl = await client.pTTL(fullKey);
        if (totalHits === 1 || pttl < 0) {
          await client.pExpire(fullKey, this.windowMs);
          pttl = this.windowMs;
        }
        return {
          totalHits,
          resetTime: new Date(Date.now() + Math.max(100, pttl))
        };
      } catch {
        // Fallback to local memory store if Redis command fails
      }
    }
    return this.fallback.increment(key);
  }

  async decrement(key) {
    if (isRedisReady()) {
      const client = getRedisClient();
      try {
        await client.decr(this._redisKey(key));
        return;
      } catch {
        // Fallback
      }
    }
    if (typeof this.fallback.decrement === 'function') {
      return this.fallback.decrement(key);
    }
  }

  async resetKey(key) {
    if (isRedisReady()) {
      const client = getRedisClient();
      try {
        await client.del(this._redisKey(key));
      } catch {
        // Fallback
      }
    }
    if (typeof this.fallback.resetKey === 'function') {
      return this.fallback.resetKey(key);
    }
  }

  async resetAll() {
    if (typeof this.fallback.resetAll === 'function') {
      await this.fallback.resetAll();
    }
  }
}

function createRateLimitStore(prefix = 'gt:rl:') {
  return new ResilientRateLimitStore(prefix);
}

/**
 * Build a rate limiter with consistent headers and JSON error payload.
 * Expensive non-auth workflow limiters skip normal Jest runs so multi-step
 * business tests remain deterministic, while still enforcing real limits when
 * tests send `x-test-rate-limit: 1` (never active outside NODE_ENV=test).
 */
function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 60,
  message = 'Too many requests, please try again later.',
  enforceInTest = false,
  prefix = 'gt:rl:'
}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRateLimitStore(prefix),
    validate: { xForwardedForHeader: false, trustProxy: false },
    skip: enforceInTest
      ? undefined
      : (req) => process.env.NODE_ENV === 'test' && req.get('x-test-rate-limit') !== '1',
    message: { success: false, message }
  });
}

// Auth & account security limiters (always enforced, including tests)
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  enforceInTest: true,
  prefix: 'gt:rl:auth:',
  message: 'Too many authentication attempts. Please try again later.'
});

const otpLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  enforceInTest: true,
  prefix: 'gt:rl:otp:',
  message: 'Too many OTP requests from this IP, please try again after 15 minutes.'
});

const refreshLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  enforceInTest: true,
  prefix: 'gt:rl:refresh:',
  message: 'Too many session refresh attempts. Please sign in again.'
});

const passwordStrengthLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  prefix: 'gt:rl:pwd:',
  message: 'Too many password validation requests. Please slow down.'
});

// Expensive AI, OCR, import, backup, export, media upload & checkout limiters
const aiLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  prefix: 'gt:rl:ai:',
  message: 'Too many AI assistant requests. Please wait a few minutes and try again.'
});

const billScanLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  prefix: 'gt:rl:bill:',
  message: 'Too many supplier bill scans. Please wait a few minutes before scanning again.'
});

const importLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  prefix: 'gt:rl:import:',
  message: 'Too many bulk import operations. Please wait a few minutes and try again.'
});

const backupLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  prefix: 'gt:rl:backup:',
  message: 'Too many backup operations. Please wait before triggering or restoring another backup.'
});

const reportExportLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  prefix: 'gt:rl:report:',
  message: 'Too many report or export requests. Please wait a few minutes.'
});

const uploadLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  prefix: 'gt:rl:upload:',
  message: 'Too many image upload requests. Please try again later.'
});

const checkoutLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  prefix: 'gt:rl:checkout:',
  message: 'Too many order or payment requests. Please wait a moment and try again.'
});

const writeActionLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  prefix: 'gt:rl:write:',
  message: 'Too many submissions. Please wait a few minutes and try again.'
});

module.exports = {
  ResilientRateLimitStore,
  createRateLimitStore,
  createRateLimiter,
  authLimiter,
  otpLimiter,
  refreshLimiter,
  passwordStrengthLimiter,
  aiLimiter,
  billScanLimiter,
  importLimiter,
  backupLimiter,
  reportExportLimiter,
  uploadLimiter,
  checkoutLimiter,
  writeActionLimiter
};
