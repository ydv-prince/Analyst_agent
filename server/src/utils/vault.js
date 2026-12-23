import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits recommended for GCM
const DEK_LENGTH = 32; // 256 bits
const AUTH_TAG_LENGTH = 16; // 128 bits

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const HEX_IV_REGEX = /^[0-9a-fA-F]{24}$/;
const HEX_TAG_REGEX = /^[0-9a-fA-F]{32}$/;
const HEX_STRING_REGEX = /^[0-9a-fA-F]+$/;

// Development fallback key (64 hex characters = 32 bytes)
// EXPLICITLY restricted to non-production environments only.
const DEV_FALLBACK_KEK = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/**
 * Retrieves the Key Encryption Key (KEK) for a specific version.
 * Supports explicit versioned keys (ENCRYPTION_MASTER_KEY_V1, ENCRYPTION_MASTER_KEY_V2, etc.).
 *
 * Rules:
 * 1. For version 1, checks ENCRYPTION_MASTER_KEY_V1, then legacy alias ENCRYPTION_MASTER_KEY.
 * 2. For version > 1, strictly requires ENCRYPTION_MASTER_KEY_V{version} and NEVER silently
 *    falls back to unversioned keys.
 * 3. Validates all keys as exactly 64 hexadecimal characters (32 bytes).
 * 4. In production (NODE_ENV === 'production'), missing or malformed keys throw immediately.
 * 5. Development fallback is strictly restricted to non-production environments when no key is set.
 */
export function getKek(version = 1) {
  const vNum = parseInt(version, 10) || 1;
  const versionedEnvName = `ENCRYPTION_MASTER_KEY_V${vNum}`;

  let rawKey;
  if (vNum === 1) {
    rawKey = process.env[versionedEnvName] || process.env.ENCRYPTION_MASTER_KEY;
  } else {
    rawKey = process.env[versionedEnvName];
  }

  if (rawKey !== undefined && rawKey !== null && String(rawKey).trim() !== '') {
    const trimmed = String(rawKey).trim();
    if (!HEX_KEY_REGEX.test(trimmed)) {
      throw new Error(`Invalid master encryption key for version ${vNum}: must be exactly 64 hexadecimal characters (32 bytes).`);
    }
    const env = String(process.env.NODE_ENV || '').trim().toLowerCase();
    if ((env === 'production' || env === 'prod' || env === 'staging') && trimmed.toLowerCase() === DEV_FALLBACK_KEK) {
      throw new Error(`CRITICAL: Master encryption key for version ${vNum} must not use the development fallback key in production environment.`);
    }
    return Buffer.from(trimmed, 'hex');
  }

  // Key is absent
  const env = String(process.env.NODE_ENV || '').trim().toLowerCase();
  if (env === 'production' || env === 'prod' || env === 'staging') {
    const keyHint = vNum === 1 ? 'ENCRYPTION_MASTER_KEY_V1 or ENCRYPTION_MASTER_KEY' : versionedEnvName;
    throw new Error(`CRITICAL: Master encryption key missing for version ${vNum} (set ${keyHint}) in production environment.`);
  }

  // In non-production, return development fallback ONLY if version is 1
  if (vNum === 1) {
    return Buffer.from(DEV_FALLBACK_KEK, 'hex');
  }

  throw new Error(`CRITICAL: Version-specific master encryption key missing for version ${vNum} (set ${versionedEnvName}).`);
}

/**
 * Validates master encryption key configuration during application startup.
 * In production, fails startup if KEK is absent or malformed.
 * Validates all configured versioned keys (ENCRYPTION_MASTER_KEY_V<N>) to prevent runtime failures.
 */
