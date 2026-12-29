const MAX_MEMORY_ENTRIES = 500;
const MEMORY_SWEEP_INTERVAL = 100;

const memoryStore = new Map();
const memoryVersions = new Map();

let redisClient = null;
let redisReady = false;
let initPromise = null;
let opCounter = 0;

function getMemoryVersion(namespace) {
  return memoryVersions.get(namespace) || 1;
}

function sweepExpiredMemoryEntries() {
  const now = Date.now();
  for (const [k, entry] of memoryStore.entries()) {
    if (entry.expiresAt <= now) {
      memoryStore.delete(k);
    }
  }
}

function evictIfNeeded() {
  if (memoryStore.size < MAX_MEMORY_ENTRIES) return;
  sweepExpiredMemoryEntries();
  while (memoryStore.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryStore.keys().next().value;
    if (oldestKey === undefined) break;
    memoryStore.delete(oldestKey);
  }
}

async function initCache() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return false;
  if (redisReady && redisClient) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const { createClient } = require('redis');
      const client = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: 5000,
          reconnectStrategy: (retries) => {
            if (retries > 5) return false;
            return Math.min(retries * 200, 2000);
          }
        }
      });

      client.on('error', (err) => {
        if (redisReady) {
          console.warn('⚠️ Redis cache error (falling back to memory):', err.message);
        }
        redisReady = false;
      });

      client.on('ready', () => {
        redisReady = true;
      });

      client.on('end', () => {
        redisReady = false;
      });

      await client.connect();
      redisClient = client;
      redisReady = true;
      console.log('⚡ Redis cache connected');
      return true;
    } catch (err) {
      console.warn('⚠️ Redis unavailable, using in-memory cache fallback:', err.message);
      redisReady = false;
      redisClient = null;
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

if (process.env.REDIS_URL && process.env.NODE_ENV !== 'test') {
  initCache().catch(() => {});
}

async function closeCache() {
  if (redisClient) {
    try {
      if (redisClient.isOpen) {
        await redisClient.quit();
      }
    } catch {
      // ignore shutdown error
    } finally {
      redisClient = null;
      redisReady = false;
    }
  }
}

async function getNamespaceVersion(namespace) {
  if (redisReady && redisClient) {
    try {
      const ver = await redisClient.get(`gt:ver:${namespace}`);
      return ver ? Number(ver) || 1 : 1;
    } catch {
      // fall through to memory version
    }
  }
  return getMemoryVersion(namespace);
}

function buildKey(namespace, version, key) {
  const cleanKey = typeof key === 'string' ? key : JSON.stringify(key);
  return `gt:v${version}:${namespace}:${cleanKey}`;
}

async function getCache(namespace, key) {
  const version = await getNamespaceVersion(namespace);
  const fullKey = buildKey(namespace, version, key);

  if (redisReady && redisClient) {
    try {
      const raw = await redisClient.get(fullKey);
      if (raw === null) return undefined;
      return JSON.parse(raw);
    } catch {
      // fallback to memory
    }
  }

  opCounter += 1;
  if (opCounter % MEMORY_SWEEP_INTERVAL === 0) {
    sweepExpiredMemoryEntries();
  }

  const entry = memoryStore.get(fullKey);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(fullKey);
    return undefined;
  }

  // Refresh insertion order for LRU eviction
  memoryStore.delete(fullKey);
  memoryStore.set(fullKey, entry);
  return JSON.parse(entry.value);
}

async function setCache(namespace, key, value, ttlSeconds = 60) {
  const ttl = Math.max(1, Number(ttlSeconds) || 60);
  const version = await getNamespaceVersion(namespace);
  const fullKey = buildKey(namespace, version, key);
  const serialized = JSON.stringify(value);

  if (redisReady && redisClient) {
    try {
      await redisClient.set(fullKey, serialized, { EX: ttl });
      return true;
    } catch {
      // fallback to memory
    }
  }

  evictIfNeeded();
  memoryStore.set(fullKey, {
    value: serialized,
    expiresAt: Date.now() + ttl * 1000
  });
  return true;
}

async function getOrSetCache(namespace, key, ttlSeconds, fetcher) {
  const cached = await getCache(namespace, key);
  if (cached !== undefined) {
    return { value: cached, hit: true };
  }

  const fresh = await fetcher();
  if (fresh !== undefined && fresh !== null) {
    const plain = JSON.parse(JSON.stringify(fresh));
    await setCache(namespace, key, plain, ttlSeconds);
    return { value: plain, hit: false };
  }

  return { value: fresh, hit: false };
}

async function invalidateCache(...namespaces) {
  const targets = namespaces.flat().filter(Boolean);
  for (const ns of targets) {
    const nextMemVer = getMemoryVersion(ns) + 1;
    memoryVersions.set(ns, nextMemVer);

    // Proactively prune stale memory keys for this namespace
    const needle = `:${ns}:`;
    for (const k of memoryStore.keys()) {
      if (k.includes(needle)) {
        memoryStore.delete(k);
      }
    }

    if (redisReady && redisClient) {
      try {
        await redisClient.incr(`gt:ver:${ns}`);
      } catch {
        // memory version already incremented
      }
    }
  }
}

async function clearAllCache() {
  memoryStore.clear();
  memoryVersions.clear();
  opCounter = 0;

  if (redisReady && redisClient) {
    try {
      const keys = [];
      for await (const key of redisClient.scanIterator({ MATCH: 'gt:*', COUNT: 200 })) {
        keys.push(key);
      }
      if (keys.length > 0) {
        await redisClient.del(keys);
      }
    } catch {
      // ignore if redis unreachable during reset
    }
  }
}

function getRedisClient() {
  return redisClient;
}

function isRedisReady() {
  return Boolean(redisReady && redisClient && redisClient.isOpen);
}

function getCacheStats() {
  return {
    backend: redisReady ? 'redis' : 'memory',
    redisConfigured: Boolean(process.env.REDIS_URL),
    redisConnected: redisReady,
    memoryEntries: memoryStore.size
  };
}

function stableQueryKey(obj = {}) {
  const entries = Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

module.exports = {
  initCache,
  closeCache,
  getCache,
  setCache,
  getOrSetCache,
  invalidateCache,
  clearAllCache,
  getCacheStats,
  stableQueryKey,
  getRedisClient,
  isRedisReady
};
