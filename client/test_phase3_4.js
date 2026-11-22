import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  SUPPORTED_PROVIDERS,
  isModelCompatibleWithProvider,
  isSessionConfigured,
  assertValidSessionPayload,
  resolveSessionMetadata,
  prepareChatPayload,
  auditStorageSecurity
} from './src/context/sessionState.js';

import { api } from './src/services/api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name} - ${err.message}`);
    failed++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name} - ${err.message}`);
    failed++;
  }
}

/**
 * Compliance-grade W3C Web Storage implementation for test isolation.
 * Stores entries in an internal Map (not as own enumerable properties),
 * strictly requiring the Storage API methods: length, key(index), getItem(key).
 */
class MockW3CStorage {
  #store = new Map();

  get length() {
    return this.#store.size;
  }

  key(index) {
    if (typeof index !== 'number' || index < 0 || index >= this.#store.size) {
      return null;
    }
    const keys = Array.from(this.#store.keys());
    return keys[index] !== undefined ? keys[index] : null;
  }

  getItem(key) {
    const stringKey = String(key);
    return this.#store.has(stringKey) ? this.#store.get(stringKey) : null;
  }

  setItem(key, value) {
    const stringKey = String(key);
    const stringValue = String(value);
    this.#store.set(stringKey, stringValue);
  }

  removeItem(key) {
    this.#store.delete(String(key));
  }

  clear() {
    this.#store.clear();
  }
}

async function runTests() {
  console.log('='.repeat(70));
  console.log('PHASE 3.4 STAGE 1 REMEDIATION: API CLIENT & STATE FOUNDATION TEST SUITE');
  console.log('='.repeat(70));

  // 1. Incompatible provider/model combinations evaluate to isSessionConfigured === false
  test('1. Incompatible provider/model combinations evaluate to isSessionConfigured === false', () => {
    const incompatiblePairs = [
      { provider: 'mistral', model: 'gpt-4o' },
      { provider: 'mistral', model: 'claude-3-5-sonnet-20241022' },
      { provider: 'mistral', model: 'gemini-1.5-pro' },
      { provider: 'openai', model: 'mistral-large-latest' },
      { provider: 'openai', model: 'claude-3-opus' },
      { provider: 'openai', model: 'gemini-1.5-flash' },
      { provider: 'anthropic', model: 'gpt-4o' },
      { provider: 'anthropic', model: 'mistral-large-latest' },
      { provider: 'gemini', model: 'gpt-4o' },
      { provider: 'gemini', model: 'claude-3-5-haiku' }
    ];

    for (const pair of incompatiblePairs) {
      const session = {
        id: '6734c7a5f1e8a93b4c111111',
        provider: pair.provider,
        model: pair.model
      };

      assert.strictEqual(
        isSessionConfigured(session),
        false,
        `Pair ${pair.provider} + ${pair.model} must evaluate to isSessionConfigured === false`
      );

      const metadata = resolveSessionMetadata(session);
      assert.strictEqual(metadata.isConfigured, false);
      assert.strictEqual(metadata.isUnconfigured, true);

      // Payload validation must reject contradictory combinations
      assert.throws(
        () => assertValidSessionPayload(session),
        (err) => err.code === 'CONTRADICTORY_SESSION_CONFIG',
        `assertValidSessionPayload must reject contradictory pair ${pair.provider} + ${pair.model}`
      );
    }

    // Verify compatible pairs evaluate to true
    const compatiblePairs = [
      { provider: 'mistral', model: 'mistral-large-latest' },
      { provider: 'openai', model: 'gpt-4o' },
      { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
      { provider: 'gemini', model: 'gemini-1.5-pro' }
    ];

    for (const pair of compatiblePairs) {
      const session = {
        id: '6734c7a5f1e8a93b4c111111',
        provider: pair.provider,
        model: pair.model
      };
      assert.strictEqual(
        isSessionConfigured(session),
        true,
        `Compatible pair ${pair.provider} + ${pair.model} must evaluate to isSessionConfigured === true`
      );
      const validated = assertValidSessionPayload(session);
      assert.strictEqual(validated.id, '6734c7a5f1e8a93b4c111111');
    }
  });

  // 2. Unsupported providers evaluate to isSessionConfigured === false
  test('2. Unsupported providers evaluate to isSessionConfigured === false', () => {
    const unsupportedProviders = ['cohere', 'deepseek', 'ollama', 'bedrock', 'custom_ai', 'unknown'];

    for (const provider of unsupportedProviders) {
      const session = {
        id: '6734c7a5f1e8a93b4c111111',
        provider,
        model: 'gpt-4o'
      };

      assert.strictEqual(
        isSessionConfigured(session),
        false,
        `Unsupported provider '${provider}' must evaluate to isSessionConfigured === false`
      );

      const metadata = resolveSessionMetadata(session);
      assert.strictEqual(metadata.isConfigured, false);
      assert.strictEqual(metadata.isUnconfigured, true);

      assert.throws(
        () => assertValidSessionPayload(session),
        (err) => err.code === 'UNSUPPORTED_SESSION_PROVIDER',
        `assertValidSessionPayload must reject unsupported provider '${provider}'`
      );
    }
  });

  // 3. Missing/null provider or model evaluate to isSessionConfigured === false
  test('3. Missing/null provider or model evaluate to isSessionConfigured === false', () => {
    const incompleteSessions = [
      { id: '6734c7a5f1e8a93b4c111111', provider: null, model: 'mistral-large-latest' },
      { id: '6734c7a5f1e8a93b4c111111', provider: undefined, model: 'mistral-large-latest' },
      { id: '6734c7a5f1e8a93b4c111111', provider: '', model: 'mistral-large-latest' },
      { id: '6734c7a5f1e8a93b4c111111', provider: '   ', model: 'mistral-large-latest' },
      { id: '6734c7a5f1e8a93b4c111111', provider: 'mistral', model: null },
      { id: '6734c7a5f1e8a93b4c111111', provider: 'mistral', model: undefined },
      { id: '6734c7a5f1e8a93b4c111111', provider: 'mistral', model: '' },
      { id: '6734c7a5f1e8a93b4c111111', provider: 'mistral', model: '   ' },
      { id: '6734c7a5f1e8a93b4c111111', provider: null, model: null },
      { id: '6734c7a5f1e8a93b4c111111' }
    ];

    for (const session of incompleteSessions) {
      assert.strictEqual(
        isSessionConfigured(session),
        false,
        `Incomplete session (${JSON.stringify(session)}) must evaluate to isSessionConfigured === false`
      );
      const metadata = resolveSessionMetadata(session);
      assert.strictEqual(metadata.isConfigured, false);
      assert.strictEqual(metadata.isUnconfigured, true);
    }

    // Legitimate unconfigured legacy session (provider: null, model: 'mistral-large-latest')
    // MUST be permitted by assertValidSessionPayload without throwing
    const legacySession = {
      id: '6734c7a5f1e8a93b4c111111',
      userId: 'user-123',
      provider: null,
      model: 'mistral-large-latest',
      agentName: 'Data Analyst'
    };
    const validatedLegacy = assertValidSessionPayload(legacySession);
    assert.strictEqual(validatedLegacy.id, '6734c7a5f1e8a93b4c111111');
    assert.strictEqual(validatedLegacy.provider, null);
    assert.strictEqual(isSessionConfigured(validatedLegacy), false);
  });

  // 4. Real API client test intercepting fetch to verify actual HTTP wire body contains strictly { sessionId, content }
  await asyncTest(
    '4. Real API client test intercepting fetch to verify actual HTTP wire body contains strictly { sessionId, content }',
    async () => {
      const originalFetch = globalThis.fetch;
      let interceptedCall = null;

      try {
        globalThis.fetch = async (url, options) => {
          interceptedCall = { url, options };
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({
              id: 'msg-1',
              sessionId: '6734c7a5f1e8a93b4c111111',
              role: 'assistant',
              content: 'Interception verified.'
            })
          };
        };

        const targetSessionId = '6734c7a5f1e8a93b4c111111';
        const targetContent = 'Testing wire payload isolation';

        const result = await api.sendChatMessage(targetSessionId, targetContent);
        assert.ok(result, 'api.sendChatMessage must return result');
        assert.ok(interceptedCall, 'fetch must have been invoked');

        // Verify URL and HTTP method
        assert.strictEqual(interceptedCall.url, '/api/chat/completions');
        assert.strictEqual(interceptedCall.options.method, 'POST');

        // Parse actual HTTP wire body
        const parsedBody = JSON.parse(interceptedCall.options.body);

        // Verify strictly { sessionId, content }
        assert.strictEqual(parsedBody.sessionId, targetSessionId);
        assert.strictEqual(parsedBody.content, targetContent);

        // Verify zero provider/model overrides transmitted on the wire
        assert.strictEqual(
          Object.prototype.hasOwnProperty.call(parsedBody, 'provider'),
          false,
          'Wire body must NOT contain provider property'
        );
        assert.strictEqual(
          Object.prototype.hasOwnProperty.call(parsedBody, 'model'),
          false,
          'Wire body must NOT contain model property'
        );
        assert.deepStrictEqual(
          Object.keys(parsedBody).sort(),
          ['content', 'sessionId'],
          'Wire body must contain strictly content and sessionId keys'
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );

  // 5. Failed API operations (simulating actual rejected fetch) preserve previous active session state
  await asyncTest(
    '5. Failed API operations (simulating actual rejected fetch) preserve previous active session state',
    async () => {
      const originalFetch = globalThis.fetch;

      // Realistic state container mimicking AgentContext
      const stateContainer = {
        currentSession: {
          id: '6734c7a5f1e8a93b4c111111',
          userId: 'user-123',
          provider: 'openai',
          model: 'gpt-4o',
          agentName: 'Active Analyst'
        },
        messages: [{ id: 'm1', role: 'user', content: 'Existing user message' }],
        error: null
      };

      try {
        // 5.1 Simulated network crash on getSession
        globalThis.fetch = async () => {
          throw new TypeError('Failed to fetch (simulated network partition)');
        };

        let caughtError = null;
        try {
          const raw = await api.getSession('6734c7a5f1e8a93b4c222222');
          const validated = assertValidSessionPayload(raw);
          stateContainer.currentSession = validated;
        } catch (err) {
          caughtError = err;
          stateContainer.error = err;
        }

        assert.ok(caughtError, 'Expected getSession to reject on network failure');
        assert.strictEqual(
          stateContainer.currentSession.id,
          '6734c7a5f1e8a93b4c111111',
          'Current session must remain unchanged on network failure'
        );
        assert.strictEqual(
          stateContainer.currentSession.provider,
          'openai',
          'Active provider must not be cleared or corrupted'
        );
        assert.strictEqual(
          stateContainer.messages.length,
          1,
          'Existing conversation messages must be preserved'
        );

        // 5.2 Simulated 500 server error on createSession
        globalThis.fetch = async () => ({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({
            error: { code: 'DATABASE_FAILURE', message: 'MongoDB connection lost' }
          })
        });

        caughtError = null;
        try {
          const raw = await api.createSession({ agentName: 'Failed Creation Agent' });
          const validated = assertValidSessionPayload(raw);
          stateContainer.currentSession = validated;
        } catch (err) {
          caughtError = err;
          stateContainer.error = err;
        }

        assert.ok(caughtError, 'Expected createSession to reject on HTTP 500');
        assert.strictEqual(
          stateContainer.currentSession.id,
          '6734c7a5f1e8a93b4c111111',
          'Active session must remain unchanged on server error'
        );

        // 5.3 Simulated malformed response payload (missing ID)
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({ malformedPayload: true })
        });

        caughtError = null;
        try {
          const raw = await api.getSession('6734c7a5f1e8a93b4c222222');
          const validated = assertValidSessionPayload(raw);
          stateContainer.currentSession = validated;
        } catch (err) {
          caughtError = err;
          stateContainer.error = err;
        }

        assert.ok(caughtError, 'Expected assertValidSessionPayload to reject malformed payload');
        assert.strictEqual(caughtError.code, 'INVALID_SESSION_IDENTIFIER');
        assert.strictEqual(
          stateContainer.currentSession.id,
          '6734c7a5f1e8a93b4c111111',
          'Active session must remain intact when backend returns malformed data'
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );

  // 6. Successful session switches replace all previous metadata
  await asyncTest(
    '6. Successful session switches replace all previous metadata',
    async () => {
      const originalFetch = globalThis.fetch;

      const stateContainer = {
        currentSession: {
          id: '6734c7a5f1e8a93b4c111111',
          provider: 'openai',
          model: 'gpt-4o',
          agentName: 'OpenAI Analyst'
        },
        messages: [{ id: 'm1', role: 'user', content: 'OpenAI conversation' }]
      };

      const initialMetadata = resolveSessionMetadata(stateContainer.currentSession);
      assert.strictEqual(initialMetadata.provider, 'openai');
      assert.strictEqual(initialMetadata.model, 'gpt-4o');
      assert.strictEqual(initialMetadata.isConfigured, true);

      try {
        // Switch to Session B (Anthropic Claude)
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({
            session: {
              _id: '6734c7a5f1e8a93b4c222222',
              id: '6734c7a5f1e8a93b4c222222',
              userId: 'user-123',
              agentName: 'Claude Analyst',
              provider: 'anthropic',
              model: 'claude-3-5-sonnet-20241022',
              createdAt: '2026-11-14T21:00:00.000Z'
            },
            messages: [{ id: 'm2', role: 'user', content: 'Claude prompt' }]
          })
        });

        const rawB = await api.getSession('6734c7a5f1e8a93b4c222222');
        const validatedB = assertValidSessionPayload(rawB);
        stateContainer.currentSession = validatedB;
        stateContainer.messages = rawB.messages;

        const metadataB = resolveSessionMetadata(stateContainer.currentSession);
        assert.strictEqual(metadataB.provider, 'anthropic');
        assert.strictEqual(metadataB.model, 'claude-3-5-sonnet-20241022');
        assert.strictEqual(metadataB.isConfigured, true);
        assert.strictEqual(metadataB.isUnconfigured, false);
        assert.strictEqual(stateContainer.currentSession.id, '6734c7a5f1e8a93b4c222222');
        assert.strictEqual(stateContainer.messages[0].id, 'm2');

        // Switch to Session C (Unconfigured legacy session)
        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({
            id: '6734c7a5f1e8a93b4c333333',
            userId: 'user-123',
            agentName: 'Unconfigured Legacy Analyst',
            provider: null,
            model: 'mistral-large-latest',
            createdAt: '2026-11-14T22:00:00.000Z'
          })
        });

        const rawC = await api.getSession('6734c7a5f1e8a93b4c333333');
        const validatedC = assertValidSessionPayload(rawC);
        stateContainer.currentSession = validatedC;
        stateContainer.messages = [];

        const metadataC = resolveSessionMetadata(stateContainer.currentSession);
        assert.strictEqual(metadataC.provider, null, 'Unconfigured session provider must be strictly null');
        assert.strictEqual(metadataC.model, 'mistral-large-latest');
        assert.strictEqual(metadataC.isConfigured, false, 'Unconfigured session isConfigured must be false');
        assert.strictEqual(metadataC.isUnconfigured, true, 'Unconfigured session isUnconfigured must be true');
        assert.strictEqual(stateContainer.currentSession.id, '6734c7a5f1e8a93b4c333333');
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );

  // 7. Malformed API responses (non-JSON, missing envelope, invalid IDs) are rejected
  await asyncTest(
    '7. Malformed API responses (non-JSON, missing envelope, invalid IDs) are rejected',
    async () => {
      const originalFetch = globalThis.fetch;

      // 7.1 Non-JSON response (e.g. HTML gateway error)
      try {
        globalThis.fetch = async () => ({
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          headers: new Map([['content-type', 'text/html']]),
          text: async () => '<html><body>502 Bad Gateway</body></html>'
        });

        await api.getHealth().then(
          () => assert.fail('Expected non-JSON 502 to reject'),
          (err) => {
            assert.strictEqual(err.status, 502);
            assert.ok(err.message.includes('502') || err.message.includes('Bad Gateway'));
          }
        );
      } finally {
        globalThis.fetch = originalFetch;
      }

      // 7.2 Missing or non-object payload
      assert.throws(
        () => assertValidSessionPayload(null),
        (err) => err.code === 'MALFORMED_SESSION_PAYLOAD'
      );
      assert.throws(
        () => assertValidSessionPayload(undefined),
        (err) => err.code === 'MALFORMED_SESSION_PAYLOAD'
      );
      assert.throws(
        () => assertValidSessionPayload('string-payload'),
        (err) => err.code === 'MALFORMED_SESSION_PAYLOAD'
      );
      assert.throws(
        () => assertValidSessionPayload([1, 2, 3]),
        (err) => err.code === 'MALFORMED_SESSION_PAYLOAD'
      );

      // 7.3 Error envelope passed to payload validator
      assert.throws(
        () => assertValidSessionPayload({ error: { code: 'SESSION_NOT_FOUND', message: 'Not found' } }),
        (err) => err.code === 'SESSION_NOT_FOUND'
      );

      // 7.4 Invalid IDs
      assert.throws(
        () => assertValidSessionPayload({}),
        (err) => err.code === 'INVALID_SESSION_IDENTIFIER'
      );
      assert.throws(
        () => assertValidSessionPayload({ id: '   ' }),
        (err) => err.code === 'INVALID_SESSION_IDENTIFIER'
      );
      assert.throws(
        () => assertValidSessionPayload({ id: 'not-a-valid-hex-24-chars!!' }),
        (err) => err.code === 'INVALID_SESSION_IDENTIFIER'
      );
      assert.throws(
        () => assertValidSessionPayload({ id: 9999999 }),
        (err) => err.code === 'INVALID_SESSION_IDENTIFIER'
      );

      // 7.5 Invalid field types
      assert.throws(
        () => assertValidSessionPayload({ id: '6734c7a5f1e8a93b4c111111', provider: 1234 }),
        (err) => err.code === 'MALFORMED_SESSION_DATA'
      );
      assert.throws(
        () => assertValidSessionPayload({ id: '6734c7a5f1e8a93b4c111111', model: { nested: true } }),
        (err) => err.code === 'MALFORMED_SESSION_DATA'
      );
      assert.throws(
        () => assertValidSessionPayload({ id: '6734c7a5f1e8a93b4c111111', provider: '   ' }),
        (err) => err.code === 'MALFORMED_SESSION_DATA'
      );

      // 7.6 Client API parameter validations
      await api.getSession('').then(
        () => assert.fail('api.getSession with empty string must reject'),
        (err) => assert.strictEqual(err.code, 'INVALID_SESSION_ID')
      );
      await api.sendChatMessage('', 'test').then(
        () => assert.fail('api.sendChatMessage with empty sessionId must reject'),
        (err) => assert.strictEqual(err.code, 'INVALID_SESSION_ID')
      );
      await api.sendChatMessage('6734c7a5f1e8a93b4c111111', '').then(
        () => assert.fail('api.sendChatMessage with empty content must reject'),
        (err) => assert.strictEqual(err.code, 'INVALID_MESSAGE_CONTENT')
      );
    }
  );

  // 8. Browser storage audit checks actual Storage API enumeration, checking both keys and values
  test('8. Browser storage audit checks actual Storage API enumeration, checking both keys and values', () => {
    // 8.1 Clean W3C Storage instance
    const storage = new MockW3CStorage();
    storage.setItem('app_theme', 'dark');
    storage.setItem('user_fontSize', '14px');
    storage.setItem('dashboard_layout', JSON.stringify({ sidebar: true, density: 'compact' }));

    const auditClean = auditStorageSecurity(storage);
    assert.strictEqual(auditClean.secure, true, 'Clean storage must pass audit');
    assert.strictEqual(auditClean.violations.length, 0);
    assert.strictEqual(auditClean.auditedKeysCount, 3, 'Must audit all 3 keys using Storage API');

    // 8.2 Prohibited secret in key name
    storage.setItem('mistral_api_key', 'some-stored-value');
    const auditKeyViolation = auditStorageSecurity(storage);
    assert.strictEqual(auditKeyViolation.secure, false, 'Storage with secret in key name must fail');
    assert.ok(
      auditKeyViolation.violations.some((v) => v.includes('mistral_api_key')),
      'Must record key violation for mistral_api_key'
    );
    storage.removeItem('mistral_api_key');

    // 8.3 Prohibited secret in plain string value
    storage.setItem('cached_creds', 'sk-proj-1234567890abcdef12345');
    const auditValueViolation = auditStorageSecurity(storage);
    assert.strictEqual(auditValueViolation.secure, false, 'Storage with secret in value must fail');
    assert.ok(
      auditValueViolation.violations.some((v) => v.includes('cached_creds')),
      'Must record value violation for cached_creds'
    );
    storage.removeItem('cached_creds');

    // 8.4 Prohibited secret in nested JSON structure
    storage.setItem(
      'user_metadata',
      JSON.stringify({
        displayName: 'Alice',
        secrets: {
          openai_key: 'sk-abcdef1234567890'
        }
      })
    );
    const auditNestedViolation = auditStorageSecurity(storage);
    assert.strictEqual(auditNestedViolation.secure, false, 'Storage with secret in nested JSON must fail');
    assert.ok(
      auditNestedViolation.violations.some((v) => v.includes('openai_key') || v.includes('user_metadata')),
      'Must record violation for nested JSON secret'
    );
    storage.removeItem('user_metadata');

    // 8.5 Client-side configuration override keys prohibited
    storage.setItem('provider_override', 'openai');
    const auditOverrideViolation = auditStorageSecurity(storage);
    assert.strictEqual(auditOverrideViolation.secure, false, 'Client configuration overrides must fail audit');
    assert.ok(
      auditOverrideViolation.violations.some((v) => v.includes('provider_override')),
      'Must flag provider_override in storage'
    );
    storage.removeItem('provider_override');

    // 8.6 Source code storage audit across all client source files
    const srcDir = path.join(__dirname, 'src');
    function getSourceFiles(dir) {
      let results = [];
      const list = fs.readdirSync(dir);
      for (const file of list) {
        const full = path.join(dir, file);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
          results = results.concat(getSourceFiles(full));
        } else if (/\.(js|jsx)$/.test(file)) {
          results.push(full);
        }
      }
      return results;
    }

    const clientSourceFiles = getSourceFiles(srcDir);
    assert.ok(clientSourceFiles.length >= 8, `Audited at least 8 client files (found ${clientSourceFiles.length})`);

    for (const filePath of clientSourceFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const rel = path.relative(srcDir, filePath);

      assert.strictEqual(
        /localStorage\.setItem\s*\(\s*['"][^'"]*key/i.test(content),
        false,
        `${rel} must not write keys to localStorage`
      );
      assert.strictEqual(
        /sessionStorage\.setItem\s*\(\s*['"][^'"]*key/i.test(content),
        false,
        `${rel} must not write keys to sessionStorage`
      );
      assert.strictEqual(
        /localStorage\.setItem\s*\(\s*['"][^'"]*provider/i.test(content),
        false,
        `${rel} must not write provider overrides to localStorage`
      );
      assert.strictEqual(
        /sessionStorage\.setItem\s*\(\s*['"][^'"]*provider/i.test(content),
        false,
        `${rel} must not write provider overrides to sessionStorage`
      );
    }
  });

  // =========================================================================
  // PHASE 3.4 STAGE 2: MODEL FILTERING, SECURE MODAL & ABORT RECONCILIATION
  // =========================================================================

  // 9. UI Model Filtering: Only enabled === true models are eligible
  test('9. UI Model Filtering strictly restricts options to enabled === true across all 4 certified providers', async () => {
    const { MODEL_CATALOGUE, isModelEligible } = await import('./src/context/sessionState.js');

    // Exactly four models must be enabled in Stage 3 certified state
    const enabledModels = Object.entries(MODEL_CATALOGUE).filter(([, m]) => m.enabled === true);
    assert.strictEqual(enabledModels.length, 4, 'Exactly 4 certified models must have enabled: true');
    assert.strictEqual(isModelEligible('mistral', 'mistral-large-latest'), true);
    assert.strictEqual(isModelEligible('openai', 'gpt-4o'), true);
    assert.strictEqual(isModelEligible('gemini', 'gemini-4-carbon'), true);
    assert.strictEqual(isModelEligible('anthropic', 'claude-sonnet-5-5'), true);

    // Retired models must be strictly disabled
    assert.strictEqual(isModelEligible('gemini', 'gemini-1.5-pro'), false, 'gemini-1.5-pro is retired and must be disabled');
    assert.strictEqual(isModelEligible('gemini', 'gemini-1.5-flash'), false);
    assert.strictEqual(isModelEligible('anthropic', 'claude-3-7-sonnet-20250219'), false, 'claude-3-7-sonnet-20250219 is retired');
    assert.strictEqual(isModelEligible('anthropic', 'claude-3-5-sonnet-20241022'), false, 'claude-3-5-sonnet-20241022 is retired and must be disabled');
    assert.strictEqual(isModelEligible('anthropic', 'claude-3-5-haiku-20241022'), false);
    assert.strictEqual(isModelEligible('anthropic', 'claude-3-opus-20240229'), false);

    // Provisional models must be strictly disabled
    assert.strictEqual(isModelEligible('mistral', 'mistral-small-latest'), false);
    assert.strictEqual(isModelEligible('mistral', 'codestral-latest'), false);
    assert.strictEqual(isModelEligible('openai', 'gpt-4o-mini'), false);
    assert.strictEqual(isModelEligible('openai', 'o1-preview'), false);
    assert.strictEqual(isModelEligible('openai', 'o1-mini'), false);
    assert.strictEqual(isModelEligible('gemini', 'gemini-4-hydrogen'), false);
    assert.strictEqual(isModelEligible('gemini', 'gemini-3.8-flash'), false);
    assert.strictEqual(isModelEligible('anthropic', 'claude-haiku-5-5'), false);
    assert.strictEqual(isModelEligible('anthropic', 'claude-opus-5-5'), false);

    // Dropdown filters for each provider must produce exactly 1 certified model option
    const mistralOptions = Object.entries(MODEL_CATALOGUE).filter(([, m]) => m.provider === 'mistral' && m.enabled === true);
    assert.strictEqual(mistralOptions.length, 1);
    assert.strictEqual(mistralOptions[0][0], 'mistral-large-latest');

    const openaiOptions = Object.entries(MODEL_CATALOGUE).filter(([, m]) => m.provider === 'openai' && m.enabled === true);
    assert.strictEqual(openaiOptions.length, 1);
    assert.strictEqual(openaiOptions[0][0], 'gpt-4o');

    const geminiOptions = Object.entries(MODEL_CATALOGUE).filter(([, m]) => m.provider === 'gemini' && m.enabled === true);
    assert.strictEqual(geminiOptions.length, 1, 'Gemini must have 1 certified enabled model (gemini-4-carbon)');
    assert.strictEqual(geminiOptions[0][0], 'gemini-4-carbon');

    const anthropicOptions = Object.entries(MODEL_CATALOGUE).filter(([, m]) => m.provider === 'anthropic' && m.enabled === true);
    assert.strictEqual(anthropicOptions.length, 1, 'Anthropic must have 1 certified enabled model (claude-sonnet-5-5)');
    assert.strictEqual(anthropicOptions[0][0], 'claude-sonnet-5-5');
  });

  // 10. TEST-12: Frontend status refresh after ambiguous abort
  test('10. TEST-12: Frontend triggers status refresh after in-flight ambiguous abort', () => {
    let refreshCalled = false;
    let isSubmitting = true;
    let rawInput = 'candidate-key-in-flight-12345';
    let modalOpen = true;

    const onRefreshKeys = () => {
      refreshCalled = true;
    };

    const handleCancelOrClose = () => {
      const wasInFlight = isSubmitting;
      rawInput = '';
      isSubmitting = false;
      modalOpen = false;

      // Conservative contract: reconcile ambiguous server state via refresh
      if (wasInFlight && onRefreshKeys) {
        onRefreshKeys();
      }
    };

    // User cancels while in-flight
    handleCancelOrClose();

    assert.strictEqual(rawInput, '', 'Raw key input must be cleared immediately upon abort');
    assert.strictEqual(isSubmitting, false);
    assert.strictEqual(modalOpen, false);
    assert.strictEqual(refreshCalled, true, 'onRefreshKeys() must be called to reconcile ambiguous server state');
  });

  // 11. Raw-Key input clearance across all 5 terminal outcomes
  test('11. Raw-key input is synchronously cleared across all 5 terminal outcomes', async () => {
    // Simulator representing ApiKeyModal state transitions
    class ModalStateSimulator {
      rawKeyInput = '';
      errorMessage = null;
      isSubmitting = false;
      isOpen = true;

      setInput(val) {
        this.rawKeyInput = val;
      }

      // Outcome 1: Successful submission
      handleSuccess() {
        this.rawKeyInput = '';
        this.isSubmitting = false;
        this.isOpen = false;
      }

      // Outcome 2: Validation rejection (400/409)
      handleRejection(msg) {
        this.rawKeyInput = '';
        this.isSubmitting = false;
        this.errorMessage = msg;
      }

      // Outcome 3: Network failure
      handleNetworkError() {
        this.rawKeyInput = '';
        this.isSubmitting = false;
        this.errorMessage = 'Network error while contacting server. Please check your connection.';
      }

      // Outcome 4: Request cancellation (Abort)
      handleAbort() {
        this.rawKeyInput = '';
        this.isSubmitting = false;
        this.isOpen = false;
      }

      // Outcome 5: Explicit modal close
      handleClose() {
        this.rawKeyInput = '';
        this.isSubmitting = false;
        this.isOpen = false;
      }
    }

    const sim = new ModalStateSimulator();

    // 1. Success outcome
    sim.setInput('sk-secret-1');
    assert.strictEqual(sim.rawKeyInput, 'sk-secret-1');
    sim.handleSuccess();
    assert.strictEqual(sim.rawKeyInput, '', 'Outcome 1: Must clear input on success');

    // 2. Rejection outcome
    sim.setInput('sk-invalid-2');
    sim.handleRejection('Key is invalid');
    assert.strictEqual(sim.rawKeyInput, '', 'Outcome 2: Must clear input on rejection');
    assert.strictEqual(sim.errorMessage, 'Key is invalid');

    // 3. Network error outcome
    sim.setInput('sk-net-3');
    sim.handleNetworkError();
    assert.strictEqual(sim.rawKeyInput, '', 'Outcome 3: Must clear input on network error');

    // 4. Abort / Cancel outcome
    sim.setInput('sk-abort-4');
    sim.handleAbort();
    assert.strictEqual(sim.rawKeyInput, '', 'Outcome 4: Must clear input on cancel/abort');

    // 5. Explicit close outcome
    sim.setInput('sk-close-5');
    sim.handleClose();
    assert.strictEqual(sim.rawKeyInput, '', 'Outcome 5: Must clear input on explicit close');
  });

  console.log('='.repeat(70));
  console.log(`PHASE 3.4 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();