export function assertKekConfig() {
  const isProd = process.env.NODE_ENV === 'production';

  // 1. In production, Version 1 key is strictly mandatory
  if (isProd) {
    getKek(1);
  }

  // 2. Validate all configured environment variables matching ENCRYPTION_MASTER_KEY_V<number>
  const envKeys = Object.keys(process.env);
  for (const envKey of envKeys) {
    const match = envKey.match(/^ENCRYPTION_MASTER_KEY_V(\d+)$/);
    if (match) {
      const vNum = parseInt(match[1], 10);
      getKek(vNum);
    }
  }

  // 3. Validate unversioned ENCRYPTION_MASTER_KEY if configured in any environment
  if (
    process.env.ENCRYPTION_MASTER_KEY !== undefined &&
    process.env.ENCRYPTION_MASTER_KEY !== null &&
    String(process.env.ENCRYPTION_MASTER_KEY).trim() !== ''
  ) {
    const trimmed = String(process.env.ENCRYPTION_MASTER_KEY).trim();
    if (!HEX_KEY_REGEX.test(trimmed)) {
      throw new Error('Invalid master encryption key for ENCRYPTION_MASTER_KEY: must be exactly 64 hexadecimal characters (32 bytes).');
    }
  }
}

/**
 * Constructs an authenticated additional data (AAD) string for AES-256-GCM.
 * Cryptographically binds ciphertext to the owner, provider, and context version.
 */
export function buildAad({ userId, provider, contextVersion = 'v1' }) {
  if (contextVersion === 'none') {
    return null;
  }
  if (!userId || !provider) {
    throw new Error('userId and provider are required to construct encryption AAD');
  }
  return `analyst-agent:${contextVersion}:${String(userId).trim()}:${String(provider).toLowerCase().trim()}`;
}

/**
 * Masks an API key for safe UI and API presentation.
 * Retains safe prefix and suffix characters without revealing the secret core.
 */
