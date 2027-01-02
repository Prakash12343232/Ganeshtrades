const argon2 = require('argon2');
const bcrypt = require('bcryptjs');

/**
 * OWASP-aligned Argon2id configuration.
 * - type: argon2id (hybrid resistance against side-channel and GPU/ASIC cracking)
 * - memoryCost: 19 MiB (19456 KiB), timeCost: 2, parallelism: 1
 *   Provides strong memory-hard protection while staying safe against memory
 *   exhaustion on constrained containers under concurrent logins.
 */
const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1
});

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$/;

function isArgon2idHash(hash) {
  return typeof hash === 'string' && hash.startsWith('$argon2id$');
}

function isBcryptHash(hash) {
  return typeof hash === 'string' && BCRYPT_HASH_PATTERN.test(hash);
}

/**
 * Hash a plaintext password using Argon2id.
 * @param {string} plainPassword
 * @returns {Promise<string>}
 */
async function hashPassword(plainPassword) {
  if (typeof plainPassword !== 'string' || plainPassword.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  return argon2.hash(plainPassword, ARGON2_OPTIONS);
}

/**
 * Check whether an existing stored hash should be transparently upgraded to
 * the current Argon2id parameters (e.g. legacy bcrypt or weaker Argon2 hashes).
 * @param {string} storedHash
 * @returns {boolean}
 */
function needsPasswordUpgrade(storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (isArgon2idHash(storedHash)) {
    try {
      return argon2.needsRehash(storedHash, ARGON2_OPTIONS);
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Verify a candidate password against either an Argon2id hash (current) or a
 * legacy bcrypt hash (for transparent migration on login/password change).
 *
 * @param {string} candidatePassword
 * @param {string} storedHash
 * @returns {Promise<{ matched: boolean, needsUpgrade: boolean }>}
 */
async function verifyPassword(candidatePassword, storedHash) {
  if (
    typeof candidatePassword !== 'string' ||
    candidatePassword.length === 0 ||
    typeof storedHash !== 'string' ||
    storedHash.length === 0
  ) {
    return { matched: false, needsUpgrade: false };
  }

  if (storedHash.startsWith('$argon2')) {
    try {
      const matched = await argon2.verify(storedHash, candidatePassword);
      return {
        matched,
        needsUpgrade: matched ? needsPasswordUpgrade(storedHash) : false
      };
    } catch {
      return { matched: false, needsUpgrade: false };
    }
  }

  if (isBcryptHash(storedHash)) {
    try {
      const matched = await bcrypt.compare(candidatePassword, storedHash);
      return {
        matched,
        needsUpgrade: matched
      };
    } catch {
      return { matched: false, needsUpgrade: false };
    }
  }

  return { matched: false, needsUpgrade: false };
}

module.exports = {
  ARGON2_OPTIONS,
  isArgon2idHash,
  isBcryptHash,
  hashPassword,
  needsPasswordUpgrade,
  verifyPassword
};
