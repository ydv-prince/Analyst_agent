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
import { generateToken, verifyToken } from '../src/utils/token.js';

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

async function runAuthTests() {
  console.log('='.repeat(70));
  console.log('PHASE 1: AUTHENTICATION & MULTI-USER IDENTITY TEST SUITE');
  console.log('='.repeat(70));

  const mongoURI = process.env.MONGODB_URI;
  if (!mongoURI) {
    console.error('MONGODB_URI missing in server/.env');
    process.exit(1);
  }

  await mongoose.connect(mongoURI);

  const testEmail = `auth_test_${Date.now()}@example.com`;
  const testPassword = 'StrongPassword123!';
  let createdUserId = null;
  let authToken = null;

  try {
    // 1. Password Hashing & toJSON Security
    try {
      const hash = await User.hashPassword(testPassword);
      assert.ok(hash.startsWith('$2'), 'Hash must be standard bcrypt format');
      assert.notStrictEqual(hash, testPassword, 'Password must not be stored in plaintext');

      const userDoc = new User({
        email: testEmail,
        passwordHash: hash,
        displayName: 'Test Auditor'
      });
      const jsonOutput = userDoc.toJSON();
      assert.strictEqual(jsonOutput.passwordHash, undefined, 'toJSON must delete passwordHash');
      assert.strictEqual(jsonOutput.email, testEmail, 'Email must be preserved in toJSON');

      recordTest('1. Password Hashing & Serialization Security', true);
    } catch (err) {
      recordTest('1. Password Hashing & Serialization Security', false, err.message);
    }

    // 2. User Registration via Model & Password Verification
    try {
      const user = await User.create({
        email: testEmail,
        passwordHash: await User.hashPassword(testPassword),
        displayName: 'Test Auditor'
      });
      createdUserId = user._id;

      const isMatch = await user.comparePassword(testPassword);
      const isMismatch = await user.comparePassword('WrongPassword999');

      assert.strictEqual(isMatch, true, 'Correct password must verify');
      assert.strictEqual(isMismatch, false, 'Incorrect password must be rejected');

      recordTest('2. User Creation & Password Comparison', true);
    } catch (err) {
      recordTest('2. User Creation & Password Comparison', false, err.message);
    }

    // 3. Duplicate Email Prevention
    try {
      let duplicateCaught = false;
      try {
        await User.create({
          email: testEmail,
          passwordHash: 'dummy'
        });
      } catch (dupErr) {
        duplicateCaught = dupErr.code === 11000;
      }
      assert.strictEqual(duplicateCaught, true, 'Duplicate email must trigger unique index error');
      recordTest('3. Duplicate Email Uniqueness Enforcement', true);
    } catch (err) {
      recordTest('3. Duplicate Email Uniqueness Enforcement', false, err.message);
    }

    // 4. Token Generation & Verification
    try {
      const user = await User.findById(createdUserId);
      authToken = generateToken(user);
      assert.ok(typeof authToken === 'string' && authToken.length > 20, 'JWT must be non-empty string');

      const decoded = verifyToken(authToken);
      assert.strictEqual(decoded.id, createdUserId.toString(), 'Decoded ID must match user ID');
      assert.strictEqual(decoded.email, testEmail, 'Decoded email must match user email');

      recordTest('4. JWT Token Generation & Cryptographic Verification', true);
    } catch (err) {
      recordTest('4. JWT Token Generation & Cryptographic Verification', false, err.message);
    }

    // 5. RequireAuth Middleware Simulation (Cookie & Bearer)
    try {
      const { requireAuth } = await import('../src/middleware/authMiddleware.js');

      // Subtest A: Missing token -> 401
      let statusA = null;
      let jsonA = null;
      const resA = {
        status: (s) => { statusA = s; return { json: (j) => { jsonA = j; } }; }
      };
      await requireAuth({ cookies: {}, headers: {} }, resA, () => {});
      assert.strictEqual(statusA, 401, 'Must reject missing token with 401');
      assert.strictEqual(jsonA?.error?.code, 'UNAUTHORIZED');

      // Subtest B: Bearer token -> success & req.user attached
      let nextCalledB = false;
      const reqB = {
        cookies: {},
        headers: { authorization: `Bearer ${authToken}` }
      };
      await requireAuth(reqB, {}, () => { nextCalledB = true; });
      assert.strictEqual(nextCalledB, true, 'Valid Bearer token must call next()');
      assert.strictEqual(reqB.user?._id?.toString(), createdUserId.toString(), 'req.user must be attached');

      // Subtest C: Cookie token -> success & req.user attached
      let nextCalledC = false;
      const reqC = {
        cookies: { token: authToken },
        headers: {}
      };
      await requireAuth(reqC, {}, () => { nextCalledC = true; });
      assert.strictEqual(nextCalledC, true, 'Valid Cookie token must call next()');
      assert.strictEqual(reqC.user?._id?.toString(), createdUserId.toString(), 'req.user must be attached via cookie');

      recordTest('5. RequireAuth Middleware (Bearer & Cookie Transport)', true);
    } catch (err) {
      recordTest('5. RequireAuth Middleware (Bearer & Cookie Transport)', false, err.message);
    }

    // 6. Invalid Token Rejection
    try {
      const { requireAuth } = await import('../src/middleware/authMiddleware.js');
      let statusD = null;
      let jsonD = null;
      const resD = {
        status: (s) => { statusD = s; return { json: (j) => { jsonD = j; } }; }
      };
      await requireAuth({ cookies: { token: 'invalid.tampered.token' }, headers: {} }, resD, () => {});
      assert.strictEqual(statusD, 401, 'Must reject invalid token with 401');
      assert.strictEqual(jsonD?.error?.code, 'TOKEN_INVALID');

      recordTest('6. Tampered / Malformed Token Rejection', true);
    } catch (err) {
      recordTest('6. Tampered / Malformed Token Rejection', false, err.message);
    }

    // 7. Full HTTP Route Wire Transport (Register -> Me -> Logout -> Login)
    try {
      const http = await import('node:http');
      const { default: app } = await import('../src/server.js');
      
      const server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      const baseUrl = `http://localhost:${port}/api/auth`;

      try {
        const wireEmail = `wire_${Date.now()}@test.io`;
        const wirePass = 'WirePasswordSecure1!';

        // Step A: Register via HTTP
        const regRes = await fetch(`${baseUrl}/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: wireEmail, password: wirePass, displayName: 'Wire User' })
        });
        assert.strictEqual(regRes.status, 201, 'HTTP Register must return 201');
        const setCookieHeader = regRes.headers.get('set-cookie');
        assert.ok(setCookieHeader && setCookieHeader.includes('token='), 'Must set HttpOnly token cookie');
        assert.ok(setCookieHeader.includes('HttpOnly'), 'Cookie must be marked HttpOnly');

        const regData = await regRes.json();
        assert.strictEqual(regData.user.email, wireEmail);
        assert.strictEqual(regData.user.passwordHash, undefined, 'passwordHash must not leak');
        const wireToken = regData.token;

        // Step B: Authenticated /me via Cookie
        const meCookieRes = await fetch(`${baseUrl}/me`, {
          headers: { Cookie: `token=${wireToken}` }
        });
        assert.strictEqual(meCookieRes.status, 200, 'HTTP /me with Cookie must return 200');
        const meData = await meCookieRes.json();
        assert.strictEqual(meData.user.email, wireEmail);

        // Step C: Authenticated /me via Bearer
        const meBearerRes = await fetch(`${baseUrl}/me`, {
          headers: { Authorization: `Bearer ${wireToken}` }
        });
        assert.strictEqual(meBearerRes.status, 200, 'HTTP /me with Bearer must return 200');

        // Step D: Logout via HTTP
        const logoutRes = await fetch(`${baseUrl}/logout`, { method: 'POST' });
        assert.strictEqual(logoutRes.status, 200, 'HTTP Logout must return 200');

        // Step E: Login via HTTP
        const loginRes = await fetch(`${baseUrl}/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: wireEmail, password: wirePass })
        });
        assert.strictEqual(loginRes.status, 200, 'HTTP Login must return 200');
        const loginData = await loginRes.json();
        assert.ok(loginData.token, 'Login must issue new JWT');

        // Clean up wire user
        await User.deleteOne({ email: wireEmail });

        recordTest('7. HTTP Wire Transport (Register, Cookie/Bearer /me, Logout, Login)', true);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } catch (err) {
      recordTest('7. HTTP Wire Transport', false, err.message);
    }

    // -------------------------------------------------------------
    // 8. Google OAuth Account-Linking Security (SEC-01)
    // -------------------------------------------------------------
    try {
      const { OAuth2Client } = await import('google-auth-library');
      const originalVerify = OAuth2Client.prototype.verifyIdToken;

      const http = await import('node:http');
      const { default: app } = await import('../src/server.js');
      const server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      const googleAuthUrl = `http://localhost:${port}/api/auth/google`;

      const localUserEmail = `google_link_${Date.now()}@test.io`;
      const linkedUserEmail = `google_already_linked_${Date.now()}@test.io`;
      const linkedGoogleSub = `sub_linked_${Date.now()}`;

      try {
        // Create existing local user
        const localUser = await User.create({
          email: localUserEmail,
          passwordHash: await User.hashPassword('LocalPassword123!'),
          displayName: 'Local User',
          authProvider: 'local'
        });

        // Create user already linked by googleId
        const linkedUser = await User.create({
          email: linkedUserEmail,
          googleId: linkedGoogleSub,
          displayName: 'Linked Google User',
          authProvider: 'google'
        });

        // Configure mock verifyIdToken
        OAuth2Client.prototype.verifyIdToken = async function ({ idToken }) {
          if (idToken === 'token_verified_local_match') {
            return {
              getPayload: () => ({
                sub: `sub_new_${Date.now()}`,
                email: localUserEmail,
                email_verified: true,
                name: 'Verified Local Match'
              })
            };
          }
          if (idToken === 'token_unverified_local_match') {
            return {
              getPayload: () => ({
                sub: `sub_attacker_${Date.now()}`,
                email: localUserEmail,
                email_verified: false,
                name: 'Attacker Unverified'
              })
            };
          }
          if (idToken === 'token_unverified_new_account') {
            return {
              getPayload: () => ({
                sub: `sub_unverified_new_${Date.now()}`,
                email: `brand_new_unverified_${Date.now()}@test.io`,
                email_verified: false,
                name: 'Unverified New'
              })
            };
          }
          if (idToken === 'token_existing_linked_sub') {
            return {
              getPayload: () => ({
                sub: linkedGoogleSub,
                email: `different_unverified_${Date.now()}@test.io`,
                email_verified: false,
                name: 'Spoofed Name'
              })
            };
          }
          throw new Error('Unknown mock token');
        };

        // Subtest 1: Unverified Google email matching existing local account -> REJECTED
        const unverifiedMatchRes = await fetch(googleAuthUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential: 'token_unverified_local_match' })
        });
        assert.strictEqual(unverifiedMatchRes.status, 403, 'Unverified email matching local account must return 403');
        const unverifiedMatchData = await unverifiedMatchRes.json();
        assert.strictEqual(unverifiedMatchData.error?.code, 'UNVERIFIED_EMAIL');

        // Confirm local user remains unlinked
        const checkLocalUnlinked = await User.findById(localUser._id);
        assert.strictEqual(checkLocalUnlinked.googleId, undefined, 'Local user must not be linked to unverified Google identity');
        assert.strictEqual(checkLocalUnlinked.authProvider, 'local');

        // Subtest 2: Unverified email attempting new account creation -> REJECTED
        const unverifiedNewRes = await fetch(googleAuthUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential: 'token_unverified_new_account' })
        });
        assert.strictEqual(unverifiedNewRes.status, 403, 'Unverified email creating new account must return 403');
        const unverifiedNewData = await unverifiedNewRes.json();
        assert.strictEqual(unverifiedNewData.error?.code, 'UNVERIFIED_EMAIL');

        // Subtest 3: Verified Google email matching existing local account -> SUCCESSFUL LINKING
        const verifiedMatchRes = await fetch(googleAuthUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential: 'token_verified_local_match' })
        });
        assert.strictEqual(verifiedMatchRes.status, 200, 'Verified email matching local account must return 200');
        const verifiedMatchData = await verifiedMatchRes.json();
        assert.ok(verifiedMatchData.token, 'Must return JWT token');

        const checkLocalLinked = await User.findById(localUser._id);
        assert.ok(checkLocalLinked.googleId, 'Local user must now have linked googleId');
        assert.strictEqual(checkLocalLinked.authProvider, 'both', 'Local user authProvider must update to both');

        // Subtest 4: Existing linked Google identity authenticating through verified sub -> SUCCESS
        // Subtest 5: Unverified email claim cannot overwrite existing account's email
        const linkedSubRes = await fetch(googleAuthUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential: 'token_existing_linked_sub' })
        });
        assert.strictEqual(linkedSubRes.status, 200, 'Linked sub identity must authenticate successfully (200)');
        const linkedSubData = await linkedSubRes.json();
        assert.strictEqual(linkedSubData.user.email, linkedUserEmail, 'Email must remain unchanged');

        const checkLinkedEmail = await User.findById(linkedUser._id);
        assert.strictEqual(checkLinkedEmail.email, linkedUserEmail, 'Database email must not be overwritten by unverified claim');
        assert.strictEqual(checkLinkedEmail.displayName, 'Linked Google User', 'DisplayName must not be overwritten');

        // Cleanup test users
        await User.deleteMany({ _id: { $in: [localUser._id, linkedUser._id] } });

        recordTest('8. Google OAuth Account-Linking Security (SEC-01: Verified Email Enforcement & Sub Auth)', true);
      } finally {
        OAuth2Client.prototype.verifyIdToken = originalVerify;
        await new Promise((resolve) => server.close(resolve));
      }
    } catch (err) {
      recordTest('8. Google OAuth Account-Linking Security (SEC-01)', false, err.message);
    }

    // 9. Production JWT Configuration Assertion (SEC-LIM-02)
    try {
      const { getJwtSecret, assertJwtConfig, DEV_FALLBACK_JWT_SECRET } = await import('../src/utils/token.js');
      const originalEnv = { ...process.env };

      try {
        // Subtest A: Production with missing JWT_SECRET -> startup/configuration failure
        process.env.NODE_ENV = 'production';
        delete process.env.JWT_SECRET;
        let missingThrew = false;
        let missingMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          missingThrew = true;
          missingMsg = err.message;
        }
        assert.strictEqual(missingThrew, true, 'Production must reject missing JWT_SECRET');
        assert.ok(missingMsg.includes('missing in production'), 'Error must identify missing secret');

        // Subtest B: Production with empty JWT_SECRET -> failure
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = '';
        let emptyThrew = false;
        let emptyMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          emptyThrew = true;
          emptyMsg = err.message;
        }
        assert.strictEqual(emptyThrew, true, 'Production must reject empty JWT_SECRET');
        assert.ok(emptyMsg.includes('empty or whitespace-only'), 'Error must identify empty secret');

        // Subtest C: Production with whitespace-only JWT_SECRET -> failure
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = '   \t  \n  ';
        let whitespaceThrew = false;
        let whitespaceMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          whitespaceThrew = true;
          whitespaceMsg = err.message;
        }
        assert.strictEqual(whitespaceThrew, true, 'Production must reject whitespace-only JWT_SECRET');
        assert.ok(whitespaceMsg.includes('empty or whitespace-only'), 'Error must identify whitespace secret');

        // Subtest D: Production with known development fallback secret -> failure
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = DEV_FALLBACK_JWT_SECRET;
        let fallbackThrew = false;
        let fallbackMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          fallbackThrew = true;
          fallbackMsg = err.message;
        }
        assert.strictEqual(fallbackThrew, true, 'Production must reject dev fallback secret');
        assert.ok(fallbackMsg.includes('default development fallback'), 'Error must identify fallback rejection');

        // Subtest E: Production with 31-byte secret -> rejected
        const secret31Bytes = '1234567890123456789012345678901'; // 31 ASCII characters = 31 bytes
        assert.strictEqual(Buffer.byteLength(secret31Bytes, 'utf8'), 31);
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = secret31Bytes;
        let shortThrew = false;
        let shortMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          shortThrew = true;
          shortMsg = err.message;
        }
        assert.strictEqual(shortThrew, true, 'Production must reject 31-byte secret');
        assert.ok(shortMsg.includes('too short') && shortMsg.includes('31 bytes'), 'Error must identify secret is too short');
        assert.strictEqual(shortMsg.includes(secret31Bytes), false, 'Error must not leak secret');

        // Subtest F: Production with 32-byte secret -> accepted
        const secret32Bytes = '12345678901234567890123456789012'; // 32 ASCII characters = 32 bytes
        assert.strictEqual(Buffer.byteLength(secret32Bytes, 'utf8'), 32);
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = secret32Bytes;
        let accepted32Threw = false;
        try {
          assertJwtConfig();
        } catch {
          accepted32Threw = true;
        }
        assert.strictEqual(accepted32Threw, false, 'Production must accept 32-byte secret');
        assert.strictEqual(getJwtSecret(), secret32Bytes, 'getJwtSecret must return 32-byte secret');

        // Subtest G: Multibyte UTF-8 secret is validated strictly by byte length
        // G.1: 16 Cyrillic characters (2 bytes each = 32 bytes, length = 16) -> must pass because bytes >= 32
        const multibyteValid = 'абвгдежзийклмноп';
        assert.strictEqual(multibyteValid.length, 16);
        assert.strictEqual(Buffer.byteLength(multibyteValid, 'utf8'), 32);
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = multibyteValid;
        let multibyteValidThrew = false;
        try {
          assertJwtConfig();
        } catch {
          multibyteValidThrew = true;
        }
        assert.strictEqual(multibyteValidThrew, false, 'Production must accept 16-character multibyte string totaling 32 bytes');
        assert.strictEqual(getJwtSecret(), multibyteValid);

        // G.2: 15 Cyrillic characters + 1 ASCII character (15*2 + 1 = 31 bytes) -> must reject because bytes < 32
        const multibyteShort = 'абвгдежзийклмноa';
        assert.strictEqual(Buffer.byteLength(multibyteShort, 'utf8'), 31);
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = multibyteShort;
        let multibyteShortThrew = false;
        let multibyteShortMsg = '';
        try {
          assertJwtConfig();
        } catch (err) {
          multibyteShortThrew = true;
          multibyteShortMsg = err.message;
        }
        assert.strictEqual(multibyteShortThrew, true, 'Production must reject multibyte string totaling 31 bytes');
        assert.ok(multibyteShortMsg.includes('too short') && multibyteShortMsg.includes('31 bytes'));
        assert.strictEqual(multibyteShortMsg.includes(multibyteShort), false, 'Error must not leak secret');

        // Subtest H: Production with an explicitly configured 64-byte test secret -> success
        const productionTestSecret = 'c7e1f489a2b5d6e3f019482756a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5';
        assert.ok(Buffer.byteLength(productionTestSecret, 'utf8') >= 32);
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = productionTestSecret;
        let validThrew = false;
        try {
          assertJwtConfig();
        } catch {
          validThrew = true;
        }
        assert.strictEqual(validThrew, false, 'Production must accept valid configured secret');
        assert.strictEqual(getJwtSecret(), productionTestSecret, 'getJwtSecret must return configured secret in production');

        // Subtest I: Development environment with no configured secret -> development fallback functional
        process.env.NODE_ENV = 'development';
        delete process.env.JWT_SECRET;
        let devThrew = false;
        let devSecret = null;
        try {
          assertJwtConfig();
          devSecret = getJwtSecret();
        } catch {
          devThrew = true;
        }
        assert.strictEqual(devThrew, false, 'Development must allow default fallback secret');
        assert.strictEqual(devSecret, DEV_FALLBACK_JWT_SECRET, 'Development must return fallback secret when unconfigured');

        // Subtest J: Error messages must not disclose secret values
        const sensitiveAttempt = 'confidential_signing_key_secret_material_998877';
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = DEV_FALLBACK_JWT_SECRET;
        try {
          assertJwtConfig();
        } catch (err) {
          assert.strictEqual(err.message.includes(sensitiveAttempt), false, 'Error must not leak secret');
          assert.strictEqual(err.message.includes(DEV_FALLBACK_JWT_SECRET), false, 'Error must not print fallback secret value');
        }
      } finally {
        if (originalEnv.NODE_ENV !== undefined) {
          process.env.NODE_ENV = originalEnv.NODE_ENV;
        } else {
          delete process.env.NODE_ENV;
        }

        if (originalEnv.JWT_SECRET !== undefined) {
          process.env.JWT_SECRET = originalEnv.JWT_SECRET;
        } else {
          delete process.env.JWT_SECRET;
        }
      }

      recordTest('9. Production JWT Secret Validation & Startup Assertion (SEC-LIM-02)', true);
    } catch (err) {
      recordTest('9. Production JWT Secret Validation & Startup Assertion (SEC-LIM-02)', false, err.message);
    }

    // 10. Cleanup Test User from Atlas
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId);
      const exists = await User.findById(createdUserId);
      assert.strictEqual(exists, null, 'Test user must be purged after tests');
      recordTest('10. Test User Cleanup & Database Hygiene', true);
    }
  } finally {
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId).catch(() => {});
    }
    await mongoose.disconnect();
  }

  console.log('='.repeat(70));
  console.log(`AUTH TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  if (failed > 0) process.exit(1);
}

runAuthTests().catch(err => {
  console.error('Test runner failure:', err);
  process.exit(1);
});