export function maskApiKey(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return '****';
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return '****';

  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

/**
 * Validates all cryptographic input components for length, structure, and hex encoding.
 */
export function validateCryptoInput({ encryptedKey, wrappedDek, nonce, authTag, keyVersion = 1 }) {
  if (!encryptedKey || typeof encryptedKey !== 'string' || !HEX_STRING_REGEX.test(encryptedKey) || encryptedKey.length % 2 !== 0) {
    const err = new Error('Cryptographic validation failed: Invalid ciphertext format');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  if (!nonce || typeof nonce !== 'string' || !HEX_IV_REGEX.test(nonce)) {
    const err = new Error('Cryptographic validation failed: Invalid nonce format or length (must be 24 hex characters)');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  if (!authTag || typeof authTag !== 'string' || !HEX_TAG_REGEX.test(authTag)) {
    const err = new Error('Cryptographic validation failed: Invalid auth tag format or length (must be 32 hex characters)');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  if (!wrappedDek || typeof wrappedDek !== 'string') {
    const err = new Error('Cryptographic validation failed: Wrapped DEK payload is required');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  const parts = wrappedDek.split(':');
  if (parts.length !== 3) {
    const err = new Error('Cryptographic validation failed: Malformed wrapped DEK structure');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  const [dekCiphertext, dekNonceHex, dekAuthTagHex] = parts;
  if (!HEX_STRING_REGEX.test(dekCiphertext) || dekCiphertext.length !== 64) {
    const err = new Error('Cryptographic validation failed: Invalid wrapped DEK ciphertext');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  if (!HEX_IV_REGEX.test(dekNonceHex)) {
    const err = new Error('Cryptographic validation failed: Invalid wrapped DEK nonce');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  if (!HEX_TAG_REGEX.test(dekAuthTagHex)) {
    const err = new Error('Cryptographic validation failed: Invalid wrapped DEK auth tag');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  const vNum = parseInt(keyVersion, 10);
  if (isNaN(vNum) || vNum < 1) {
    const err = new Error('Cryptographic validation failed: Invalid key version');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }
}

/**
 * Encrypts a plaintext API key using envelope encryption (DEK + KEK) and binds it with AAD.
 *
 * 1. Generates a unique, cryptographically random 256-bit DEK.
 * 2. Encrypts payload with DEK using AES-256-GCM and supplied AAD.
 * 3. Wraps (encrypts) the DEK with the environment KEK using AES-256-GCM.
 * 4. Returns ciphertext, wrapped DEK, nonces, auth tags, and key version.
 */
export function encryptCredential(plaintextKey, keyVersion = 1, aad = null) {
  if (!plaintextKey || typeof plaintextKey !== 'string' || !plaintextKey.trim()) {
    throw new Error('Plaintext credential must be a non-empty string');
  }

  // 1. Generate unique random DEK
  const dek = crypto.randomBytes(DEK_LENGTH);

  // 2. Encrypt payload with DEK
  const nonce = crypto.randomBytes(IV_LENGTH);
  const payloadCipher = crypto.createCipheriv(ALGORITHM, dek, nonce);

  if (aad) {
    payloadCipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, 'utf8'));
  }

  let encryptedKey = payloadCipher.update(plaintextKey.trim(), 'utf8', 'hex');
  encryptedKey += payloadCipher.final('hex');
  const authTag = payloadCipher.getAuthTag().toString('hex');

  // 3. Wrap DEK with KEK
  const kek = getKek(keyVersion);
  const dekNonce = crypto.randomBytes(IV_LENGTH);
  const wrapCipher = crypto.createCipheriv(ALGORITHM, kek, dekNonce);
  const wrappedDekCiphertext = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]).toString('hex');
  const wrappedDekAuthTag = wrapCipher.getAuthTag().toString('hex');

  // Format wrapped DEK composite string: <ciphertext>:<nonceHex>:<authTagHex>
  const wrappedDek = `${wrappedDekCiphertext}:${dekNonce.toString('hex')}:${wrappedDekAuthTag}`;

  return {
    encryptedKey,
    wrappedDek,
    nonce: nonce.toString('hex'),
    authTag,
    keyVersion,
    aadVersion: aad ? 'v1' : 'none',
    keyMask: maskApiKey(plaintextKey)
  };
}

/**
 * Decrypts an envelope-encrypted credential in memory.
 *
 * 1. Validates cryptographic inputs (lengths, structure, hex).
 * 2. Unwraps the DEK using the KEK corresponding to keyVersion.
 * 3. Decrypts the payload using the recovered DEK and verifies AAD.
 * 4. Returns the plaintext secret string.
 */
export function decryptCredential({
  encryptedKey,
  wrappedDek,
  nonce,
  authTag,
  keyVersion = 1,
  aad = null,
  aadVersion = 'v1'
}) {
  // Validate all inputs before creating crypto objects
  validateCryptoInput({ encryptedKey, wrappedDek, nonce, authTag, keyVersion });

  const effectiveAadVersion = (aadVersion === undefined || aadVersion === null || aadVersion === 'none')
    ? 'none'
    : aadVersion;

  if (effectiveAadVersion === 'v1') {
    if (!aad) {
      const error = new Error('Cryptographic validation failed: Authentication context (AAD) is required for context v1');
      error.code = 'CRYPTO_INPUT_INVALID';
      throw error;
    }
  } else if (effectiveAadVersion === 'none') {
    if (aad) {
      const error = new Error('Cryptographic validation failed: AAD must not be provided for context version none');
      error.code = 'CRYPTO_INPUT_INVALID';
      throw error;
    }
  } else {
    const error = new Error(`Cryptographic validation failed: Unsupported AAD context version '${aadVersion}'`);
    error.code = 'CRYPTO_INPUT_INVALID';
    throw error;
  }

  // 1. Unwrap DEK using KEK
  const [dekCiphertext, dekNonceHex, dekAuthTagHex] = wrappedDek.split(':');
  const kek = getKek(keyVersion);

  const unwrapDecipher = crypto.createDecipheriv(ALGORITHM, kek, Buffer.from(dekNonceHex, 'hex'));
  unwrapDecipher.setAuthTag(Buffer.from(dekAuthTagHex, 'hex'));

  let dek;
  try {
    dek = Buffer.concat([
      unwrapDecipher.update(Buffer.from(dekCiphertext, 'hex')),
      unwrapDecipher.final()
    ]);
  } catch (err) {
    const error = new Error('Failed to unwrap DEK: Master key mismatch or corrupted payload');
    error.code = 'DEK_UNWRAP_FAILED';
    throw error;
  }

  // 2. Decrypt payload with recovered DEK
  const payloadDecipher = crypto.createDecipheriv(ALGORITHM, dek, Buffer.from(nonce, 'hex'));
  payloadDecipher.setAuthTag(Buffer.from(authTag, 'hex'));

  if (aad && aadVersion !== 'none') {
    payloadDecipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, 'utf8'));
  }

  let plaintext;
  try {
    plaintext = payloadDecipher.update(encryptedKey, 'hex', 'utf8') + payloadDecipher.final('utf8');
  } catch (err) {
    const error = new Error('Failed to decrypt credential: Authentication tag mismatch or corrupted ciphertext');
    error.code = 'PAYLOAD_DECRYPT_FAILED';
    throw error;
  }

  return plaintext;
}

/**
 * Rotates the KEK for a credential record without re-encrypting the underlying payload.
 * Unwraps the DEK using oldVersion, and re-wraps it with newVersion KEK.
 */
export function rotateCredentialDek(storedRecord, newKeyVersion = 2) {
  const currentKeyVersion = storedRecord.keyVersion || 1;
  const newV = parseInt(newKeyVersion, 10);

  if (!storedRecord.wrappedDek || typeof storedRecord.wrappedDek !== 'string') {
    const err = new Error('Cannot rotate credential: Missing or invalid wrapped DEK');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  const parts = storedRecord.wrappedDek.split(':');
  if (parts.length !== 3) {
    const err = new Error('Cannot rotate credential: Malformed wrapped DEK structure');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  const [dekCiphertext, dekNonceHex, dekAuthTagHex] = parts;
  if (!HEX_STRING_REGEX.test(dekCiphertext) || dekCiphertext.length !== 64 ||
      !HEX_IV_REGEX.test(dekNonceHex) || !HEX_TAG_REGEX.test(dekAuthTagHex)) {
    const err = new Error('Cannot rotate credential: Corrupted wrapped DEK format');
    err.code = 'CRYPTO_INPUT_INVALID';
    throw err;
  }

  // 1. Unwrap DEK with current KEK
  const oldKek = getKek(currentKeyVersion);
  const unwrapDecipher = crypto.createDecipheriv(ALGORITHM, oldKek, Buffer.from(dekNonceHex, 'hex'));
  unwrapDecipher.setAuthTag(Buffer.from(dekAuthTagHex, 'hex'));

  let dek;
  try {
    dek = Buffer.concat([
      unwrapDecipher.update(Buffer.from(dekCiphertext, 'hex')),
      unwrapDecipher.final()
    ]);
  } catch (err) {
    const error = new Error('Failed to unwrap DEK during rotation: Master key mismatch or corrupted payload');
    error.code = 'DEK_UNWRAP_FAILED';
    throw error;
  }

  // 2. Re-wrap DEK with new KEK
  const newKek = getKek(newV);
  const newDekNonce = crypto.randomBytes(IV_LENGTH);
  const wrapCipher = crypto.createCipheriv(ALGORITHM, newKek, newDekNonce);
  const newWrappedCiphertext = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]).toString('hex');
  const newWrappedAuthTag = wrapCipher.getAuthTag().toString('hex');

  const newWrappedDek = `${newWrappedCiphertext}:${newDekNonce.toString('hex')}:${newWrappedAuthTag}`;

  return {
    wrappedDek: newWrappedDek,
    keyVersion: newV
  };
}

/**
 * Controlled persistence helper for single record KEK rotation.
 * Uses atomic findOneAndUpdate with version precondition.
 */
export async function rotateApiKeyRecord(recordId, newKeyVersion = 2) {
  const ApiKey = (await import('../models/ApiKey.js')).default;
  const record = await ApiKey.findById(recordId);
  if (!record) {
    const err = new Error(`ApiKey record not found: ${recordId}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (record.keyVersion === newKeyVersion) {
    return { rotated: false, record };
  }

  const rotation = rotateCredentialDek(record, newKeyVersion);

  const updated = await ApiKey.findOneAndUpdate(
    { _id: record._id, keyVersion: record.keyVersion },
    { $set: { wrappedDek: rotation.wrappedDek, keyVersion: newKeyVersion } },
    { new: true }
  );

  return { rotated: Boolean(updated), record: updated || record };
}

/**
 * Controlled persistence helper for batch KEK rotation across stored credentials.
 * Safe, idempotent, and resumable.
 */
export async function rotateAllApiKeyRecords({ fromVersion = 1, toVersion = 2 } = {}) {
  const ApiKey = (await import('../models/ApiKey.js')).default;

  // Validate that the destination KEK exists before starting
  getKek(toVersion);

  const records = await ApiKey.find({ keyVersion: fromVersion });
  let rotated = 0;
  let failed = 0;
  const errors = [];

  for (const record of records) {
    try {
      const rotation = rotateCredentialDek(record, toVersion);
      const res = await ApiKey.findOneAndUpdate(
        { _id: record._id, keyVersion: fromVersion },
        { $set: { wrappedDek: rotation.wrappedDek, keyVersion: toVersion } }
      );
      if (res) {
        rotated++;
      }
    } catch (err) {
      failed++;
      errors.push({ id: record._id, error: err.message, code: err.code });
    }
  }

  return {
    total: records.length,
    rotated,
    failed,
    errors
  };
}

/**
 * Explicit migration helper for legacy Phase 2 records (without AAD).
 * Converts legacy records to AAD-bound records via controlled re-encryption.
 */
export async function migratePhase2RecordsToAad({ batchSize = 100 } = {}) {
  const ApiKey = (await import('../models/ApiKey.js')).default;
  const legacyRecords = await ApiKey.find({
    $or: [{ aadVersion: 'none' }, { aadVersion: { $exists: false } }]
  }).limit(batchSize);

  let migrated = 0;
  let failed = 0;
  const errors = [];

  for (const record of legacyRecords) {
    try {
      // Decrypt explicitly in legacy mode (aad: null, aadVersion: 'none')
      const plaintext = decryptCredential({
        encryptedKey: record.encryptedKey,
        wrappedDek: record.wrappedDek,
        nonce: record.nonce,
        authTag: record.authTag,
        keyVersion: record.keyVersion,
        aad: null,
        aadVersion: 'none'
      });

      // Construct AAD
      const aad = buildAad({
        userId: record.userId.toString(),
        provider: record.provider,
        contextVersion: 'v1'
      });

      // Re-encrypt with AAD
      const newEnvelope = encryptCredential(plaintext, record.keyVersion || 1, aad);

      // Atomic update with precondition to ensure idempotence and race safety
      const res = await ApiKey.findOneAndUpdate(
        {
          _id: record._id,
          $or: [{ aadVersion: 'none' }, { aadVersion: { $exists: false } }, { aadVersion: null }]
        },
        {
          $set: {
            encryptedKey: newEnvelope.encryptedKey,
            wrappedDek: newEnvelope.wrappedDek,
            nonce: newEnvelope.nonce,
            authTag: newEnvelope.authTag,
            aadVersion: 'v1'
          }
        }
      );
      if (res) {
        migrated++;
      }
    } catch (err) {
      failed++;
      errors.push({ id: record._id, error: err.message });
    }
  }

  return { total: legacyRecords.length, migrated, failed, errors };
}
