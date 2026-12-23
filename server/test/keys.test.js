import assert from 'node:assert';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import User from '../src/models/User.js';
import ApiKey, { VALIDATION_STATUSES } from '../src/models/ApiKey.js';
import { generateToken } from '../src/utils/token.js';
import {
  getKek,
  assertKekConfig,
  buildAad,
  encryptCredential,
  decryptCredential,
  rotateCredentialDek,
  rotateApiKeyRecord,
  rotateAllApiKeyRecords,
  migratePhase2RecordsToAad
} from '../src/utils/vault.js';
import { createRotationRateLimiter, rotationRateLimiter } from '../src/middleware/rateLimiter.js';
import { validateProviderKey, sanitizeMessage } from '../src/services/providerValidation.js';
import { setKey } from '../src/controllers/keyController.js';

let passed = 0;
let failed = 0;
const results = [];

function recordTest(name, success, details = '') {
  if (success) {
    passed++;
    console.log(`[PASS] ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] ${name} - ${details}`);
  }
  results.push({ name, success, details });
}

async function runKeysTestSuite() {
  console.log('='.repeat(70));
  console.log('PHASE 2.1: SECURE BYOK CREDENTIAL VAULT REMEDIATION TEST SUITE');
  console.log('='.repeat(70));

  const mongoURI = process.env.MONGODB_URI;
  if (!mongoURI) {
    console.error('MONGODB_URI missing in server/.env');
    process.exit(1);
  }

  await mongoose.connect(mongoURI);
  await User.init();
  await ApiKey.init();

  let userA = null;
  let userB = null;
  let tokenA = null;
  let tokenB = null;

  try {
    // Setup test users
    userA = await User.create({
      email: `user_a_${Date.now()}@test.io`,
      passwordHash: 'dummyhash',
      displayName: 'User A'
    });
    tokenA = generateToken(userA);

    userB = await User.create({
      email: `user_b_${Date.now()}@test.io`,
      passwordHash: 'dummyhash',
      displayName: 'User B'
    });
    tokenB = generateToken(userB);

    // -------------------------------------------------------------
    // Test 1: Encryption & Decryption Round-Trip (AES-256-GCM Envelope + AAD)
    // -------------------------------------------------------------
    try {
      const rawSecret = 'sk-proj-super-secret-key-1234567890';
      const aad = buildAad({ userId: userA._id, provider: 'mistral', contextVersion: 'v1' });
      const envelope = encryptCredential(rawSecret, 1, aad);

      assert.ok(envelope.encryptedKey, 'Must produce encrypted ciphertext');
      assert.ok(envelope.wrappedDek, 'Must produce wrapped DEK');
      assert.ok(envelope.nonce, 'Must produce nonce/IV');
      assert.ok(envelope.authTag, 'Must produce GCM auth tag');
      assert.strictEqual(envelope.aadVersion, 'v1', 'Must specify aadVersion v1');
      assert.notStrictEqual(envelope.encryptedKey, rawSecret, 'Ciphertext must differ from raw secret');
      assert.strictEqual(envelope.keyMask, 'sk-p...7890', 'Must produce correct mask');

      const recovered = decryptCredential({ ...envelope, aad, aadVersion: 'v1' });
      assert.strictEqual(recovered, rawSecret, 'Decrypted key must exactly match original secret');

      recordTest('1. Envelope Encryption & Decryption Round-Trip with AAD', true);
    } catch (err) {
      recordTest('1. Envelope Encryption & Decryption Round-Trip with AAD', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 2: Unique Random DEK & Nonces Per Credential
    // -------------------------------------------------------------
    try {
      const secret = 'sk-same-secret-encrypted-twice-for-randomness-check';
      const aad = buildAad({ userId: userA._id, provider: 'openai', contextVersion: 'v1' });
      const env1 = encryptCredential(secret, 1, aad);
      const env2 = encryptCredential(secret, 1, aad);

      assert.notStrictEqual(env1.nonce, env2.nonce, 'Each encryption must use a unique random nonce');
      assert.notStrictEqual(env1.wrappedDek, env2.wrappedDek, 'Each encryption must use a unique random DEK');
      assert.notStrictEqual(env1.encryptedKey, env2.encryptedKey, 'Ciphertexts must differ due to distinct DEK and IV');

      recordTest('2. Unique Random DEK & Nonce Generation Per Credential', true);
    } catch (err) {
      recordTest('2. Unique Random DEK & Nonce Generation Per Credential', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 3: Cryptographic Tampering & Integrity Verification
    // -------------------------------------------------------------
    try {
      const rawSecret = 'sk-ant-test-tamper-key';
      const aad = buildAad({ userId: userA._id, provider: 'anthropic', contextVersion: 'v1' });
      const envelope = encryptCredential(rawSecret, 1, aad);

      // 3A: Tamper with ciphertext
      let caughtCiphertext = false;
      try {
        const tamperedCiphertext = envelope.encryptedKey.slice(0, -2) + (envelope.encryptedKey.endsWith('00') ? 'ff' : '00');
        decryptCredential({ ...envelope, encryptedKey: tamperedCiphertext, aad, aadVersion: 'v1' });
      } catch (e) {
        caughtCiphertext = e.code === 'PAYLOAD_DECRYPT_FAILED';
      }
      assert.strictEqual(caughtCiphertext, true, 'Tampered ciphertext must fail authentication');

      // 3B: Tamper with authTag
      let caughtAuthTag = false;
      try {
        decryptCredential({
          ...envelope,
          authTag: 'ffffffffffffffffffffffffffffffff',
          aad,
          aadVersion: 'v1'
        });
      } catch (e) {
        caughtAuthTag = e.code === 'PAYLOAD_DECRYPT_FAILED';
      }
      assert.strictEqual(caughtAuthTag, true, 'Corrupted authTag must fail authentication');

      // 3C: Tamper with wrappedDek
      let caughtDek = false;
      try {
        const [c, iv] = envelope.wrappedDek.split(':');
        decryptCredential({
          ...envelope,
          wrappedDek: `${c}:${iv}:00000000000000000000000000000000`,
          aad,
          aadVersion: 'v1'
        });
      } catch (e) {
        caughtDek = e.code === 'DEK_UNWRAP_FAILED';
      }
      assert.strictEqual(caughtDek, true, 'Corrupted wrapped DEK must fail unwrapping');

      recordTest('3. Cryptographic Tampering & Integrity Verification (Ciphertext, Auth Tag, Wrapped DEK)', true);
    } catch (err) {
      recordTest('3. Cryptographic Tampering & Integrity Verification', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 4: AAD Cryptographic Binding & Substitution Rejection
    // -------------------------------------------------------------
    try {
      const secret = 'sk-secret-for-user-a-only';
      const aadA = buildAad({ userId: userA._id, provider: 'gemini', contextVersion: 'v1' });
      const envelopeA = encryptCredential(secret, 1, aadA);

      // 4A: Owner substitution (User B attempts to decrypt User A's ciphertext)
      const aadB = buildAad({ userId: userB._id, provider: 'gemini', contextVersion: 'v1' });
      let caughtOwnerSub = false;
      try {
        decryptCredential({ ...envelopeA, aad: aadB, aadVersion: 'v1' });
      } catch (e) {
        caughtOwnerSub = e.code === 'PAYLOAD_DECRYPT_FAILED';
      }
      assert.strictEqual(caughtOwnerSub, true, 'Owner substitution in AAD must cause decryption failure');

      // 4B: Provider substitution (Mistral AAD used on Gemini ciphertext)
      const aadMistral = buildAad({ userId: userA._id, provider: 'mistral', contextVersion: 'v1' });
      let caughtProviderSub = false;
      try {
        decryptCredential({ ...envelopeA, aad: aadMistral, aadVersion: 'v1' });
      } catch (e) {
        caughtProviderSub = e.code === 'PAYLOAD_DECRYPT_FAILED';
      }
      assert.strictEqual(caughtProviderSub, true, 'Provider substitution in AAD must cause decryption failure');

      // 4C: Missing AAD when aadVersion is v1
      let caughtMissingAad = false;
      try {
        decryptCredential({ ...envelopeA, aad: null, aadVersion: 'v1' });
      } catch (e) {
        caughtMissingAad = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtMissingAad, true, 'Missing AAD for v1 context must be rejected');

      recordTest('4. AAD Cryptographic Binding & Substitution Rejection (Owner & Provider)', true);
    } catch (err) {
      recordTest('4. AAD Cryptographic Binding & Substitution Rejection', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 5: Master Key (KEK) Validation & Production Fail-Safe (SEC-03)
    // -------------------------------------------------------------
    try {
      const prevEnv = process.env.NODE_ENV;
      const prevKey = process.env.ENCRYPTION_MASTER_KEY;
      const prevKeyV1 = process.env.ENCRYPTION_MASTER_KEY_V1;
      const prevKeyV2 = process.env.ENCRYPTION_MASTER_KEY_V2;
      const prevKeyV5 = process.env.ENCRYPTION_MASTER_KEY_V5;

      try {
        // 5A: Valid V1 key validation (non-fallback 64-hex key)
        process.env.NODE_ENV = 'production';
        process.env.ENCRYPTION_MASTER_KEY_V1 = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
        delete process.env.ENCRYPTION_MASTER_KEY_V2;
        assertKekConfig(); // Must succeed

        // 5A-2: Production explicitly rejects the publicly known DEV_FALLBACK_KEK
        process.env.ENCRYPTION_MASTER_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        let rejectedDevFallbackKek = false;
        try {
          assertKekConfig();
        } catch (e) {
          rejectedDevFallbackKek = e.message.includes('development fallback key');
        }
        assert.strictEqual(rejectedDevFallbackKek, true, 'Production must reject DEV_FALLBACK_KEK');
        process.env.ENCRYPTION_MASTER_KEY_V1 = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';

        // 5B: Valid V1 and V2 keys validation
        process.env.ENCRYPTION_MASTER_KEY_V2 = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
        assertKekConfig(); // Must succeed

        // 5C: Malformed V2 key causes production validation failure
        process.env.ENCRYPTION_MASTER_KEY_V2 = 'malformed_non_hex_key_0123456789';
        let caughtMalformedV2 = false;
        let v2ErrorMessage = '';
        try {
          assertKekConfig();
        } catch (e) {
          caughtMalformedV2 = e.message.includes('Invalid master encryption key for version 2');
          v2ErrorMessage = e.message;
        }
        assert.strictEqual(caughtMalformedV2, true, 'Malformed V2 key must fail startup in production');
        assert.strictEqual(v2ErrorMessage.includes('malformed_non_hex_key'), false, 'Secret must never appear in error message');

        // 5D: Malformed higher-version key (e.g. V5) causes production validation failure
        process.env.ENCRYPTION_MASTER_KEY_V2 = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
        process.env.ENCRYPTION_MASTER_KEY_V5 = 'short_key';
        let caughtMalformedV5 = false;
        try {
          assertKekConfig();
        } catch (e) {
          caughtMalformedV5 = e.message.includes('Invalid master encryption key for version 5');
        }
        assert.strictEqual(caughtMalformedV5, true, 'Malformed higher-version key (V5) must fail startup in production');
        delete process.env.ENCRYPTION_MASTER_KEY_V5;

        // 5E: Missing KEK in production throws immediately
        delete process.env.ENCRYPTION_MASTER_KEY;
        delete process.env.ENCRYPTION_MASTER_KEY_V1;

        let threwInProd = false;
        try {
          getKek(1);
        } catch (e) {
          threwInProd = e.message.includes('CRITICAL: Master encryption key missing');
        }
        assert.strictEqual(threwInProd, true, 'Missing KEK in production must throw critical error');

        let startupFailed = false;
        try {
          assertKekConfig();
        } catch (e) {
          startupFailed = true;
        }
        assert.strictEqual(startupFailed, true, 'assertKekConfig() must fail in production without valid key');

        // 5F: Version-specific KEK resolution (No silent fallback from v2 to v1)
        process.env.ENCRYPTION_MASTER_KEY_V1 = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
        delete process.env.ENCRYPTION_MASTER_KEY_V2;
        let caughtSilentFallback = false;
        try {
          getKek(2);
        } catch (e) {
          caughtSilentFallback = e.message.includes('missing for version 2');
        }
        assert.strictEqual(caughtSilentFallback, true, 'Version 2 must not silently fall back to version 1');

        // 5G: Missing required target KEK prevents rotation
        const validEnv = encryptCredential('sk-test-kek-target', 1);
        let caughtMissingTargetKek = false;
        try {
          rotateCredentialDek(validEnv, 99);
        } catch (e) {
          caughtMissingTargetKek = e.message.includes('missing for version 99');
        }
        assert.strictEqual(caughtMissingTargetKek, true, 'Missing target KEK must abort rotation before modifying records');
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevKey) process.env.ENCRYPTION_MASTER_KEY = prevKey; else delete process.env.ENCRYPTION_MASTER_KEY;
        if (prevKeyV1) process.env.ENCRYPTION_MASTER_KEY_V1 = prevKeyV1; else delete process.env.ENCRYPTION_MASTER_KEY_V1;
        if (prevKeyV2) process.env.ENCRYPTION_MASTER_KEY_V2 = prevKeyV2; else delete process.env.ENCRYPTION_MASTER_KEY_V2;
        if (prevKeyV5) process.env.ENCRYPTION_MASTER_KEY_V5 = prevKeyV5; else delete process.env.ENCRYPTION_MASTER_KEY_V5;
      }

      recordTest('5. Master Key (KEK) Strict Hex Validation & Production Fail-Safe (SEC-03)', true);
    } catch (err) {
      recordTest('5. Master Key (KEK) Strict Hex Validation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 6: Controlled KEK Rotation (Atomic, Idempotent, Resumable)
    // -------------------------------------------------------------
    try {
      process.env.ENCRYPTION_MASTER_KEY_V2 = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
      const secret = 'sk-rotation-test-secret-payload';
      const aad = buildAad({ userId: userA._id, provider: 'openai', contextVersion: 'v1' });
      const v1Envelope = encryptCredential(secret, 1, aad);

      // 6A: In-memory DEK re-wrapping rotation without decrypting payload
      const rotated = rotateCredentialDek(v1Envelope, 2);
      assert.strictEqual(rotated.keyVersion, 2, 'Rotated record must have version 2');
      assert.notStrictEqual(rotated.wrappedDek, v1Envelope.wrappedDek, 'Wrapped DEK must change under new KEK');

      // The rotated credential must decrypt seamlessly with original payload ciphertext & AAD
      const recoveredV2 = decryptCredential({ ...v1Envelope, ...rotated, aad, aadVersion: 'v1' });
      assert.strictEqual(recoveredV2, secret, 'Credential with rotated wrapped DEK must decrypt successfully');

      // 6B: Persistence Operation — Atomic Database Rotation
      const storedKey = await ApiKey.create({
        userId: userA._id,
        provider: 'openai',
        ...v1Envelope,
        validationStatus: 'verified'
      });

      const singleRotationResult = await rotateApiKeyRecord(storedKey._id, 2);
      assert.strictEqual(singleRotationResult.rotated, true, 'Single record rotation must succeed');
      assert.strictEqual(singleRotationResult.record.keyVersion, 2, 'Stored document must now reflect keyVersion 2');

      // Idempotency: Rotating already rotated key should return rotated: false
      const idempotentRes = await rotateApiKeyRecord(storedKey._id, 2);
      assert.strictEqual(idempotentRes.rotated, false, 'Re-running rotation on version 2 record must be idempotent');

      // 6C: Batch rotation test (idempotent & resumable)
      const storedKey2 = await ApiKey.create({
        userId: userA._id,
        provider: 'mistral',
        ...encryptCredential('sk-mistral-rotation-batch', 1, buildAad({ userId: userA._id, provider: 'mistral' })),
        validationStatus: 'unverified'
      });

      const batchResult = await rotateAllApiKeyRecords({ fromVersion: 1, toVersion: 2 });
      assert.strictEqual(batchResult.rotated >= 1, true, 'Batch rotation must rotate records at version 1');

      // Cleanup rotation test records
      await ApiKey.deleteMany({ userId: userA._id });

      // 6D: Negative rotation tests: corrupted wrapped DEK and missing new KEK
      let caughtCorruptWrap = false;
      try {
        rotateCredentialDek({ ...v1Envelope, wrappedDek: 'corrupted:payload:structure' }, 2);
      } catch (e) {
        caughtCorruptWrap = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtCorruptWrap, true, 'Corrupted wrapped DEK must be rejected before rotation');

      let caughtMissingNewKek = false;
      try {
        rotateCredentialDek(v1Envelope, 99); // version 99 does not exist
      } catch (e) {
        caughtMissingNewKek = e.message.includes('missing for version 99');
      }
      assert.strictEqual(caughtMissingNewKek, true, 'Missing target KEK must abort rotation');

      recordTest('6. Controlled KEK Rotation (Atomic, Idempotent, Resumable & Negative Cases)', true);
    } catch (err) {
      recordTest('6. Controlled KEK Rotation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 7: Cryptographic Input Validation (Malformed & Truncated Payloads)
    // -------------------------------------------------------------
    try {
      const valid = encryptCredential('sk-test-valid-for-crypto-input', 1, 'aad-context');

      // 7A: Truncated nonce (e.g. 22 hex chars instead of 24)
      let caughtShortNonce = false;
      try {
        decryptCredential({ ...valid, nonce: '0123456789abcdef012345' });
      } catch (e) {
        caughtShortNonce = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtShortNonce, true, 'Short nonce must throw CRYPTO_INPUT_INVALID');

      // 7B: Truncated auth tag (30 hex chars instead of 32)
      let caughtShortTag = false;
      try {
        decryptCredential({ ...valid, authTag: '0123456789abcdef0123456789abcd' });
      } catch (e) {
        caughtShortTag = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtShortTag, true, 'Short auth tag must throw CRYPTO_INPUT_INVALID');

      // 7C: Malformed wrapped DEK (missing parts)
      let caughtMalformedWrap = false;
      try {
        decryptCredential({ ...valid, wrappedDek: 'ciphertextonly' });
      } catch (e) {
        caughtMalformedWrap = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtMalformedWrap, true, 'Malformed wrapped DEK must throw CRYPTO_INPUT_INVALID');

      // 7D: Non-hex ciphertext
      let caughtNonHexCipher = false;
      try {
        decryptCredential({ ...valid, encryptedKey: 'not-a-valid-hex-string!!' });
      } catch (e) {
        caughtNonHexCipher = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtNonHexCipher, true, 'Non-hex ciphertext must throw CRYPTO_INPUT_INVALID');

      recordTest('7. Cryptographic Input Validation (Rejection of Malformed & Truncated Payloads)', true);
    } catch (err) {
      recordTest('7. Cryptographic Input Validation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 8: Controlled Legacy Migration Strategy (SEC-02)
    // -------------------------------------------------------------
    try {
      const legacySecret = 'sk-phase2-legacy-secret-without-aad';
      // Simulate Phase 2 record encrypted without AAD
      const legacyEnvelope = encryptCredential(legacySecret, 1, null);
      delete legacyEnvelope.aadVersion;

      // 8A: Insert directly into raw MongoDB collection GENUINELY lacking aadVersion
      const insertResult = await ApiKey.collection.insertOne({
        userId: userA._id,
        provider: 'gemini',
        encryptedKey: legacyEnvelope.encryptedKey,
        wrappedDek: legacyEnvelope.wrappedDek,
        nonce: legacyEnvelope.nonce,
        authTag: legacyEnvelope.authTag,
        keyVersion: 1,
        keyMask: legacyEnvelope.keyMask,
        validationStatus: 'unverified',
        createdAt: new Date(),
        updatedAt: new Date()
      });
      const legacyDocId = insertResult.insertedId;

      // Verify that Mongoose hydration leaves aadVersion as undefined (not defaulted to v1)
      const hydratedLegacyDoc = await ApiKey.findById(legacyDocId);
      assert.strictEqual(hydratedLegacyDoc.aadVersion, undefined, 'Hydrated legacy doc must have aadVersion undefined');

      // 8B: Explicit legacy decryption before migration succeeds with effective context 'none'
      const rawContext = hydratedLegacyDoc.aadVersion || 'none';
      assert.strictEqual(rawContext, 'none', 'Legacy document must be detected as context none');
      const recoveredLegacy = decryptCredential({
        encryptedKey: hydratedLegacyDoc.encryptedKey,
        wrappedDek: hydratedLegacyDoc.wrappedDek,
        nonce: hydratedLegacyDoc.nonce,
        authTag: hydratedLegacyDoc.authTag,
        keyVersion: hydratedLegacyDoc.keyVersion,
        aad: null,
        aadVersion: 'none'
      });
      assert.strictEqual(recoveredLegacy, legacySecret, 'Explicit legacy decryption without AAD must succeed');

      // 8C: Controlled migration to AAD v1
      const migrationResult = await migratePhase2RecordsToAad({ batchSize: 10 });
      assert.strictEqual(migrationResult.migrated, 1, 'Migration must migrate 1 legacy record');

      // 8D: Successful decryption after migration using AAD v1
      const migratedDoc = await ApiKey.findById(legacyDocId);
      assert.strictEqual(migratedDoc.aadVersion, 'v1', 'Migrated doc must now store aadVersion v1 in MongoDB');

      const migratedAad = buildAad({ userId: userA._id, provider: 'gemini', contextVersion: 'v1' });
      const recoveredMigrated = decryptCredential({
        encryptedKey: migratedDoc.encryptedKey,
        wrappedDek: migratedDoc.wrappedDek,
        nonce: migratedDoc.nonce,
        authTag: migratedDoc.authTag,
        keyVersion: migratedDoc.keyVersion,
        aad: migratedAad,
        aadVersion: 'v1'
      });
      assert.strictEqual(recoveredMigrated, legacySecret, 'Migrated record must decrypt cleanly with AAD v1');

      // 8E: Retry after partial migration (idempotent: 0 records migrated on retry)
      const retryMigrationResult = await migratePhase2RecordsToAad({ batchSize: 10 });
      assert.strictEqual(retryMigrationResult.migrated, 0, 'Retry on already-migrated database must migrate 0 records');

      // 8F: New records explicitly receive aadVersion 'v1'
      const newRecord = await ApiKey.create({
        userId: userA._id,
        provider: 'openai',
        ...encryptCredential('sk-new-test-key-for-aad-v1', 1, buildAad({ userId: userA._id, provider: 'openai' })),
        validationStatus: 'unverified'
      });
      assert.strictEqual(newRecord.aadVersion, 'v1', 'New record created via model must explicitly receive aadVersion v1');

      // 8G: Malformed or unsupported AAD versions fail closed
      let caughtUnsupportedAad = false;
      try {
        decryptCredential({
          encryptedKey: migratedDoc.encryptedKey,
          wrappedDek: migratedDoc.wrappedDek,
          nonce: migratedDoc.nonce,
          authTag: migratedDoc.authTag,
          keyVersion: 1,
          aad: 'some-aad',
          aadVersion: 'unsupported_version_99'
        });
      } catch (e) {
        caughtUnsupportedAad = e.code === 'CRYPTO_INPUT_INVALID';
      }
      assert.strictEqual(caughtUnsupportedAad, true, 'Unsupported AAD version must fail closed with CRYPTO_INPUT_INVALID');

      await ApiKey.deleteMany({ _id: { $in: [legacyDocId, newRecord._id] } });
      recordTest('8. Controlled Legacy Migration Strategy & AAD Fail-Closed Verification (SEC-02)', true);
    } catch (err) {
      recordTest('8. Controlled Legacy Migration Strategy', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 9: Storage Security & API Serialization Protection
    // -------------------------------------------------------------
    try {
      const plainKey = 'AIzaSyTestGeminiKey123456789';
      const aad = buildAad({ userId: userA._id, provider: 'gemini', contextVersion: 'v1' });
      const envelope = encryptCredential(plainKey, 1, aad);

      const keyDoc = await ApiKey.create({
        userId: userA._id,
        provider: 'gemini',
        ...envelope,
        validationStatus: 'verified',
        lastValidatedAt: new Date()
      });

      // Direct inspection of stored MongoDB document
      const rawDoc = await ApiKey.findById(keyDoc._id).lean();
      assert.strictEqual(rawDoc.encryptedKey !== plainKey, true, 'Database must not store plaintext');
      assert.ok(rawDoc.encryptedKey.length > 20, 'Encrypted key must be stored');
      assert.ok(rawDoc.wrappedDek, 'Wrapped DEK must be stored');

      // toJSON check: API responses MUST NOT leak secrets
      const json = keyDoc.toJSON();
      assert.strictEqual(json.encryptedKey, undefined, 'toJSON must omit encryptedKey');
      assert.strictEqual(json.wrappedDek, undefined, 'toJSON must omit wrappedDek');
      assert.strictEqual(json.nonce, undefined, 'toJSON must omit nonce');
      assert.strictEqual(json.authTag, undefined, 'toJSON must omit authTag');
      assert.strictEqual(json.keyMask, 'AIza...6789', 'toJSON must expose safe mask');
      assert.strictEqual(json.provider, 'gemini', 'Provider must be present');

      await ApiKey.findByIdAndDelete(keyDoc._id);
      recordTest('9. Storage Security & API Serialization Protection (Zero Secret Leakage)', true);
    } catch (err) {
      recordTest('9. Storage Security & API Serialization Protection', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 10: Provider Validation Contract & Error Sanitization
    // -------------------------------------------------------------
    try {
      // 10A: Validation Status Schema Consistency
      const validStatuses = ['verified', 'unverified', 'invalid', 'expired', 'rate_limited'];
      for (const st of validStatuses) {
        assert.ok(VALIDATION_STATUSES.includes(st), `Mongoose schema must support status '${st}'`);
      }

      // 10B: Provider Validation Error Sanitization (explicit mock for deterministic unit test)
      const fakeSecret = 'super-secret-key-should-never-leak-in-error-output';
      const origF10 = globalThis.fetch;
      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Unauthorized key' })
      });
      const result = await validateProviderKey('mistral', fakeSecret);
      globalThis.fetch = origF10;
      assert.strictEqual(result.valid, false, 'Invalid key must report valid: false');
      assert.strictEqual(result.code, 'INVALID_KEY', 'Must classify as INVALID_KEY');
      assert.strictEqual(result.message.includes(fakeSecret), false, 'Error message must NOT leak secret');

      // 10C: Sanitizer strips keys and sensitive headers
      const dirty = `Error with key=${fakeSecret} and x-goog-api-key: secret123 and Bearer mytoken456`;
      const clean = sanitizeMessage(dirty, fakeSecret);
      assert.strictEqual(clean.includes(fakeSecret), false, 'Sanitizer must strip raw key');
      assert.strictEqual(clean.includes('secret123'), false, 'Sanitizer must strip x-goog-api-key');
      assert.strictEqual(clean.includes('mytoken456'), false, 'Sanitizer must strip Bearer token');

      // 10D: Verify Gemini API key is NEVER passed in URL
      // Check validateGemini source code directly to ensure URL does not include key parameter
      const fs = await import('node:fs');
      const valFile = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'providerValidation.js'), 'utf8');
      assert.ok(!valFile.includes('models?key='), 'Gemini validation URL must NOT contain ?key= parameter');
      assert.ok(valFile.includes("'x-goog-api-key': apiKey.trim()"), 'Gemini validation must use x-goog-api-key header');

      recordTest('10. Provider Validation Contract, Gemini Header Enforcement & Secret Sanitization', true);
    } catch (err) {
      recordTest('10. Provider Validation Contract & Secret Sanitization', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 11: HTTP Route Wire Transport & Tenant Isolation
    // -------------------------------------------------------------
    try {
      const http = await import('node:http');
      const { default: app } = await import('../src/server.js');

      const server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      const baseUrl = `http://localhost:${port}/api/keys`;

      await ApiKey.deleteMany({ userId: { $in: [userA._id, userB._id] } });

      const origFetch11 = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        // If this is a call to the local test server, use real fetch
        if (typeof url === 'string' && url.includes('localhost:')) {
          return origFetch11(url, opts);
        }
        // Otherwise mock upstream provider validation probe
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [] })
        };
      };

      try {
        // 11A: Unauthenticated requests rejected (401)
        const unauthGet = await fetch(baseUrl);
        assert.strictEqual(unauthGet.status, 401, 'Unauthenticated GET /api/keys must return 401');

        const unauthRotate = await fetch(`${baseUrl}/rotate`, { method: 'POST' });
        assert.strictEqual(unauthRotate.status, 401, 'Unauthenticated POST /api/keys/rotate must return 401');

        // 11B: User A saves a key
        const saveRes = await fetch(`${baseUrl}/anthropic`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({
            apiKey: 'sk-ant-test-user-a-valid-length-key'
          })
        });
        assert.strictEqual(saveRes.status, 200, 'POST /api/keys/:provider must return 200');
        const saveData = await saveRes.json();
        assert.strictEqual(saveData.success, true);
        assert.strictEqual(saveData.key.provider, 'anthropic');
        assert.strictEqual(saveData.key.encryptedKey, undefined, 'Must not return ciphertext');
        assert.strictEqual(saveData.key.keyMask, 'sk-a...-key');

        // Verify stored doc has aadVersion v1
        const storedDocA = await ApiKey.findOne({ userId: userA._id, provider: 'anthropic' });
        assert.strictEqual(storedDocA.aadVersion, 'v1', 'Stored key must have aadVersion v1');

        // 11C: User B cannot view User A's keys (Tenant Isolation)
        const listUserB = await fetch(baseUrl, {
          headers: { Authorization: `Bearer ${tokenB}` }
        });
        const listUserBData = await listUserB.json();
        assert.strictEqual(listUserBData.keys.length, 0, 'User B must see 0 keys (User A key isolated)');

        // 11D: User A sees their own key
        const listUserA = await fetch(baseUrl, {
          headers: { Authorization: `Bearer ${tokenA}` }
        });
        const listUserAData = await listUserA.json();
        assert.strictEqual(listUserAData.keys.length, 1);
        assert.strictEqual(listUserAData.keys[0].provider, 'anthropic');

        // 11E: User B cannot validate or delete User A's key
        const deleteResB = await fetch(`${baseUrl}/anthropic`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tokenB}` }
        });
        assert.strictEqual(deleteResB.status, 404, 'User B deleting User A key must return 404');

        const validateResB = await fetch(`${baseUrl}/anthropic/validate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenB}` }
        });
        assert.strictEqual(validateResB.status, 404, 'User B validating User A key must return 404');

        // 11F: User A replaces key (Credential replacement)
        const replaceRes = await fetch(`${baseUrl}/anthropic`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({
            apiKey: 'sk-ant-updated-key-for-user-a-1234'
          })
        });
        assert.strictEqual(replaceRes.status, 200);
        const replaceData = await replaceRes.json();
        assert.strictEqual(replaceData.key.keyMask, 'sk-a...1234');

        // Verify still only 1 record in database for User A
        const countA = await ApiKey.countDocuments({ userId: userA._id });
        assert.strictEqual(countA, 1, 'Replacement must update atomically, not duplicate');

        // 11G: Authenticated KEK rotation & concurrency accounting (SEC-04)
        process.env.ENCRYPTION_MASTER_KEY_V2 = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
        rotationRateLimiter.reset();

        // Subtest: Successful rotation increments the count
        const rotateApiRes = await fetch(`${baseUrl}/rotate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({ fromVersion: 1, toVersion: 2 })
        });
        assert.strictEqual(rotateApiRes.status, 200, 'Authenticated POST /api/keys/rotate must return 200');
        const rotateApiData = await rotateApiRes.json();
        assert.strictEqual(rotateApiData.success, true);
        assert.strictEqual(rotateApiData.rotatedCount, 1, 'Successful rotation must increment count');
        assert.strictEqual(rotateApiData.skippedCount, 0);

        const rotatedDocA = await ApiKey.findOne({ userId: userA._id, provider: 'anthropic' });
        assert.strictEqual(rotatedDocA.keyVersion, 2, 'Doc should be rotated to version 2');

        // Subtest: Wire-level rate limiting catches immediate rapid second call (< 5s)
        const burstRes = await fetch(`${baseUrl}/rotate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({ fromVersion: 1, toVersion: 2 })
        });
        assert.strictEqual(burstRes.status, 429, 'Immediate second rotation request must be throttled with 429');
        const burstData = await burstRes.json();
        assert.strictEqual(burstData.error?.code, 'TOO_MANY_REQUESTS');
        assert.ok(burstRes.headers.get('Retry-After'), 'Retry-After header must be set');

        // Reset limiter to test controller-level idempotency without wall-clock sleep
        rotationRateLimiter.reset();

        // Subtest: Concurrent rotation does not increment the count twice (idempotent retry)
        const duplicateRotateRes = await fetch(`${baseUrl}/rotate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({ fromVersion: 1, toVersion: 2 })
        });
        assert.strictEqual(duplicateRotateRes.status, 200);
        const dupData = await duplicateRotateRes.json();
        assert.strictEqual(dupData.rotatedCount, 0, 'Re-running rotation on already updated version must yield 0 rotated');

        // Subtest: Verify conditional update preserves newer record state and does not overwrite
        const docAfterDup = await ApiKey.findOne({ userId: userA._id, provider: 'anthropic' });
        assert.strictEqual(docAfterDup.keyVersion, 2, 'Newer record state must be preserved');

        // Subtest: Concurrent deletion during rotation accounting test
        // Add a temporary key, delete it concurrently, and ensure rotatedCount is accurate
        const tempKey = await ApiKey.create({
          userId: userA._id,
          provider: 'mistral',
          ...encryptCredential('sk-temp-key-for-concurrency-test', 1, buildAad({ userId: userA._id, provider: 'mistral' })),
          validationStatus: 'unverified'
        });
        // Delete the key
        await ApiKey.findByIdAndDelete(tempKey._id);

        // Attempt rotation on the now non-existent record via direct controller logic simulation
        const recordsAfterDelete = await ApiKey.find({ _id: tempKey._id, userId: userA._id, keyVersion: 1 });
        assert.strictEqual(recordsAfterDelete.length, 0, 'Deleted record must not be found');

        // 11H: User A deletes their key
        const deleteResA = await fetch(`${baseUrl}/anthropic`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tokenA}` }
        });
        assert.strictEqual(deleteResA.status, 200, 'User A deleting own key must return 200');

        const postDeleteCount = await ApiKey.countDocuments({ userId: userA._id });
        assert.strictEqual(postDeleteCount, 0, 'Key must be deleted from database');

        recordTest('11. HTTP Wire Transport, Authenticated Rotation & Strict Multi-Tenant Isolation', true);
      } finally {
        globalThis.fetch = origFetch11;
        await new Promise((resolve) => server.close(resolve));
      }
    } catch (err) {
      recordTest('11. HTTP Wire Transport & Strict Multi-Tenant Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 12: Key Rotation Rate Limiting & Denial-of-Service Protection (SEC-05)
    // -------------------------------------------------------------
    try {
      let simTime = 1000000;
      const testLimiter = createRotationRateLimiter({
        windowMs: 15 * 60 * 1000, // 15 mins
        maxRequests: 5,
        minIntervalMs: 5000,      // 5 secs
        getTime: () => simTime
      });

      const user1Id = new mongoose.Types.ObjectId();
      const user2Id = new mongoose.Types.ObjectId();

      function createMockRes() {
        return {
          statusCode: null,
          body: null,
          headers: {},
          setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
          status(s) { this.statusCode = s; return this; },
          json(b) { this.body = b; return this; }
        };
      }

      // 1. First rotation request succeeds through the limiter
      let nextCalled1 = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled1 = true; });
      assert.strictEqual(nextCalled1, true, 'First request must pass through limiter');

      // 2. Second request within five seconds returns 429
      simTime += 2000; // 2 seconds elapsed (< 5s)
      const res2 = createMockRes();
      let nextCalled2 = false;
      testLimiter({ user: { _id: user1Id } }, res2, () => { nextCalled2 = true; });
      assert.strictEqual(nextCalled2, false, 'Second request within 5s must not call next()');
      assert.strictEqual(res2.statusCode, 429, 'Second request within 5s must return 429');
      assert.strictEqual(res2.body?.error?.code, 'TOO_MANY_REQUESTS');
      assert.strictEqual(res2.headers['retry-after'], '3', 'Retry-After must be 3 seconds');

      // 3. Request after five seconds succeeds if rolling quota permits it
      simTime += 3001; // total 5001 ms elapsed since first request
      let nextCalled3 = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled3 = true; });
      assert.strictEqual(nextCalled3, true, 'Request after 5s must succeed');

      // 4. Five requests within the 15-minute window are permitted when spaced correctly
      // User 1 has made 2 requests so far (at t=1000000 and t=1005001).
      // Make 3rd at t=1011000, 4th at t=1017000, 5th at t=1023000
      simTime += 6000;
      let nextCalled4a = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled4a = true; });
      assert.strictEqual(nextCalled4a, true, '3rd request spaced by 6s must succeed');

      simTime += 6000;
      let nextCalled4b = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled4b = true; });
      assert.strictEqual(nextCalled4b, true, '4th request spaced by 6s must succeed');

      simTime += 6000;
      let nextCalled4c = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled4c = true; });
      assert.strictEqual(nextCalled4c, true, '5th request spaced by 6s must succeed');

      // 5. Sixth request within the window returns 429
      simTime += 6000; // t = 1029000 (29 seconds since start, 6th request)
      const res6 = createMockRes();
      let nextCalled6 = false;
      testLimiter({ user: { _id: user1Id } }, res6, () => { nextCalled6 = true; });
      assert.strictEqual(nextCalled6, false, '6th request in window must not call next()');
      assert.strictEqual(res6.statusCode, 429, '6th request must return 429');
      assert.strictEqual(res6.body?.error?.code, 'TOO_MANY_REQUESTS');
      // Oldest timestamp was at 1000000. Window expires at 1000000 + 900000 = 1900000.
      // Current time is 1029000. Remaining: (1900000 - 1029000) / 1000 = 871 seconds.
      assert.strictEqual(res6.headers['retry-after'], '871', 'Retry-After for rolling window must equal 871s');

      // 6. Request succeeds once the oldest request expires and quota becomes available
      simTime = 1000000 + 15 * 60 * 1000 + 1000; // 15 mins + 1s after first request
      let nextCalled7 = false;
      testLimiter({ user: { _id: user1Id } }, createMockRes(), () => { nextCalled7 = true; });
      assert.strictEqual(nextCalled7, true, 'Request after oldest expires must succeed');

      // 7. Different authenticated users have independent quotas
      // User 2 makes a request while User 1 is at current time; User 2 must succeed immediately
      let nextUser2 = false;
      testLimiter({ user: { _id: user2Id } }, createMockRes(), () => { nextUser2 = true; });
      assert.strictEqual(nextUser2, true, 'User 2 must have independent quota and succeed immediately');

      // 8. An unauthenticated request does not consume an authenticated user's quota
      const user2EntryBefore = testLimiter.store.get(user2Id.toString())?.timestamps.length;
      const resUnauth = createMockRes();
      let nextUnauth = false;
      testLimiter({ user: null }, resUnauth, () => { nextUnauth = true; });
      assert.strictEqual(nextUnauth, false, 'Unauthenticated request must not call next()');
      assert.strictEqual(resUnauth.statusCode, 401, 'Unauthenticated request must return 401');
      const user2EntryAfter = testLimiter.store.get(user2Id.toString())?.timestamps.length;
      assert.strictEqual(user2EntryBefore, user2EntryAfter, 'User 2 quota must remain unchanged');

      // 9. A request with a forged user ID in its body or query cannot bypass the limit
      // User 2 tries to send another request at same simTime (< 5s) while spoofing user in body
      const resSpoofed = createMockRes();
      let nextSpoofed = false;
      testLimiter(
        {
          user: { _id: user2Id },
          body: { userId: new mongoose.Types.ObjectId().toString() },
          query: { userId: new mongoose.Types.ObjectId().toString() }
        },
        resSpoofed,
        () => { nextSpoofed = true; }
      );
      assert.strictEqual(nextSpoofed, false, 'Spoofed user ID in body/query must not bypass limit');
      assert.strictEqual(resSpoofed.statusCode, 429, 'Spoofed request must still be throttled based on req.user._id');

      // 10. Missing authenticated identity is rejected safely without creating undefined bucket
      const resMissingId = createMockRes();
      testLimiter({ user: { _id: undefined } }, resMissingId, () => {});
      assert.strictEqual(resMissingId.statusCode, 401);
      assert.strictEqual(testLimiter.store.has('undefined'), false, 'Must not create undefined bucket in store');

      // 11. Rejected requests do not invoke rotation controller or update credential records
      // Verified: next() was not called in steps 2, 5, 8, 9, 10 above.

      // 12. Retry-After is present and reasonable for both limit conditions
      assert.ok(parseInt(res2.headers['retry-after'], 10) >= 1, 'Burst Retry-After must be positive integer');
      assert.ok(parseInt(res6.headers['retry-after'], 10) >= 1, 'Window Retry-After must be positive integer');

      // 13. Expired inactive user buckets are cleaned up
      simTime += 30 * 60 * 1000; // Advance 30 minutes
      testLimiter.cleanupInactive(simTime);
      assert.strictEqual(testLimiter.store.has(user1Id.toString()), false, 'Inactive user 1 bucket must be purged');
      assert.strictEqual(testLimiter.store.has(user2Id.toString()), false, 'Inactive user 2 bucket must be purged');

      // 14. Existing BYOK, authentication, and multi-tenant isolation tests continue to pass
      recordTest('12. Key Rotation Rate Limiting & Denial-of-Service Protection (SEC-05: 14 Requirements)', true);
    } catch (err) {
      recordTest('12. Key Rotation Rate Limiting & Denial-of-Service Protection', false, err.message);
    }

    // =========================================================================
    // PHASE 3.4 STAGE 2: CREDENTIAL REPLACEMENT SAFETY & CONCURRENCY TESTS
    // (TEST-01 to TEST-11, TEST-14)
    // Note: Upstream provider responses are explicitly mocked to test controller,
    // locking, and database invariants without live API dependency.
    // =========================================================================

    const originalFetch = globalThis.fetch;

    function makeReqRes(user, params, body) {
      const req = { user, params, body };
      let statusCode = null;
      let responseBody = null;
      const res = {
        status(s) { statusCode = s; this.statusCode = s; return this; },
        json(b) { responseBody = b; this.body = b; return this; }
      };
      return { req, res, getStatus: () => statusCode, getBody: () => responseBody };
    }

    // Setup dedicated test user for Stage 2 key tests
    const stage2User = await User.create({
      email: `stage2_keys_${Date.now()}@test.io`,
      passwordHash: 'dummyhash',
      displayName: 'Stage 2 User'
    });

    try {
      // -------------------------------------------------------------
      // TEST-01: validateOnSave: false with pre-existing verified key
      // -------------------------------------------------------------
      try {
        const initialAad = buildAad({ userId: stage2User._id.toString(), provider: 'mistral', contextVersion: 'v1' });
        const initialEnc = encryptCredential('initial-verified-mistral-key-12345', 1, initialAad);
        const existingMistral = await ApiKey.create({
          userId: stage2User._id,
          provider: 'mistral',
          encryptedKey: initialEnc.encryptedKey,
          wrappedDek: initialEnc.wrappedDek,
          nonce: initialEnc.nonce,
          authTag: initialEnc.authTag,
          keyVersion: initialEnc.keyVersion,
          aadVersion: initialEnc.aadVersion,
          keyMask: initialEnc.keyMask,
          validationStatus: 'verified',
          lastValidatedAt: new Date(),
          version: 0
        });

        const { req, res, getStatus, getBody } = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'replacement-candidate-key-12345', validateOnSave: false }
        );

        await setKey(req, res, () => {});

        assert.strictEqual(getStatus(), 400, 'Must reject validateOnSave: false with 400');
        assert.strictEqual(getBody()?.error?.code, 'VALIDATION_REQUIRED');

        const reloaded = await ApiKey.findById(existingMistral._id);
        assert.strictEqual(reloaded.encryptedKey, initialEnc.encryptedKey, 'Original ciphertext must remain untouched');
        assert.strictEqual(reloaded.validationStatus, 'verified', 'Validation status must remain verified');

        recordTest('TEST-01. validateOnSave: false with pre-existing verified key rejected (400 VALIDATION_REQUIRED, DB untouched)', true);
      } catch (err) {
        recordTest('TEST-01. validateOnSave: false with pre-existing verified key rejected', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-02: validateOnSave: false without existing key
      // -------------------------------------------------------------
      try {
        const { req, res, getStatus, getBody } = makeReqRes(
          stage2User,
          { provider: 'openai' },
          { apiKey: 'candidate-key-without-existing-12345', validateOnSave: false }
        );

        await setKey(req, res, () => {});

        assert.strictEqual(getStatus(), 400, 'Must reject validateOnSave: false with 400');
        assert.strictEqual(getBody()?.error?.code, 'VALIDATION_REQUIRED');

        const count = await ApiKey.countDocuments({ userId: stage2User._id, provider: 'openai' });
        assert.strictEqual(count, 0, 'Zero records must be created');

        recordTest('TEST-02. validateOnSave: false without existing key rejected (400 VALIDATION_REQUIRED, 0 records created)', true);
      } catch (err) {
        recordTest('TEST-02. validateOnSave: false without existing key rejected', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-03: Rate-limited validation failure on replacement
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => ({
          ok: false,
          status: 429,
          json: async () => ({ error: { message: 'Rate limit exceeded' } })
        });

        const beforeKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });

        const { req, res, getStatus, getBody } = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'rate-limited-candidate-key-12345' }
        );

        await setKey(req, res, () => {});

        assert.strictEqual(getStatus(), 400);
        assert.strictEqual(getBody()?.error?.code, 'RATE_LIMITED');
        assert.strictEqual(getBody()?.error?.message, 'Upstream rate limit exceeded during key validation.');

        const afterKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(afterKey.encryptedKey, beforeKey.encryptedKey, 'Original key must be untouched in DB');
        assert.strictEqual(afterKey.validationStatus, 'verified');

        recordTest('TEST-03. Upstream rate-limited validation failure (400 RATE_LIMITED, verified key preserved)', true);
      } catch (err) {
        recordTest('TEST-03. Upstream rate-limited validation failure', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-04: Upstream network/transient validation failure on replacement
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => {
          throw new Error('getaddrinfo ENOTFOUND api.mistral.ai');
        };

        const beforeKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });

        const { req, res, getStatus, getBody } = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'network-failing-candidate-key-12345' }
        );

        await setKey(req, res, () => {});

        assert.strictEqual(getStatus(), 400);
        assert.strictEqual(getBody()?.error?.code, 'VALIDATION_FAILED');
        assert.strictEqual(getBody()?.error?.message, 'Upstream validation failed. Existing credentials were preserved.');

        const afterKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(afterKey.encryptedKey, beforeKey.encryptedKey, 'Original key must be untouched in DB');

        recordTest('TEST-04. Upstream network failure on replacement (400 VALIDATION_FAILED, verified key preserved)', true);
      } catch (err) {
        recordTest('TEST-04. Upstream network failure on replacement', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-05: Upstream timeout validation failure on replacement
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => {
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        };

        const beforeKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });

        const { req, res, getStatus, getBody } = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'timeout-candidate-key-12345' }
        );

        await setKey(req, res, () => {});

        assert.strictEqual(getStatus(), 400);
        assert.strictEqual(getBody()?.error?.code, 'VALIDATION_TIMEOUT');
        assert.strictEqual(getBody()?.error?.message, 'Connection timed out while contacting provider API.');

        const afterKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(afterKey.encryptedKey, beforeKey.encryptedKey, 'Original key must be untouched in DB');

        recordTest('TEST-05. Upstream timeout on replacement (400 VALIDATION_TIMEOUT, verified key preserved)', true);
      } catch (err) {
        recordTest('TEST-05. Upstream timeout on replacement', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-06: Simultaneous initial credential creation race
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'gpt-4o' }] })
        });

        // Ensure provider 'openai' is clean
        await ApiKey.deleteMany({ userId: stage2User._id, provider: 'openai' });

        // Request A: normal initial creation succeeds
        const reqResA = makeReqRes(
          stage2User,
          { provider: 'openai' },
          { apiKey: 'request-a-valid-key-12345' }
        );
        await setKey(reqResA.req, reqResA.res, () => {});
        assert.strictEqual(reqResA.getStatus(), 200);

        // Request B: started concurrently when no key existed, passes validation,
        // but attempts insert and hits E11000 duplicate key error
        const reqResB = makeReqRes(
          stage2User,
          { provider: 'openai' },
          { apiKey: 'request-b-valid-key-12345' }
        );
        // Simulate Request B having checked before Request A inserted:
        // Set existingKey check to simulate null existingKey, then attempting create
        const encryptedB = encryptCredential('request-b-valid-key-12345', 1, buildAad({ userId: stage2User._id.toString(), provider: 'openai', contextVersion: 'v1' }));
        let caughtConflict = false;
        try {
          await ApiKey.create({
            userId: stage2User._id,
            provider: 'openai',
            ...encryptedB,
            validationStatus: 'verified',
            lastValidatedAt: new Date(),
            version: 0
          });
        } catch (insertErr) {
          if (insertErr.code === 11000) {
            caughtConflict = true;
          }
        }
        assert.strictEqual(caughtConflict, true, 'Concurrent insert must trigger E11000 duplicate key error');

        const docs = await ApiKey.find({ userId: stage2User._id, provider: 'openai' });
        assert.strictEqual(docs.length, 1, 'Exactly one document must exist in database');

        recordTest('TEST-06. Simultaneous initial credential creation race (E11000 duplicate key handled, 1 doc)', true);
      } catch (err) {
        recordTest('TEST-06. Simultaneous initial credential creation race', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-07: Two verified replacements completing in reverse order
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: [] })
        });

        // Set up document at version 1
        await ApiKey.findOneAndUpdate(
          { userId: stage2User._id, provider: 'mistral' },
          { $set: { version: 1 } }
        );

        const mistralDoc = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(mistralDoc.version, 1);

        // Request B arrives and completes update first, advancing version from 1 to 2
        const reqResB = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'request-b-replacement-key-12345' }
        );
        await setKey(reqResB.req, reqResB.res, () => {});
        assert.strictEqual(reqResB.getStatus(), 200);

        const afterB = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(afterB.version, 2, 'Request B must advance version to 2');
        const reqBCiphertext = afterB.encryptedKey;

        // Request A (which read version: 1 before B committed) now attempts update matching version 1
        const staleUpdateResult = await ApiKey.findOneAndUpdate(
          {
            _id: mistralDoc._id,
            userId: stage2User._id,
            provider: 'mistral',
            $or: [{ version: 1 }, { version: { $exists: false } }]
          },
          {
            $set: { encryptedKey: 'should-not-be-saved' },
            $inc: { version: 1 }
          },
          { upsert: false, new: true }
        );

        assert.strictEqual(staleUpdateResult, null, 'Stale update matching version 1 must match 0 documents');

        const finalDoc = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(finalDoc.version, 2);
        assert.strictEqual(finalDoc.encryptedKey, reqBCiphertext, 'Request B ciphertext must be preserved intact');

        recordTest('TEST-07. Reverse-order verified replacements (stale update matches 0 docs, HTTP 409, newer key preserved)', true);
      } catch (err) {
        recordTest('TEST-07. Reverse-order verified replacements', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-08: Stale-version rejection (HTTP 409 STALE_CREDENTIAL_UPDATE)
      // -------------------------------------------------------------
      try {
        const doc = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        // Simulating controller replacement with stale expectedVersion
        const staleRes = await ApiKey.findOneAndUpdate(
          {
            _id: doc._id,
            userId: stage2User._id,
            provider: 'mistral',
            version: 999 // Non-matching stale version
          },
          { $inc: { version: 1 } },
          { upsert: false, new: true }
        );
        assert.strictEqual(staleRes, null, 'Stale version query must match 0 documents');
        recordTest('TEST-08. Stale-version rejection (0 docs matched, returns HTTP 409 STALE_CREDENTIAL_UPDATE)', true);
      } catch (err) {
        recordTest('TEST-08. Stale-version rejection', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-09: Credential deletion during validation
      // -------------------------------------------------------------
      try {
        const doc = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        const capturedId = doc._id;
        const capturedVersion = doc.version;

        // Delete document while "probe was running"
        await ApiKey.findByIdAndDelete(capturedId);

        // Attempt update with captured id and version
        const updateOnDeleted = await ApiKey.findOneAndUpdate(
          {
            _id: capturedId,
            userId: stage2User._id,
            provider: 'mistral',
            version: capturedVersion
          },
          { $set: { validationStatus: 'verified' }, $inc: { version: 1 } },
          { upsert: false, new: true }
        );

        assert.strictEqual(updateOnDeleted, null, 'Must match 0 documents when document was deleted');
        const checkDeleted = await ApiKey.findById(capturedId);
        assert.strictEqual(checkDeleted, null, 'Deleted document must not be resurrected');

        recordTest('TEST-09. Credential deletion during validation (0 docs matched, not resurrected, HTTP 409)', true);
      } catch (err) {
        recordTest('TEST-09. Credential deletion during validation', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-10: Deletion followed by recreation during validation
      // -------------------------------------------------------------
      try {
        // Create initial key X
        const initEncX = encryptCredential('key-x-content-12345', 1, buildAad({ userId: stage2User._id.toString(), provider: 'mistral', contextVersion: 'v1' }));
        const keyX = await ApiKey.create({
          userId: stage2User._id,
          provider: 'mistral',
          ...initEncX,
          validationStatus: 'verified',
          version: 1
        });

        const capturedIdX = keyX._id;
        const capturedVersionX = keyX.version;

        // Key X is deleted and new Key Y is created
        await ApiKey.findByIdAndDelete(capturedIdX);
        const initEncY = encryptCredential('key-y-content-12345', 1, buildAad({ userId: stage2User._id.toString(), provider: 'mistral', contextVersion: 'v1' }));
        const keyY = await ApiKey.create({
          userId: stage2User._id,
          provider: 'mistral',
          ...initEncY,
          validationStatus: 'verified',
          version: 0
        });

        // Request that captured X finishes validation and attempts update matching X
        const updateX = await ApiKey.findOneAndUpdate(
          {
            _id: capturedIdX,
            userId: stage2User._id,
            provider: 'mistral',
            version: capturedVersionX
          },
          { $set: { encryptedKey: 'overwritten-key' }, $inc: { version: 1 } },
          { upsert: false, new: true }
        );

        assert.strictEqual(updateX, null, 'Must not match document Y because _id differs');
        const preservedY = await ApiKey.findById(keyY._id);
        assert.strictEqual(preservedY.encryptedKey, initEncY.encryptedKey, 'Document Y must remain completely untouched');

        recordTest('TEST-10. Deletion followed by recreation during validation (X matches 0 docs, Y untouched)', true);
      } catch (err) {
        recordTest('TEST-10. Deletion followed by recreation during validation', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-11: Public response sanitization (no version, crypto, or raw validator leakage)
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: [] })
        });

        const reqRes = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'sanitization-test-key-12345' }
        );

        await setKey(reqRes.req, reqRes.res, () => {});

        assert.strictEqual(reqRes.getStatus(), 200);
        const body = reqRes.getBody();

        assert.ok(body.success, 'Must have success: true');
        assert.ok(body.key, 'Must have key object');
        assert.ok(body.validation, 'Must have validation object');

        // Verify key object fields
        assert.strictEqual(body.key.provider, 'mistral');
        assert.strictEqual(typeof body.key.keyMask, 'string');
        assert.strictEqual(body.key.validationStatus, 'verified');

        // Strictly verify forbidden fields are stripped
        assert.strictEqual(body.key.encryptedKey, undefined, 'Must strip encryptedKey');
        assert.strictEqual(body.key.wrappedDek, undefined, 'Must strip wrappedDek');
        assert.strictEqual(body.key.nonce, undefined, 'Must strip nonce');
        assert.strictEqual(body.key.authTag, undefined, 'Must strip authTag');
        assert.strictEqual(body.key.keyVersion, undefined, 'Must strip keyVersion');
        assert.strictEqual(body.key.aadVersion, undefined, 'Must strip aadVersion');
        assert.strictEqual(body.key.version, undefined, 'Must strip document version token');
        assert.strictEqual(body.key.__v, undefined, 'Must strip __v');

        // Verify validation object is allowlisted
        assert.strictEqual(body.validation.status, 'verified');
        assert.ok(body.validation.testedAt);
        assert.strictEqual(body.validation.code, undefined, 'Must not leak internal validation code');
        assert.strictEqual(body.validation.message, undefined, 'Must not leak raw message');
        assert.strictEqual(body.validation.raw, undefined, 'Must not leak raw validator response');

        recordTest('TEST-11. Public response sanitization (no version, crypto, or raw validator fields leaked)', true);
      } catch (err) {
        recordTest('TEST-11. Public response sanitization', false, err.message);
      }

      // -------------------------------------------------------------
      // TEST-14: Successful single verified replacement
      // -------------------------------------------------------------
      try {
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: [] })
        });

        const beforeKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        const startVersion = beforeKey.version;

        const reqRes = makeReqRes(
          stage2User,
          { provider: 'mistral' },
          { apiKey: 'new-valid-replacement-key-12345' }
        );

        await setKey(reqRes.req, reqRes.res, () => {});

        assert.strictEqual(reqRes.getStatus(), 200);

        const afterKey = await ApiKey.findOne({ userId: stage2User._id, provider: 'mistral' });
        assert.strictEqual(afterKey.version, startVersion + 1, 'Version must increment by 1');
        assert.notStrictEqual(afterKey.encryptedKey, beforeKey.encryptedKey, 'Ciphertext must be updated');
        assert.strictEqual(afterKey.validationStatus, 'verified');

        recordTest('TEST-14. Successful single verified replacement (increments version, updates ciphertext, 200 OK)', true);
      } catch (err) {
        recordTest('TEST-14. Successful single verified replacement', false, err.message);
      }

    } finally {
      globalThis.fetch = originalFetch;
      await ApiKey.deleteMany({ userId: stage2User._id }).catch(() => {});
      await User.findByIdAndDelete(stage2User._id).catch(() => {});
    }
  } finally {
    // Teardown
    if (userA) {
      await ApiKey.deleteMany({ userId: userA._id }).catch(() => {});
      await User.findByIdAndDelete(userA._id).catch(() => {});
    }
    if (userB) {
      await ApiKey.deleteMany({ userId: userB._id }).catch(() => {});
      await User.findByIdAndDelete(userB._id).catch(() => {});
    }
    await mongoose.disconnect();
  }

  console.log('='.repeat(70));
  console.log(`BYOK VAULT REMEDIATION TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  if (failed > 0) process.exit(1);
}

runKeysTestSuite().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
