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
import Session from '../src/models/Session.js';
import Message from '../src/models/Message.js';
import ApiKey from '../src/models/ApiKey.js';
import { generateToken } from '../src/utils/token.js';
import { encryptCredential, buildAad } from '../src/utils/vault.js';
import { defaultRegistry } from '../src/services/adapters/index.js';
import { OpenAIAdapter } from '../src/services/adapters/OpenAIAdapter.js';
import { GeminiAdapter } from '../src/services/adapters/GeminiAdapter.js';
import { MistralAdapter } from '../src/services/adapters/MistralAdapter.js';
import { AnthropicAdapter } from '../src/services/adapters/AnthropicAdapter.js';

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

/**
 * Stores an envelope-encrypted BYOK credential for a test user.
 */
async function storeUserKey(userId, provider, rawKey, status = 'verified') {
  const aad = buildAad({
    userId: userId.toString(),
    provider,
    contextVersion: 'v1'
  });
  const encrypted = encryptCredential(rawKey, 1, aad);

  return await ApiKey.findOneAndUpdate(
    { userId, provider },
    {
      $set: {
        encryptedKey: encrypted.encryptedKey,
        wrappedDek: encrypted.wrappedDek,
        nonce: encrypted.nonce,
        authTag: encrypted.authTag,
        keyVersion: 1,
        aadVersion: 'v1',
        keyMask: encrypted.keyMask,
        validationStatus: status,
        lastValidatedAt: new Date()
      }
    },
    { upsert: true, new: true }
  );
}

