const crypto = require('crypto');
const mongoose = require('mongoose');
const DistributedLock = require('../models/DistributedLock');
const { getRedisClient, isRedisReady } = require('./cache');

const INSTANCE_ID = `${process.env.HOSTNAME || 'node'}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
let lastLockIndexDb = null;

async function ensureLockIndexes() {
  const db = mongoose.connection?.db;
  if (!db || lastLockIndexDb === db) return;
  await DistributedLock.collection.createIndex({ key: 1 }, { unique: true });
  await DistributedLock.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  lastLockIndexDb = db;
}

function createOwnerId() {
  return `${INSTANCE_ID}:${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Acquire a distributed lease across horizontal API/worker replicas.
 * Uses Redis (`SET NX PX`) when connected, otherwise MongoDB atomic upsert on `DistributedLock`.
 */
async function acquireLock(lockKey, ttlMs = 60000, metadata = {}) {
  const safeKey = String(lockKey || '').trim().slice(0, 160);
  if (!safeKey) throw new Error('Lock key is required');

  const safeTtlMs = Math.max(1000, Number(ttlMs) || 60000);
  const ownerId = createOwnerId();

  const redis = typeof getRedisClient === 'function' ? getRedisClient() : null;
  if (redis && typeof isRedisReady === 'function' && isRedisReady()) {
    const redisKey = `gt:lock:${safeKey}`;
    try {
      const ok = await redis.set(redisKey, ownerId, { NX: true, PX: safeTtlMs });
      if (!ok) {
        return { acquired: false, backend: 'redis', ownerId: null, release: async () => false };
      }
      return {
        acquired: true,
        backend: 'redis',
        ownerId,
        release: async () => {
          try {
            const current = await redis.get(redisKey);
            if (current === ownerId) {
              await redis.del(redisKey);
              return true;
            }
          } catch {
            // Lease will expire automatically via PX TTL
          }
          return false;
        }
      };
    } catch {
      // Fall through to MongoDB lock
    }
  }

  if (mongoose.connection?.readyState !== 1) {
    return { acquired: true, backend: 'local_no_db', ownerId, release: async () => true };
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + safeTtlMs);

  try {
    await ensureLockIndexes();
    const doc = await DistributedLock.findOneAndUpdate(
      {
        key: safeKey,
        $or: [
          { expiresAt: { $lte: now } },
          { expiresAt: { $exists: false } }
        ]
      },
      {
        $set: {
          key: safeKey,
          ownerId,
          expiresAt,
          metadata
        }
      },
      {
        upsert: true,
        new: true
      }
    );

    const acquired = Boolean(doc && doc.ownerId === ownerId);
    if (!acquired) {
      return { acquired: false, backend: 'mongodb', ownerId: null, release: async () => false };
    }

    return {
      acquired: true,
      backend: 'mongodb',
      ownerId,
      release: async () => {
        try {
          const res = await DistributedLock.deleteOne({ key: safeKey, ownerId });
          return res.deletedCount > 0;
        } catch {
          return false;
        }
      }
    };
  } catch (err) {
    // E11000 duplicate key means another instance already holds an active unexpired lock
    if (err && err.code === 11000) {
      return { acquired: false, backend: 'mongodb', ownerId: null, release: async () => false };
    }
    throw err;
  }
}

async function withDistributedLock(lockKey, ttlMs, fn, metadata = {}) {
  const lock = await acquireLock(lockKey, ttlMs, metadata);
  if (!lock.acquired) {
    return { acquired: false, skipped: true, backend: lock.backend };
  }
  try {
    const result = await fn();
    return { acquired: true, skipped: false, backend: lock.backend, result };
  } finally {
    await lock.release();
  }
}

module.exports = {
  INSTANCE_ID,
  acquireLock,
  withDistributedLock
};
