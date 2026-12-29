const crypto = require('crypto');
const mongoose = require('mongoose');
const IdempotencyKey = require('../models/IdempotencyKey');

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function computeRequestHash(scope, body = {}) {
  const canonical = stableStringify({ scope, body });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Idempotency middleware for payments & orders.
 * Reads `Idempotency-Key` (or `X-Idempotency-Key`) header.
 * - If absent: proceeds normally (backward compatible).
 * - If present: guarantees at-most-once execution per (scope, user, key):
 *   - Replays the stored status + JSON body with `X-Idempotency-Replayed: true` on retries.
 *   - Rejects payload mismatches with HTTP 409 (`IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`).
 *   - Rejects concurrent duplicate in-flight requests with HTTP 409 (`IDEMPOTENCY_IN_PROGRESS`).
 *   - Cleans up the lock on 5xx errors or aborted requests so safe retries are unblocked.
 */
let lastIdempotencyDb = null;

async function ensureIdempotencyIndexes() {
  const db = mongoose.connection?.db;
  if (!db || lastIdempotencyDb === db) return;
  await IdempotencyKey.collection.createIndex({ scope: 1, user: 1, key: 1 }, { unique: true });
  await IdempotencyKey.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  lastIdempotencyDb = db;
}

function idempotencyMiddleware(scope, options = {}) {
  const ttlMs = Math.max(60 * 1000, Number(options.ttlMs) || DEFAULT_TTL_MS);

  return async (req, res, next) => {
    const rawKey = req.get('Idempotency-Key') || req.get('X-Idempotency-Key');
    if (!rawKey) {
      return next();
    }

    const key = String(rawKey).trim();
    if (!KEY_PATTERN.test(key)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Invalid Idempotency-Key header. Use 8-128 alphanumeric, dash, underscore, dot, or colon characters.'
      });
    }

    if (!req.user || !req.user._id || mongoose.connection?.readyState !== 1) {
      return next();
    }

    const userId = req.user._id;
    const requestHash = computeRequestHash(scope, req.body || {});
    const expiresAt = new Date(Date.now() + ttlMs);

    let record;
    try {
      await ensureIdempotencyIndexes();
      record = await IdempotencyKey.create({
        key,
        scope,
        user: userId,
        requestHash,
        status: 'pending',
        expiresAt
      });
    } catch (err) {
      if (err && err.code === 11000) {
        const existing = await IdempotencyKey.findOne({ scope, user: userId, key }).lean();
        if (!existing) {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_IN_PROGRESS',
            message: 'Duplicate request detected. Please retry shortly.'
          });
        }

        if (existing.requestHash !== requestHash) {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
            message: 'Idempotency-Key has already been used with a different request payload.'
          });
        }

        if (existing.status === 'completed') {
          res.setHeader('X-Idempotency-Replayed', 'true');
          res.setHeader('Idempotency-Key', key);
          return res.status(existing.statusCode || 200).json(existing.responseBody);
        }

        return res.status(409).json({
          success: false,
          code: 'IDEMPOTENCY_IN_PROGRESS',
          message: 'A request with this Idempotency-Key is currently being processed. Please retry shortly.'
        });
      }
      return next(err);
    }

    res.setHeader('Idempotency-Key', key);

    let persisted = false;
    const originalJson = res.json.bind(res);

    res.json = (body) => {
      const statusCode = res.statusCode || 200;
      if (persisted) {
        return originalJson(body);
      }
      persisted = true;

      const persistPromise = statusCode >= 500
        ? IdempotencyKey.deleteOne({ _id: record._id }).catch(() => {})
        : IdempotencyKey.updateOne(
            { _id: record._id },
            {
              $set: {
                status: 'completed',
                statusCode,
                responseBody: body,
                expiresAt: new Date(Date.now() + ttlMs)
              }
            }
          ).catch(() => {});

      persistPromise.finally(() => {
        if (!res.headersSent) {
          originalJson(body);
        }
      });
      return res;
    };

    res.on('close', () => {
      if (!persisted) {
        persisted = true;
        IdempotencyKey.deleteOne({ _id: record._id, status: 'pending' }).catch(() => {});
      }
    });

    return next();
  };
}

module.exports = {
  idempotencyMiddleware,
  computeRequestHash
};