async function runChatByokTestSuite() {
  console.log('='.repeat(70));
  console.log('PHASE 3.3: CHAT CONTROLLER INTEGRATION WITH BYOK VAULT TEST SUITE');
  console.log('='.repeat(70));

  const mongoURI = process.env.MONGODB_URI;
  if (!mongoURI) {
    console.error('MONGODB_URI missing in server/.env');
    process.exit(1);
  }

  await mongoose.connect(mongoURI);
  await User.init();
  await Session.init();
  await Message.init();
  await ApiKey.init();

  // Register adapters with default models in defaultRegistry for fallback resolution tests
  defaultRegistry.registerAdapter('mistral', new MistralAdapter({ defaultModel: 'mistral-large-latest' }));
  defaultRegistry.registerAdapter('openai', new OpenAIAdapter({ defaultModel: 'gpt-4o' }));
  defaultRegistry.registerAdapter('anthropic', new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' }));
  defaultRegistry.registerAdapter('gemini', new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' }));

  const { default: app } = await import('../src/server.js');

  // Start dedicated HTTP wire test server
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let userA = null;
  let userB = null;
  let tokenA = null;
  let tokenB = null;
  let sessionA = null;
  let sessionB = null;

  const originalFetch = globalThis.fetch;

  try {
    // -------------------------------------------------------------
    // Setup: Provision Tenant A and Tenant B
    // -------------------------------------------------------------
    await User.deleteMany({ email: { $in: ['chat_byok_a@example.com', 'chat_byok_b@example.com'] } });
    await Session.deleteMany({ agentName: { $regex: /^TestChatBYOK_/ } });

    userA = await User.create({
      email: 'chat_byok_a@example.com',
      password: 'Password123!',
      name: 'Chat BYOK User A'
    });
    tokenA = generateToken(userA);

    userB = await User.create({
      email: 'chat_byok_b@example.com',
      password: 'Password123!',
      name: 'Chat BYOK User B'
    });
    tokenB = generateToken(userB);

    await ApiKey.deleteMany({ userId: { $in: [userA._id, userB._id] } });

    sessionA = await Session.create({
      userId: userA._id,
      agentName: 'TestChatBYOK_Session_A',
      provider: 'mistral',
      model: 'mistral-large-latest'
    });

    sessionB = await Session.create({
      userId: userB._id,
      agentName: 'TestChatBYOK_Session_B',
      provider: 'mistral',
      model: 'mistral-large-latest'
    });

    // -------------------------------------------------------------
    // Test 1: Authenticated Mistral inference with owner's key
    // -------------------------------------------------------------
    try {
      const MISTRAL_KEY = 'mistral-secret-key-user-a-12345';
      await storeUserKey(userA._id, 'mistral', MISTRAL_KEY, 'verified');

      let capturedUrl = null;
      let capturedHeaders = null;

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          capturedUrl = url;
          capturedHeaders = opts.headers;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'Mistral analysis complete: 42 outliers identified.' },
                  finish_reason: 'stop'
                }
              ],
              model: 'mistral-large-latest',
              usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Run outlier analysis',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 200 &&
        capturedUrl === 'https://api.mistral.ai/v1/chat/completions' &&
        capturedHeaders['Authorization'] === `Bearer ${MISTRAL_KEY}` &&
        data.role === 'assistant' &&
        data.content === 'Mistral analysis complete: 42 outliers identified.' &&
        data.isError === false;

      recordTest(
        '1. Authenticated Mistral inference with owner key',
        ok,
        `Status=${res.status}, AuthHeader=${capturedHeaders?.['Authorization'] ? 'Present' : 'Missing'}`
      );
    } catch (err) {
      recordTest('1. Authenticated Mistral inference with owner key', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 2: Authenticated OpenAI inference with owner's key
    // -------------------------------------------------------------
    try {
      const OPENAI_KEY = 'sk-proj-openai-secret-key-user-a-999';
      await storeUserKey(userA._id, 'openai', OPENAI_KEY, 'verified');

      let capturedUrl = null;
      let capturedHeaders = null;

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('api.openai.com')) {
          capturedUrl = url;
          capturedHeaders = opts.headers;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'OpenAI model result: Correlation matrix computed.' },
                  finish_reason: 'stop'
                }
              ],
              model: 'gpt-4o',
              usage: { prompt_tokens: 15, completion_tokens: 25, total_tokens: 40 }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Compute correlation matrix',
          provider: 'openai',
          model: 'gpt-4o'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 200 &&
        capturedUrl === 'https://api.openai.com/v1/chat/completions' &&
        capturedHeaders['Authorization'] === `Bearer ${OPENAI_KEY}` &&
        data.role === 'assistant' &&
        data.content === 'OpenAI model result: Correlation matrix computed.' &&
        data.isError === false;

      recordTest(
        '2. Authenticated OpenAI inference with owner key',
        ok,
        `Status=${res.status}, URL=${capturedUrl}`
      );
    } catch (err) {
      recordTest('2. Authenticated OpenAI inference with owner key', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 3: Authenticated Anthropic inference with owner's key
    // -------------------------------------------------------------
    try {
      const ANTHROPIC_KEY = 'sk-ant-anthropic-secret-key-user-a-888';
      await storeUserKey(userA._id, 'anthropic', ANTHROPIC_KEY, 'verified');

      let capturedUrl = null;
      let capturedHeaders = null;

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('api.anthropic.com')) {
          capturedUrl = url;
          capturedHeaders = opts.headers;
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: 'Anthropic summary: Distribution exhibits positive skew.' }],
              stop_reason: 'end_turn',
              model: 'claude-3-5-sonnet-20241022',
              usage: { input_tokens: 20, output_tokens: 22 }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Analyze distribution skew',
          provider: 'anthropic',
          model: 'claude-3-5-sonnet-20241022'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 200 &&
        capturedUrl === 'https://api.anthropic.com/v1/messages' &&
        capturedHeaders['x-api-key'] === ANTHROPIC_KEY &&
        capturedHeaders['anthropic-version'] === '2023-06-01' &&
        data.role === 'assistant' &&
        data.content === 'Anthropic summary: Distribution exhibits positive skew.' &&
        data.isError === false;

      recordTest(
        '3. Authenticated Anthropic inference with owner key',
        ok,
        `Status=${res.status}, x-api-key verified`
      );
    } catch (err) {
      recordTest('3. Authenticated Anthropic inference with owner key', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 4: Authenticated Gemini inference with owner's key
    // -------------------------------------------------------------
    try {
      const GEMINI_KEY = 'AIzaSy-gemini-secret-key-user-a-777';
      await storeUserKey(userA._id, 'gemini', GEMINI_KEY, 'verified');

      let capturedUrl = null;
      let capturedHeaders = null;

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('generativelanguage.googleapis.com')) {
          capturedUrl = url;
          capturedHeaders = opts.headers;
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: { parts: [{ text: 'Gemini statistical report: p-value < 0.001.' }] },
                  finishReason: 'STOP'
                }
              ],
              usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 18, totalTokenCount: 32 }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Calculate p-value',
          provider: 'gemini',
          model: 'gemini-1.5-pro'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 200 &&
        capturedUrl.includes('generativelanguage.googleapis.com') &&
        !capturedUrl.includes('key=') &&
        capturedHeaders['x-goog-api-key'] === GEMINI_KEY &&
        data.role === 'assistant' &&
        data.content === 'Gemini statistical report: p-value < 0.001.' &&
        data.isError === false;

      recordTest(
        '4. Authenticated Gemini inference with owner key (Header-only auth)',
        ok,
        `Status=${res.status}, HeaderAuth=${capturedHeaders?.['x-goog-api-key'] ? 'Verified' : 'Missing'}`
      );
    } catch (err) {
      recordTest('4. Authenticated Gemini inference with owner key', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 5: Missing credential rejection
    // -------------------------------------------------------------
    try {
      await ApiKey.deleteOne({ userId: userA._id, provider: 'anthropic' });

      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Test missing key rejection',
          provider: 'anthropic',
          model: 'claude-3-5-sonnet-20241022'
        })
      });

      const data = await res.json();
      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const ok =
        res.status === 404 &&
        data.error?.code === 'KEY_NOT_FOUND' &&
        countBefore === countAfter;

      recordTest(
        '5. Missing credential rejection',
        ok,
        `Status=${res.status}, Code=${data.error?.code}, MessagesPersisted=0`
      );
    } catch (err) {
      recordTest('5. Missing credential rejection', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 6: Finding 2 — Enforce verified credential status policy
    // -------------------------------------------------------------
    try {
      let inferenceAttempted = false;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && (url.includes('api.openai.com') || url.includes('mistral.ai'))) {
          inferenceAttempted = true;
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return originalFetch(url, opts);
      };

      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      // Subtest 6.1: Reject 'unverified' status
      await storeUserKey(userA._id, 'openai', 'sk-unverified-key', 'unverified');
      const resUnverified = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test unverified', provider: 'openai', model: 'gpt-4o' })
      });
      const dataUnverified = await resUnverified.json();

      // Subtest 6.2: Reject 'rate_limited' status
      await storeUserKey(userA._id, 'openai', 'sk-ratelimited-key', 'rate_limited');
      const resRateLimited = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test rate_limited', provider: 'openai', model: 'gpt-4o' })
      });
      const dataRateLimited = await resRateLimited.json();

      // Subtest 6.3: Reject 'invalid' status
      await storeUserKey(userA._id, 'openai', 'sk-invalid-key', 'invalid');
      const resInvalid = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test invalid', provider: 'openai', model: 'gpt-4o' })
      });
      const dataInvalid = await resInvalid.json();

      // Subtest 6.4: Reject 'expired' status
      await storeUserKey(userA._id, 'openai', 'sk-expired-key', 'expired');
      const resExpired = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test expired', provider: 'openai', model: 'gpt-4o' })
      });
      const dataExpired = await resExpired.json();

      // Subtest 6.5: Reject unsupported/unknown status fail-closed
      await ApiKey.updateOne({ userId: userA._id, provider: 'openai' }, { $set: { validationStatus: 'corrupted_status' } });
      const resUnsupported = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test corrupted status', provider: 'openai', model: 'gpt-4o' })
      });
      const dataUnsupported = await resUnsupported.json();

      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const ok =
        resUnverified.status === 400 && dataUnverified.error?.code === 'UNVERIFIED_PROVIDER_KEY' &&
        resRateLimited.status === 400 && dataRateLimited.error?.code === 'RATE_LIMITED_PROVIDER_KEY' &&
        resInvalid.status === 400 && dataInvalid.error?.code === 'INVALID_PROVIDER_KEY' &&
        resExpired.status === 400 && dataExpired.error?.code === 'EXPIRED_PROVIDER_KEY' &&
        resUnsupported.status === 400 && dataUnsupported.error?.code === 'INVALID_CREDENTIAL_STATUS' &&
        !inferenceAttempted &&
        countBefore === countAfter;

      recordTest(
        '6. Enforce verified credential status (Only verified accepted, all others rejected fail-closed)',
        ok,
        `Unverified=${resUnverified.status}, RateLimited=${resRateLimited.status}, Invalid=${resInvalid.status}, Expired=${resExpired.status}, Unknown=${resUnsupported.status}, InferenceAttempted=${inferenceAttempted}`
      );
    } catch (err) {
      recordTest('6. Enforce verified credential status', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 7: Credential belonging to another user is never used
    // -------------------------------------------------------------
    try {
      await ApiKey.deleteOne({ userId: userA._id, provider: 'openai' });
      await storeUserKey(userB._id, 'openai', 'sk-user-b-private-key-11111', 'verified');

      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Attempting cross-tenant credential theft',
          provider: 'openai',
          model: 'gpt-4o'
        })
      });

      const data = await res.json();
      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const ok =
        res.status === 404 &&
        data.error?.code === 'KEY_NOT_FOUND' &&
        countBefore === countAfter;

      recordTest(
        '7. Credential belonging to another user is never used (Tenant Key Isolation)',
        ok,
        `User A received 404 KEY_NOT_FOUND even though User B had an active OpenAI key`
      );
    } catch (err) {
      recordTest('7. Credential belonging to another user is never used', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 8: Client-supplied user ID cannot override authenticated ownership
    // -------------------------------------------------------------
    try {
      await storeUserKey(userA._id, 'mistral', 'mistral-user-a-valid-key', 'verified');

      let capturedAuthHeader = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          capturedAuthHeader = opts.headers['Authorization'];
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Legitimate owner response.' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Prompt with forged userId',
          provider: 'mistral',
          model: 'mistral-large-latest',
          userId: userB._id.toString() // ATTACK VECTOR: forged userId
        })
      });

      const data = await res.json();

      const ok =
        res.status === 200 &&
        capturedAuthHeader === 'Bearer mistral-user-a-valid-key' &&
        data.role === 'assistant' &&
        data.content === 'Legitimate owner response.';

      recordTest(
        '8. Client-supplied user ID cannot override authenticated ownership',
        ok,
        `Authenticated context req.user._id strictly enforced; client body userId ignored`
      );
    } catch (err) {
      recordTest('8. Client-supplied user ID cannot override authenticated ownership', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 9: Finding 1 — Strict provider input validation
    // -------------------------------------------------------------
    try {
      let inferenceCalled = false;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          inferenceCalled = true;
          return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
        }
        return originalFetch(url, opts);
      };

      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      // Subtest 9.1: Blank provider string ""
      const resEmpty = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test empty provider', provider: '' })
      });
      const dataEmpty = await resEmpty.json();

      // Subtest 9.2: Whitespace provider "   "
      const resWhitespace = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test whitespace provider', provider: '   ' })
      });
      const dataWhitespace = await resWhitespace.json();

      // Subtest 9.3: Non-string provider (number 123)
      const resNumber = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test number provider', provider: 123 })
      });
      const dataNumber = await resNumber.json();

      // Subtest 9.4: Non-string provider (null)
      const resNull = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test null provider', provider: null })
      });
      const dataNull = await resNull.json();

      // Subtest 9.5: Unsupported provider string
      const resUnsupported = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: 'Test unsupported provider', provider: 'unsupported-llm' })
      });
      const dataUnsupported = await resUnsupported.json();

      // Subtest 9.6: Omitted provider without session provider
      const unassignedSession = await Session.create({ userId: userA._id, agentName: 'No Provider Session', provider: null });
      const resMissing = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ sessionId: unassignedSession._id.toString(), content: 'Test missing provider' })
      });
      const dataMissing = await resMissing.json();

      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const ok =
        resEmpty.status === 400 && dataEmpty.error?.code === 'INVALID_PROVIDER' &&
        resWhitespace.status === 400 && dataWhitespace.error?.code === 'INVALID_PROVIDER' &&
        resNumber.status === 400 && dataNumber.error?.code === 'INVALID_PROVIDER' &&
        resNull.status === 400 && dataNull.error?.code === 'INVALID_PROVIDER' &&
        resUnsupported.status === 400 && dataUnsupported.error?.code === 'UNSUPPORTED_PROVIDER' &&
        resMissing.status === 400 && dataMissing.error?.code === 'MISSING_PROVIDER' &&
        !inferenceCalled &&
        countBefore === countAfter;

      recordTest(
        '9. Strict provider input validation (Rejects empty, whitespace, non-string, unsupported without fallback)',
        ok,
        `Empty=${resEmpty.status}, Whitespace=${resWhitespace.status}, Number=${resNumber.status}, Null=${resNull.status}, Unsupported=${resUnsupported.status}, Missing=${resMissing.status}`
      );
    } catch (err) {
      recordTest('9. Strict provider input validation', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 10: Credential decryption failure
    // -------------------------------------------------------------
    try {
      await ApiKey.updateOne(
        { userId: userA._id, provider: 'mistral' },
        { $set: { authTag: '00000000000000000000000000000000' } }
      );

      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Trigger decryption failure',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();
      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const noLeakage =
        !JSON.stringify(data).includes('authTag') &&
        !JSON.stringify(data).includes('DEK') &&
        !JSON.stringify(data).includes('wrappedDek');

      const ok =
        res.status === 500 &&
        data.error?.code === 'CREDENTIAL_DECRYPTION_FAILED' &&
        noLeakage &&
        countBefore === countAfter;

      recordTest(
        '10. Credential decryption failure handling (Zero internal cryptographic leakage)',
        ok,
        `Status=${res.status}, Code=${data.error?.code}, CryptographicInternalsLeaked=${!noLeakage}`
      );
    } catch (err) {
      recordTest('10. Credential decryption failure', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 11: Adapter/provider authentication failure
    // -------------------------------------------------------------
    try {
      await storeUserKey(userA._id, 'mistral', 'mistral-revoked-upstream-key', 'verified');

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          return new Response(
            JSON.stringify({ message: 'Unauthorized: Invalid API key' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Upstream 401 test',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 401 &&
        data.error?.code === 'AUTH_FAILED' &&
        data.message?.isError === true;

      recordTest(
        '11. Adapter/provider authentication failure (401 Upstream)',
        ok,
        `Status=${res.status}, Code=${data.error?.code}, isErrorBubbleSaved=${data.message?.isError}`
      );
    } catch (err) {
      recordTest('11. Adapter/provider authentication failure', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 12: Provider timeout or network failure
    // -------------------------------------------------------------
    try {
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          throw new TypeError('fetch failed: ECONNREFUSED 127.0.0.1:443');
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Network connection dropped',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();

      const ok =
        res.status === 502 &&
        data.error?.code === 'NETWORK_ERROR' &&
        data.message?.isError === true;

      recordTest(
        '12. Provider network / socket failure (502 NETWORK_ERROR)',
        ok,
        `Status=${res.status}, Code=${data.error?.code}, ErrorBubbleSaved=${data.message?.isError}`
      );
    } catch (err) {
      recordTest('12. Provider timeout or network failure', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 13: Session ownership enforcement before inference
    // -------------------------------------------------------------
    try {
      const countBefore = await Message.countDocuments({ sessionId: sessionA._id });

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}` // User B token
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(), // Session A belongs strictly to User A
          content: 'Unauthorized session injection attempt',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();
      const countAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const ok =
        res.status === 404 &&
        data.error?.code === 'SESSION_NOT_FOUND' &&
        countBefore === countAfter;

      recordTest(
        '13. Session ownership enforcement before inference (Tenant Session Isolation)',
        ok,
        `User B rejected with 404 SESSION_NOT_FOUND, session message count unmodified`
      );
    } catch (err) {
      recordTest('13. Session ownership enforcement before inference', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14: Failed inference does not persist a false successful assistant response
    // -------------------------------------------------------------
    try {
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          return new Response(
            JSON.stringify({ message: 'Rate limit exceeded' }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Trigger 429 rate limit',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data = await res.json();

      const assistantMessages = await Message.find({
        sessionId: sessionA._id,
        role: 'assistant'
      }).sort({ timestamp: -1 });

      const latestAssistantMsg = assistantMessages[0];
      const hasFalseSuccess = assistantMessages.some((m) => m.isError !== true && m.content.includes('Rate limit'));

      const ok =
        res.status === 429 &&
        data.error?.code === 'RATE_LIMITED' &&
        latestAssistantMsg?.isError === true &&
        !hasFalseSuccess;

      recordTest(
        '14. Failed inference does not persist a false successful assistant response',
        ok,
        `Status=429, ErrorBubble isError=true, FalseSuccessfulAssistantMessage=${hasFalseSuccess}`
      );
    } catch (err) {
      recordTest('14. Failed inference does not persist a false successful assistant response', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 15: Finding 4 — Accurate credential leakage test with logging inspection
    // -------------------------------------------------------------
    {
      const CANARY_KEY = 'CANARY_SECRET_API_KEY_ABCD_1234567890';
      const capturedLogs = [];
      const origLog = console.log;
      const origError = console.error;
      const origWarn = console.warn;
      const origInfo = console.info;

      try {
        await storeUserKey(userA._id, 'mistral', CANARY_KEY, 'verified');

        // Intercept application logging
        console.log = (...args) => {
          capturedLogs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
          origLog.apply(console, args);
        };
        console.error = (...args) => {
          capturedLogs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
          origError.apply(console, args);
        };
        console.warn = (...args) => {
          capturedLogs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
          origWarn.apply(console, args);
        };
        console.info = (...args) => {
          capturedLogs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
          origInfo.apply(console, args);
        };

        // Subtest 15A: Success flow
        globalThis.fetch = async (url, opts) => {
          if (typeof url === 'string' && url.includes('mistral.ai')) {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: 'Safe completion text.' }, finish_reason: 'stop' }],
                model: 'mistral-large-latest'
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return originalFetch(url, opts);
        };

        const resSuccess = await originalFetch(`${baseUrl}/api/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
          body: JSON.stringify({
            sessionId: sessionA._id.toString(),
            content: 'Test canary leak success',
            provider: 'mistral',
            model: 'mistral-large-latest'
          })
        });
        const textSuccess = await resSuccess.text();

        // Subtest 15B: Error flow (simulating upstream provider echoing the key in error message)
        globalThis.fetch = async (url, opts) => {
          if (typeof url === 'string' && url.includes('mistral.ai')) {
            return new Response(
              JSON.stringify({ error: { message: `Key ${CANARY_KEY} quota exceeded` } }),
              { status: 429, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return originalFetch(url, opts);
        };

        const resError = await originalFetch(`${baseUrl}/api/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
          body: JSON.stringify({
            sessionId: sessionA._id.toString(),
            content: 'Test canary leak error',
            provider: 'mistral',
            model: 'mistral-large-latest'
          })
        });
        const textError = await resError.text();

        // Check DB persisted messages
        const dbMessages = await Message.find({ sessionId: sessionA._id });
        const canaryInDb = dbMessages.some((m) => m.content.includes(CANARY_KEY));
        const canaryInLogs = capturedLogs.some((l) => l.includes(CANARY_KEY));
        const canaryInSuccess = textSuccess.includes(CANARY_KEY);
        const canaryInError = textError.includes(CANARY_KEY);

        const canaryFound = canaryInLogs || canaryInSuccess || canaryInError || canaryInDb;
        const ok = !canaryFound;

        recordTest(
          '15. Accurate credential leakage test (Logs, response bodies, and database inspected)',
          ok,
          ok ? 'Zero canary credential leakage across logs, responses, and DB' : 'Credential leakage detected'
        );
      } catch (err) {
        recordTest('15. Accurate credential leakage test', false, 'Test error: ' + err.message);
      } finally {
        console.log = origLog;
        console.error = origError;
        console.warn = origWarn;
        console.info = origInfo;
        globalThis.fetch = originalFetch;
      }
    }

    // -------------------------------------------------------------
    // Test 16: Successful inference persists the correct user and assistant messages
    // -------------------------------------------------------------
    try {
      await Message.deleteMany({ sessionId: sessionA._id });
      await storeUserKey(userA._id, 'mistral', 'mistral-valid-key-persisted-16', 'verified');

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: 'Verified assistant response: Analysis pipeline finished.' },
                  finish_reason: 'stop'
                }
              ],
              model: 'mistral-large-latest',
              usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const promptText = 'Run end-to-end regression validation';
      const res = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: promptText,
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const resData = await res.json();
      const messages = await Message.find({ sessionId: sessionA._id }).sort({ timestamp: 1 });

      const ok =
        res.status === 200 &&
        messages.length === 2 &&
        messages[0].role === 'user' &&
        messages[0].content === promptText &&
        messages[0].isError === false &&
        messages[1].role === 'assistant' &&
        messages[1].content === 'Verified assistant response: Analysis pipeline finished.' &&
        messages[1].isError === false &&
        resData.content === 'Verified assistant response: Analysis pipeline finished.';

      recordTest(
        '16. Successful inference persists the correct user and assistant messages',
        ok,
        `MessagesCount=2, UserMsgRole=${messages[0]?.role}, AssistantMsgRole=${messages[1]?.role}`
      );
    } catch (err) {
      recordTest('16. Successful inference persists the correct user and assistant messages', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 17: Finding 3 — Provider/Model consistency regression suite
    // -------------------------------------------------------------
    try {
      await storeUserKey(userA._id, 'openai', 'sk-openai-model-test-key', 'verified');
      await storeUserKey(userA._id, 'gemini', 'AIzaSy-gemini-model-test-key', 'verified');
      await storeUserKey(userA._id, 'mistral', 'mistral-model-test-key', 'verified');

      // 17.1: OpenAI session with default Mistral model and no request model
      // Session has provider: 'openai', but schema defaulted model to 'mistral-large-latest'
      const openAiSessionWithMistralModel = await Session.create({
        userId: userA._id,
        agentName: 'OpenAI Session with Mistral Default',
        provider: 'openai',
        model: 'mistral-large-latest'
      });

      let capturedOpenAiPayload = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('api.openai.com')) {
          capturedOpenAiPayload = JSON.parse(opts.body);
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'OpenAI success with default model' }, finish_reason: 'stop' }],
              model: 'gpt-4o'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res17_1 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          sessionId: openAiSessionWithMistralModel._id.toString(),
          content: 'Test 17.1 prompt'
          // provider omitted: uses session.provider ('openai'); model omitted: must NOT send 'mistral-large-latest'
        })
      });
      const data17_1 = await res17_1.json();

      const ok17_1 =
        res17_1.status === 200 &&
        capturedOpenAiPayload !== null &&
        capturedOpenAiPayload.model === 'gpt-4o' && // Adapter default applied
        capturedOpenAiPayload.model !== 'mistral-large-latest';

      // 17.2: Gemini session with default Mistral model and no request model
      const geminiSessionWithMistralModel = await Session.create({
        userId: userA._id,
        agentName: 'Gemini Session with Mistral Default',
        provider: 'gemini',
        model: 'mistral-large-latest'
      });

      let capturedGeminiUrl = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('generativelanguage.googleapis.com')) {
          capturedGeminiUrl = url;
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Gemini success with default model' }] }, finishReason: 'STOP' }]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res17_2 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          sessionId: geminiSessionWithMistralModel._id.toString(),
          content: 'Test 17.2 prompt'
          // provider omitted: uses session.provider ('gemini'); model omitted: must NOT send 'mistral-large-latest'
        })
      });

      const ok17_2 =
        res17_2.status === 200 &&
        capturedGeminiUrl !== null &&
        capturedGeminiUrl.includes('gemini-1.5-pro:generateContent') && // Adapter default applied
        !capturedGeminiUrl.includes('mistral');

      // 17.3: Explicit provider switch with a previously selected provider's model
      // sessionA has provider: 'mistral', model: 'mistral-large-latest'.
      // Request explicitly selects provider: 'openai' without model.
      capturedOpenAiPayload = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('api.openai.com')) {
          capturedOpenAiPayload = JSON.parse(opts.body);
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Switched to OpenAI' }, finish_reason: 'stop' }],
              model: 'gpt-4o'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res17_3 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(), // previously mistral session
          content: 'Test 17.3 prompt',
          provider: 'openai' // explicit switch to openai, no model specified
        })
      });

      const ok17_3 =
        res17_3.status === 200 &&
        capturedOpenAiPayload !== null &&
        capturedOpenAiPayload.model === 'gpt-4o' &&
        capturedOpenAiPayload.model !== 'mistral-large-latest';

      // 17.4: Explicit compatible model selection
      capturedOpenAiPayload = null;
      const res17_4 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Test 17.4 prompt',
          provider: 'openai',
          model: 'gpt-4o-mini' // explicitly compatible model
        })
      });

      const ok17_4 =
        res17_4.status === 200 &&
        capturedOpenAiPayload !== null &&
        capturedOpenAiPayload.model === 'gpt-4o-mini';

      // 17.5: Explicit cross-provider model rejection
      // User explicitly supplies a Mistral model for OpenAI provider
      const countBefore17_5 = await Message.countDocuments({ sessionId: sessionA._id });
      let fetchCalled17_5 = false;
      globalThis.fetch = async (url, opts) => {
        fetchCalled17_5 = true;
        return originalFetch(url, opts);
      };

      const res17_5 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Test 17.5 cross-provider model rejection',
          provider: 'openai',
          model: 'mistral-large-latest' // Cross-provider model mismatch
        })
      });
      const data17_5 = await res17_5.json();
      const countAfter17_5 = await Message.countDocuments({ sessionId: sessionA._id });

      const ok17_5 =
        res17_5.status === 400 &&
        data17_5.error?.code === 'CONFIG_ERROR' &&
        !fetchCalled17_5 &&
        countBefore17_5 === countAfter17_5;

      const allFindings3Ok = ok17_1 && ok17_2 && ok17_3 && ok17_4 && ok17_5;

      recordTest(
        '17. Provider/Model consistency regression suite (Cross-provider models never sent; defaults applied correctly)',
        allFindings3Ok,
        `17.1(OpenAiSession)=${ok17_1}, 17.2(GeminiSession)=${ok17_2}, 17.3(ProviderSwitch)=${ok17_3}, 17.4(ExplicitModel)=${ok17_4}, 17.5(CrossModelRejection)=${ok17_5}`
      );
    } catch (err) {
      recordTest('17. Provider/Model consistency regression suite', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 18: Guard Error-Bubble Message Persistence Failure (B8)
    // -------------------------------------------------------------
    const originalMessageCreate = Message.create.bind(Message);
    try {
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          return new Response(
            JSON.stringify({ message: 'Invalid API key provided' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      Message.create = async (doc, ...rest) => {
        if (doc && doc.isError === true) {
          throw new Error('Simulated DB write failure for error bubble');
        }
        return originalMessageCreate(doc, ...rest);
      };

      const res18 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Test 18 guarded error bubble persistence',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const data18 = await res18.json();
      const ok18 =
        res18.status === 401 &&
        data18.error?.code === 'AUTH_FAILED' &&
        typeof data18.error?.message === 'string' &&
        data18.error.message.length > 0 &&
        data18.message === null;

      recordTest(
        '18. Error-bubble persistence failure does not mask upstream inference error (B8)',
        ok18,
        `Status=${res18.status}, Code=${data18.error?.code}, message=${String(data18.message)}`
      );
    } catch (err) {
      recordTest('18. Error-bubble persistence failure does not mask upstream inference error (B8)', false, err.message);
    } finally {
      Message.create = originalMessageCreate;
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 19: Pre-Persistence providerOptions Validation (S3)
    // -------------------------------------------------------------
    try {
      let fetchCalled19 = false;
      globalThis.fetch = async (url, opts) => {
        fetchCalled19 = true;
        return originalFetch(url, opts);
      };

      const countBefore19 = await Message.countDocuments({ sessionId: sessionA._id });
      const invalidPayloads = [
        {
          sessionId: sessionA._id.toString(),
          content: 'Test 19a security-sensitive key',
          provider: 'openai',
          model: 'gpt-4o',
          providerOptions: { openai: { apiKey: 'hack' } }
        },
        {
          sessionId: sessionA._id.toString(),
          content: 'Test 19b cross-provider namespace',
          provider: 'openai',
          model: 'gpt-4o',
          providerOptions: { mistral: { safe_prompt: true } }
        },
        {
          sessionId: sessionA._id.toString(),
          content: 'Test 19c unknown option',
          provider: 'openai',
          model: 'gpt-4o',
          providerOptions: { openai: { bogusOption: 1 } }
        }
      ];

      let allRejectedCleanly = true;
      for (const payload of invalidPayloads) {
        const res19 = await originalFetch(`${baseUrl}/api/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify(payload)
        });
        const data19 = await res19.json();
        if (res19.status !== 400 || data19.error?.code !== 'CONFIG_ERROR') {
          allRejectedCleanly = false;
        }
      }

      const countAfter19 = await Message.countDocuments({ sessionId: sessionA._id });
      const ok19 = allRejectedCleanly && !fetchCalled19 && countBefore19 === countAfter19;

      recordTest(
        '19. Pre-persistence providerOptions validation prevents orphaned messages (S3)',
        ok19,
        `allRejectedCleanly=${allRejectedCleanly}, fetchCalled=${fetchCalled19}, msgsBefore=${countBefore19}, msgsAfter=${countAfter19}`
      );
    } catch (err) {
      recordTest('19. Pre-persistence providerOptions validation (S3)', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 20: Chat Endpoint Rate Limiting & Bounded Map Eviction (S2)
    // -------------------------------------------------------------
    const { createChatRateLimiter, chatRateLimiter } = await import('../src/middleware/rateLimiter.js');
    try {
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

      let simTime = 500000;
      const unitChatLimiter = createChatRateLimiter({
        windowMs: 60000,
        maxRequests: 2,
        maxMapSize: 3,
        getTime: () => simTime
      });

      const u1 = new mongoose.Types.ObjectId();
      const u2 = new mongoose.Types.ObjectId();
      let u1Pass1 = false;
      let u1Pass2 = false;
      unitChatLimiter({ user: { _id: u1 } }, createMockRes(), () => { u1Pass1 = true; });
      unitChatLimiter({ user: { _id: u1 } }, createMockRes(), () => { u1Pass2 = true; });
      const u1Blocked = createMockRes();
      let u1Pass3 = false;
      unitChatLimiter({ user: { _id: u1 } }, u1Blocked, () => { u1Pass3 = true; });

      let u2Pass = false;
      unitChatLimiter({ user: { _id: u2 } }, createMockRes(), () => { u2Pass = true; });

      const unauthRes = createMockRes();
      let unauthPass = false;
      unitChatLimiter({ user: null }, unauthRes, () => { unauthPass = true; });

      // Exceed maxMapSize (3) across 5 distinct users
      for (let i = 0; i < 3; i++) {
        unitChatLimiter({ user: { _id: new mongoose.Types.ObjectId() } }, createMockRes(), () => {});
      }

      const unitOk =
        u1Pass1 &&
        u1Pass2 &&
        !u1Pass3 &&
        u1Blocked.statusCode === 429 &&
        u1Blocked.body?.error?.code === 'TOO_MANY_REQUESTS' &&
        parseInt(u1Blocked.headers['retry-after'], 10) >= 1 &&
        u2Pass &&
        !unauthPass &&
        unauthRes.statusCode === 401 &&
        unitChatLimiter.store.size <= 3;

      // Wire test: seed chatRateLimiter.store for userA and confirm 429 before fetch
      let fetchCalled20 = false;
      globalThis.fetch = async (url, opts) => {
        fetchCalled20 = true;
        return originalFetch(url, opts);
      };

      const now = Date.now();
      chatRateLimiter.store.set(userA._id.toString(), {
        lastRequestTime: now,
        timestamps: Array.from({ length: chatRateLimiter.maxRequests }, () => now)
      });

      const res20 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Test 20 rate limited chat message',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      const data20 = await res20.json();

      const wireOk =
        res20.status === 429 &&
        data20.error?.code === 'TOO_MANY_REQUESTS' &&
        parseInt(res20.headers.get('retry-after'), 10) >= 1 &&
        !fetchCalled20;

      recordTest(
        '20. Chat endpoint rate limiting & bounded Map eviction (S2)',
        unitOk && wireOk,
        `unitOk=${unitOk}, wireOk=${wireOk}, status=${res20.status}, storeSize=${unitChatLimiter.store.size}`
      );
    } catch (err) {
      recordTest('20. Chat endpoint rate limiting & bounded Map eviction (S2)', false, err.message);
    } finally {
      chatRateLimiter.reset();
      globalThis.fetch = originalFetch;
    }

    // -------------------------------------------------------------
    // Test 21: Bounded Chat History Window (B3)
    // -------------------------------------------------------------
    const {
      selectBoundedHistory,
      _setHistoryConfigForTesting,
      _resetHistoryConfigForTesting,
      _getInFlightSessionsForTesting,
      _clearInFlightSessionsForTesting
    } = await import('../src/controllers/chatController.js');

    let historyTestSession = null;
    try {
      // Unit tests for selectBoundedHistory
      const sampleMsgs = [
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2' },
        { role: 'user', content: 'u3' }
      ];

      const byCount = selectBoundedHistory(sampleMsgs, { maxMessages: 3, maxChars: 1000 });
      // Last 3 are [u2, a2, u3] -> starts with user
      const countOk =
        byCount.length === 3 &&
        byCount[0].content === 'u2' &&
        byCount[2].content === 'u3';

      const withOrphanAssistant = selectBoundedHistory(
        [
          { role: 'user', content: 'u1' },
          { role: 'assistant', content: 'a1' },
          { role: 'user', content: 'u2' }
        ],
        { maxMessages: 2, maxChars: 1000 }
      );
      // Last 2 are [a1, u2] -> drops leading orphaned assistant a1 -> [u2]
      const orphanDropOk =
        withOrphanAssistant.length === 1 &&
        withOrphanAssistant[0].role === 'user' &&
        withOrphanAssistant[0].content === 'u2';

      const byChars = selectBoundedHistory(
        [
          { role: 'user', content: '1234567890' },
          { role: 'assistant', content: '1234567890' },
          { role: 'user', content: 'newest-prompt-exceeds-budget-alone' }
        ],
        { maxMessages: 10, maxChars: 15 }
      );
      // Always keeps newest prompt even if > maxChars, stops before older ones
      const charsOk =
        byChars.length === 1 &&
        byChars[0].content === 'newest-prompt-exceeds-budget-alone';

      // Wire test against /api/chat/completions
      historyTestSession = await Session.create({
        userId: userA._id,
        agentName: 'TestChatBYOK_HistoryWindow',
        provider: 'mistral',
        model: 'mistral-large-latest'
      });

      const t0 = Date.now() - 10000;
      await Message.create([
        { sessionId: historyTestSession._id, role: 'user', content: 'Hist_U1', timestamp: new Date(t0 + 100), isError: false },
        { sessionId: historyTestSession._id, role: 'assistant', content: 'Hist_A1', timestamp: new Date(t0 + 200), isError: false },
        { sessionId: historyTestSession._id, role: 'assistant', content: 'Error: Hist_Err1', timestamp: new Date(t0 + 250), isError: true },
        { sessionId: historyTestSession._id, role: 'user', content: 'Hist_U2', timestamp: new Date(t0 + 300), isError: false },
        { sessionId: historyTestSession._id, role: 'assistant', content: 'Hist_A2', timestamp: new Date(t0 + 400), isError: false },
        { sessionId: historyTestSession._id, role: 'assistant', content: 'Error: Hist_Err2', timestamp: new Date(t0 + 450), isError: true },
        { sessionId: historyTestSession._id, role: 'user', content: 'Hist_U3', timestamp: new Date(t0 + 500), isError: false }
      ]);

      _setHistoryConfigForTesting({ maxMessages: 3, maxChars: 10000 });

      let capturedWireMessages = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          const parsed = JSON.parse(opts.body);
          capturedWireMessages = parsed.messages;
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Bounded history response' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res21 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: historyTestSession._id.toString(),
          content: 'Hist_Newest_U4',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const nonSystemMsgs = (capturedWireMessages || []).filter((m) => m.role !== 'system');
      const contents = nonSystemMsgs.map((m) => m.content);
      const wireOk =
        res21.status === 200 &&
        nonSystemMsgs.length <= 3 &&
        nonSystemMsgs[0]?.role === 'user' &&
        contents[contents.length - 1] === 'Hist_Newest_U4' &&
        !contents.some((c) => c.includes('Hist_Err')) &&
        !contents.includes('Hist_U1') &&
        !contents.includes('Hist_A1') &&
        !contents.includes('Hist_U2');

      recordTest(
        '21. Bounded chat history window caps messages/chars and excludes error bubbles (B3)',
        countOk && orphanDropOk && charsOk && wireOk,
        `countOk=${countOk}, orphanDropOk=${orphanDropOk}, charsOk=${charsOk}, wireOk=${wireOk}, sent=${JSON.stringify(contents)}`
      );
    } catch (err) {
      recordTest('21. Bounded chat history window (B3)', false, err.message);
    } finally {
      _resetHistoryConfigForTesting();
      globalThis.fetch = originalFetch;
      if (historyTestSession) {
        await Message.deleteMany({ sessionId: historyTestSession._id });
        await Session.findByIdAndDelete(historyTestSession._id);
      }
    }

    // -------------------------------------------------------------
    // Test 22: Per-Session Concurrency Lock (B4)
    // -------------------------------------------------------------
    let otherSessionA = null;
    try {
      otherSessionA = await Session.create({
        userId: userA._id,
        agentName: 'TestChatBYOK_ConcurrentOther',
        provider: 'mistral',
        model: 'mistral-large-latest'
      });

      let releaseBarrier = null;
      let notifyInFlight = null;
      const inFlightReached = new Promise((resolve) => { notifyInFlight = resolve; });
      const barrierPromise = new Promise((resolve) => { releaseBarrier = resolve; });

      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          const parsed = JSON.parse(opts.body);
          const lastText = parsed.messages?.[parsed.messages.length - 1]?.content || '';

          if (lastText === 'LockReq1') {
            notifyInFlight();
            await barrierPromise;
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: 'LockReq1 done' }, finish_reason: 'stop' }],
                model: 'mistral-large-latest'
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }

          if (lastText === 'LockErrorReq') {
            return new Response(
              JSON.stringify({ message: 'Upstream failure during lock test' }),
              { status: 401, headers: { 'Content-Type': 'application/json' } }
            );
          }

          return new Response(
            JSON.stringify({
              choices: [{ message: { content: `OK:${lastText}` }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const msgCountBeforeLock = await Message.countDocuments({ sessionId: sessionA._id });

      // Start Request 1 on sessionA (pauses at fetch barrier)
      const req1Promise = originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'LockReq1',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      await inFlightReached;
      const countWhileInFlight = await Message.countDocuments({ sessionId: sessionA._id });

      // Fire Request 2 on SAME sessionA while Request 1 is in flight -> 409 SESSION_IN_FLIGHT
      const res2Concurrent = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'LockReq2_Blocked',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      const data2Concurrent = await res2Concurrent.json();
      const countAfterBlocked = await Message.countDocuments({ sessionId: sessionA._id });

      // Fire Request 3 on DIFFERENT session (otherSessionA) -> 200 OK (no cross-session blocking)
      const res3OtherSession = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: otherSessionA._id.toString(),
          content: 'OtherSessionReq3',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      // Release Request 1
      releaseBarrier();
      const res1Final = await req1Promise;

      const lockClearedAfterSuccess = _getInFlightSessionsForTesting().size === 0;

      // Subsequent Request 4 on sessionA succeeds after lock release
      const res4AfterRelease = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'LockReq4_AfterRelease',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      // Request 5 triggers upstream error -> lock still releases in finally
      const res5Error = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'LockErrorReq',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const lockClearedAfterError = _getInFlightSessionsForTesting().size === 0;

      const lockOk =
        countWhileInFlight === msgCountBeforeLock + 1 &&
        res2Concurrent.status === 409 &&
        data2Concurrent.error?.code === 'SESSION_IN_FLIGHT' &&
        countAfterBlocked === countWhileInFlight &&
        res3OtherSession.status === 200 &&
        res1Final.status === 200 &&
        lockClearedAfterSuccess &&
        res4AfterRelease.status === 200 &&
        res5Error.status === 401 &&
        lockClearedAfterError;

      recordTest(
        '22. Per-session concurrency lock prevents overlapping sends and always releases (B4)',
        lockOk,
        `req2=${res2Concurrent.status}/${data2Concurrent.error?.code}, other=${res3OtherSession.status}, req1=${res1Final.status}, req4=${res4AfterRelease.status}, req5=${res5Error.status}, sizeAfterErr=${_getInFlightSessionsForTesting().size}`
      );
    } catch (err) {
      recordTest('22. Per-session concurrency lock (B4)', false, err.message);
    } finally {
      _clearInFlightSessionsForTesting();
      globalThis.fetch = originalFetch;
      if (otherSessionA) {
        await Message.deleteMany({ sessionId: otherSessionA._id });
        await Session.findByIdAndDelete(otherSessionA._id);
      }
    }

    // -------------------------------------------------------------
    // Test 23: Attached Dataset Summary Injected into System Prompt (Phase 6A)
    // -------------------------------------------------------------
    let datasetChatSession = null;
    try {
      datasetChatSession = await Session.create({
        userId: userA._id,
        agentName: 'TestChatBYOK_DatasetContext',
        provider: 'mistral',
        model: 'mistral-large-latest',
        datasetSummary: 'File: revenue.csv (CSV)\nShape: 2 rows x 2 columns\nColumns:\n- region (string, nulls=0)\n- amount (number, nulls=0) [min=100, max=250, mean=175]'
      });

      let capturedSystemMsg = null;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          const parsed = JSON.parse(opts.body);
          capturedSystemMsg = parsed.messages?.find((m) => m.role === 'system')?.content || '';
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Dataset mean amount is 175.' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res23 = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: datasetChatSession._id.toString(),
          content: 'What is the mean amount?',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });

      const ok23 =
        res23.status === 200 &&
        typeof capturedSystemMsg === 'string' &&
        capturedSystemMsg.includes('[ATTACHED DATASET CONTEXT') &&
        capturedSystemMsg.includes('<dataset_summary>') &&
        capturedSystemMsg.includes('File: revenue.csv (CSV)') &&
        capturedSystemMsg.includes('mean=175');

      recordTest(
        '23. Attached datasetSummary injected into outbound system prompt with untrusted-data framing (Phase 6A)',
        ok23,
        `status=${res23.status}, hasContext=${Boolean(capturedSystemMsg?.includes('<dataset_summary>'))}`
      );
    } catch (err) {
      recordTest('23. Attached datasetSummary injected into outbound system prompt (Phase 6A)', false, err.message);
    } finally {
      globalThis.fetch = originalFetch;
      if (datasetChatSession) {
        await Message.deleteMany({ sessionId: datasetChatSession._id });
        await Session.findByIdAndDelete(datasetChatSession._id);
      }
    }

    // -------------------------------------------------------------
    // Test 24: Bounded Agent Tool Execution Loop & Attachment Persistence (Phase 6C)
    // -------------------------------------------------------------
    let toolSession = null;
    const {
      PNG_MAGIC,
      _setSandboxProviderForTesting,
      _resetSandboxProviderForTesting
    } = await import('../src/services/sandboxRunner.js');
    const { MAX_TOOL_ITERATIONS } = await import('../src/controllers/chatController.js');
    const { deleteSessionDatasetDir } = await import('../src/services/datasetStorage.js');
    try {
      toolSession = await Session.create({
        userId: userA._id,
        agentName: 'TestChatBYOK_ToolLoop',
        provider: 'mistral',
        model: 'mistral-large-latest'
      });

      const validPng = Buffer.concat([PNG_MAGIC, Buffer.from('tool-loop-chart')]);

      // 24a: Multi-turn tool execution + artifact attachment persistence
      let sandboxCalls24a = 0;
      _setSandboxProviderForTesting({
        async run({ code }) {
          sandboxCalls24a++;
          return {
            stdout: `42 (${code.trim()})\n`,
            stderr: '',
            exitCode: 0,
            timedOut: false,
            durationMs: 12,
            rawArtifacts: [{ buffer: validPng }]
          };
        }
      });

      let mistralTurn24a = 0;
      let sawObservation24a = false;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          mistralTurn24a++;
          const parsed = JSON.parse(opts.body);
          if (mistralTurn24a === 1) {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: '```python-exec\nprint(42)\n```' }, finish_reason: 'stop' }],
                model: 'mistral-large-latest'
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          const lastMsg = parsed.messages?.[parsed.messages.length - 1]?.content || '';
          sawObservation24a = lastMsg.includes('[SANDBOX EXECUTION RESULT') && lastMsg.includes('42 (print(42))');
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Computed answer: 42' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res24a = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: toolSession._id.toString(),
          content: 'Compute answer and plot chart',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      const data24a = await res24a.json();
      const persisted24a = await Message.findById(data24a.id || data24a._id);

      const ok24a =
        res24a.status === 200 &&
        sandboxCalls24a === 1 &&
        mistralTurn24a === 2 &&
        sawObservation24a &&
        data24a.content === 'Computed answer: 42' &&
        Array.isArray(data24a.attachments) &&
        data24a.attachments.length === 1 &&
        data24a.attachments[0].startsWith(`/api/sessions/${toolSession._id}/artifacts/`) &&
        persisted24a?.attachments?.length === 1;

      // 24b: Max-iteration cap (sandbox invoked at most MAX_TOOL_ITERATIONS = 3 times)
      let sandboxCalls24b = 0;
      _setSandboxProviderForTesting({
        async run() {
          sandboxCalls24b++;
          return {
            stdout: 'loop\n',
            stderr: '',
            exitCode: 0,
            timedOut: false,
            durationMs: 5,
            rawArtifacts: []
          };
        }
      });

      let mistralTurn24b = 0;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          mistralTurn24b++;
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '```python-exec\nprint("again")\n```' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res24b = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: toolSession._id.toString(),
          content: 'Loop bounded test',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      const ok24b =
        res24b.status === 200 &&
        sandboxCalls24b === MAX_TOOL_ITERATIONS &&
        mistralTurn24b === MAX_TOOL_ITERATIONS + 1;

      // 24c: Graceful fallback when sandbox is unavailable (503 SANDBOX_UNAVAILABLE)
      _setSandboxProviderForTesting({
        async run() {
          const err = new Error('Docker daemon offline');
          err.status = 503;
          err.code = 'SANDBOX_UNAVAILABLE';
          throw err;
        }
      });

      let mistralTurn24c = 0;
      let sawUnavailableObs = false;
      globalThis.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('mistral.ai')) {
          mistralTurn24c++;
          const parsed = JSON.parse(opts.body);
          if (mistralTurn24c === 1) {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: '```python-exec\nprint(1)\n```' }, finish_reason: 'stop' }],
                model: 'mistral-large-latest'
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          const lastMsg = parsed.messages?.[parsed.messages.length - 1]?.content || '';
          sawUnavailableObs = lastMsg.includes('Execution unavailable: Docker daemon offline');
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Answered directly without sandbox.' }, finish_reason: 'stop' }],
              model: 'mistral-large-latest'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(url, opts);
      };

      const res24c = await originalFetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          sessionId: toolSession._id.toString(),
          content: 'Fallback when sandbox unavailable',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      const data24c = await res24c.json();
      const ok24c =
        res24c.status === 200 &&
        sawUnavailableObs &&
        data24c.content === 'Answered directly without sandbox.';

      recordTest(
        '24. Bounded agent tool loop executes python-exec, caps iterations, and persists attachments (Phase 6C)',
        ok24a && ok24b && ok24c,
        `24a=${ok24a}, 24b=${ok24b} (sb=${sandboxCalls24b}/turns=${mistralTurn24b}), 24c=${ok24c}`
      );
    } catch (err) {
      recordTest('24. Bounded agent tool loop (Phase 6C)', false, err.message);
    } finally {
      _resetSandboxProviderForTesting();
      globalThis.fetch = originalFetch;
      if (toolSession) {
        await deleteSessionDatasetDir({ userId: userA._id.toString(), sessionId: toolSession._id.toString() }).catch(() => {});
        await Message.deleteMany({ sessionId: toolSession._id });
        await Session.findByIdAndDelete(toolSession._id);
      }
    }

  } finally {
    // -------------------------------------------------------------
    // Teardown & Database Hygiene
    // -------------------------------------------------------------
    globalThis.fetch = originalFetch;

    if (userA && userB) {
      await User.deleteMany({ _id: { $in: [userA._id, userB._id] } });
      await Session.deleteMany({ userId: { $in: [userA._id, userB._id] } });
      if (sessionA && sessionB) {
        await Message.deleteMany({ sessionId: { $in: [sessionA._id, sessionB._id] } });
      }
      await ApiKey.deleteMany({ userId: { $in: [userA._id, userB._id] } });
    }

    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }

  console.log('='.repeat(70));
  console.log(`CHAT BYOK TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  if (failed > 0) {
    process.exit(1);
  }
}

runChatByokTestSuite().catch((err) => {
  console.error('Unhandled test suite error:', err);
  process.exit(1);
});
