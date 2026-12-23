import assert from 'node:assert/strict';
import {
  InferenceError,
  INFERENCE_ERROR_CODES,
  STANDARD_PUBLIC_MESSAGES,
  ALLOWED_CONTENT_FILTER_REASONS,
  sanitizeDiagnostics,
  BaseAdapter,
  normalizeFinishReason,
  SUPPORTED_PROVIDER_OPTIONS,
  SECURITY_SENSITIVE_KEYS,
  MistralAdapter,
  OpenAIAdapter,
  AnthropicAdapter,
  GeminiAdapter,
  GEMINI_BLOCKED_FINISH_REASONS,
  AdapterRegistry,
  defaultRegistry
} from '../src/services/adapters/index.js';

let passedTests = 0;
let failedTests = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    failedTests++;
  }
}

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    failedTests++;
  }
}

const originalFetch = globalThis.fetch;

console.log('======================================================================');
console.log('PHASE 3.2: UNIVERSAL MULTI-PROVIDER INFERENCE ADAPTERS TEST SUITE');
console.log('======================================================================');

// -------------------------------------------------------------------
// 1. P32-01: Safe Provider Error Handling & Strict Redaction
// -------------------------------------------------------------------
runTest('1.1. Public Serialization & Multi-Layer Zero Credential Leakage', () => {
  const injectedKey = 'sk-injected-live-key-1234567890abcdef';
  const thirdPartyToken = 'sk-another-secret-token-abcdef123456789';
  const promptSensitive = 'Confidential patient SSN 000-11-2222 medical history';
  const rawHtml = '<html><body>502 Bad Gateway from cloudflare proxy</body></html>';

  // Synthetic provider error containing multiple dangerous strings
  const syntheticUpstream = `Failed processing prompt "${promptSensitive}" with ${injectedKey} and Bearer ${thirdPartyToken}. Server response: ${rawHtml}`;

  const err = InferenceError.fromHttpStatus('openai', 400, syntheticUpstream, injectedKey);

  assert.equal(err.code, INFERENCE_ERROR_CODES.INVALID_REQUEST);
  assert.equal(err.status, 400);
  assert.equal(err.provider, 'openai');

  // Verify PUBLIC message is safe, fixed, and provider-neutral
  assert.equal(err.message, STANDARD_PUBLIC_MESSAGES.INVALID_REQUEST);
  assert.ok(!err.message.includes(injectedKey));
  assert.ok(!err.message.includes(thirdPartyToken));
  assert.ok(!err.message.includes(promptSensitive));
  assert.ok(!err.message.includes('502 Bad Gateway'));

  // Verify toJSON() serializes ONLY public fields
  const json = err.toJSON();
  assert.deepEqual(Object.keys(json).sort(), ['code', 'message', 'name', 'provider', 'status'].sort());
  const jsonStr = JSON.stringify(json);
  assert.ok(!jsonStr.includes(injectedKey));
  assert.ok(!jsonStr.includes(thirdPartyToken));
  assert.ok(!jsonStr.includes(promptSensitive));
  assert.ok(!jsonStr.includes('<html'));
});

runTest('1.2. Missing Credentials Immediate Rejection', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  assert.throws(
    () => adapter.validateApiKey({}),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MISSING_CREDENTIALS && err.status === 401
  );

  assert.throws(
    () => adapter.validateApiKey({ apiKey: '   ' }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MISSING_CREDENTIALS
  );
});

runTest('1.3. Model Configuration & Rejection of Unspecified Models', () => {
  const adapterWithoutDefault = new OpenAIAdapter();

  // Omitted model throws explicit CONFIG_ERROR (no silent guessing)
  assert.throws(
    () => adapterWithoutDefault.resolveModel({}),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Explicit model succeeds
  assert.equal(adapterWithoutDefault.resolveModel({ model: 'gpt-4o-custom' }), 'gpt-4o-custom');

  // Configured default model succeeds when request model omitted
  const adapterWithDefault = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
  assert.equal(adapterWithDefault.resolveModel({}), 'gpt-4o');
  assert.equal(adapterWithDefault.resolveModel({ model: 'custom-model' }), 'custom-model');
});

runTest('1.4. Deterministic System Instruction Extraction & Message Order', () => {
  const adapter = new BaseAdapter('test-provider', { defaultModel: 'test-model' });

  const normalized = adapter.normalizeRequest(
    {
      systemInstruction: 'Top-level system rule.',
      messages: [
        { role: 'system', content: 'In-message rule 1.' },
        { role: 'user', content: 'Hello!' },
        { role: 'system', content: 'In-message rule 2.' },
        { role: 'assistant', content: 'Hi there!' },
        { role: 'user', content: 'How are you?' }
      ],
      temperature: 0.7,
      maxTokens: 500
    },
    { apiKey: 'test-api-key' }
  );

  assert.equal(
    normalized.combinedSystemInstruction,
    'Top-level system rule.\n\nIn-message rule 1.\n\nIn-message rule 2.'
  );
  assert.equal(normalized.chatMessages.length, 3);
  assert.equal(normalized.chatMessages[0].role, 'user');
  assert.equal(normalized.chatMessages[0].content, 'Hello!');
  assert.equal(normalized.chatMessages[1].role, 'assistant');
  assert.equal(normalized.chatMessages[2].role, 'user');
  assert.equal(normalized.temperature, 0.7);
  assert.equal(normalized.maxTokens, 500);
});

// -------------------------------------------------------------------
// 2. P32-02: Rejection of Unsupported Generation Parameters
// -------------------------------------------------------------------
runTest('2.1. Supported Common Request Fields Validation', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  // Valid request containing all supported fields
  const valid = adapter.normalizeRequest(
    {
      messages: [{ role: 'user', content: 'Hi' }],
      model: 'mistral-large-latest',
      systemInstruction: 'Act as helpful agent',
      temperature: 0.5,
      maxTokens: 1000,
      timeoutMs: 30000,
      providerOptions: { mistral: { safe_prompt: true, random_seed: 100 } }
    },
    { apiKey: 'valid-key' }
  );

  assert.equal(valid.temperature, 0.5);
  assert.equal(valid.maxTokens, 1000);
  assert.equal(valid.timeoutMs, 30000);
  assert.deepEqual(valid.providerOptions, { safe_prompt: true, random_seed: 100 });
});

runTest('2.2. Rejection of Unsupported Generation Parameters (topP, frequencyPenalty, etc.)', () => {
  const adapter = new BaseAdapter('test-provider', { defaultModel: 'test-model' });

  // topP is unsupported in common contract
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], topP: 0.9 },
      { apiKey: 'valid-key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('topP')
  );

  // frequencyPenalty is unsupported
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], frequencyPenalty: 0.5 },
      { apiKey: 'valid-key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('frequencyPenalty')
  );

  // Arbitrary unknown parameters rejected
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], stream: true },
      { apiKey: 'valid-key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('stream')
  );

  // Non-object providerOptions rejected
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: 'invalid' },
      { apiKey: 'valid-key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
});

// -------------------------------------------------------------------
// 3. P32-03: Full Lifecycle Request Normalization
// -------------------------------------------------------------------
await runAsyncTest('3.1. Full Lifecycle: Timeout during fetch()', async () => {
  globalThis.fetch = async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    throw timeoutErr;
  };

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Slow request' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.TIMEOUT && err.status === 504
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('3.2. Full Lifecycle: Timeout / Abort during response.text()', async () => {
  globalThis.fetch = async () => {
    return {
      ok: true,
      status: 200,
      text: async () => {
        const timeoutErr = new Error('The operation was aborted due to timeout');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
    };
  };

  try {
    const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Stalled body reading' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.TIMEOUT && err.status === 504
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('3.3. Full Lifecycle: Network Failure during response.text()', async () => {
  globalThis.fetch = async () => {
    return {
      ok: true,
      status: 200,
      text: async () => {
        throw new TypeError('Socket closed prematurely');
      }
    };
  };

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Connection reset' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.NETWORK_ERROR && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('3.4. Full Lifecycle: Malformed JSON with 200 OK', async () => {
  globalThis.fetch = async () => new Response('{ invalid json', { status: 200 });

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Test' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('3.5. Full Lifecycle: Non-JSON HTML Error Page (502 Proxy)', async () => {
  globalThis.fetch = async () => new Response('<html>502 Bad Gateway</html>', { status: 502 });

  try {
    const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Test' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.PROVIDER_UNAVAILABLE && err.status === 502 && !err.message.includes('<html')
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// 4. Mistral & OpenAI Normalization Tests
// -------------------------------------------------------------------
await runAsyncTest('4.1. Mistral Adapter: Success Normalization', async () => {
  let capturedHeaders = null;
  let capturedBody = null;

  globalThis.fetch = async (url, options) => {
    capturedHeaders = options.headers;
    capturedBody = JSON.parse(options.body);
    return new Response(
      JSON.stringify({
        id: 'cmpl-mistral-123',
        model: 'mistral-large-latest',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Mistral response text.' },
            finish_reason: 'stop'
          }
        ],
        usage: {
          prompt_tokens: 25,
          completion_tokens: 15,
          total_tokens: 40
        }
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
    const result = await adapter.generateCompletion(
      {
        systemInstruction: 'Act as a statistical analyst.',
        messages: [{ role: 'user', content: 'Analyze this sample.' }]
      },
      { apiKey: 'mistral-secret-key-12345' }
    );

    assert.equal(capturedHeaders['Authorization'], 'Bearer mistral-secret-key-12345');
    assert.equal(capturedBody.messages[0].role, 'system');
    assert.equal(capturedBody.messages[0].content, 'Act as a statistical analyst.');
    assert.equal(capturedBody.messages[1].role, 'user');

    assert.equal(result.provider, 'mistral');
    assert.equal(result.model, 'mistral-large-latest');
    assert.equal(result.text, 'Mistral response text.');
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.usage.promptTokens, 25);
    assert.equal(result.usage.completionTokens, 15);
    assert.equal(result.usage.totalTokens, 40);
    assert.equal(result.metadata.id, 'cmpl-mistral-123');
    assert.equal(result.raw, undefined, 'Raw upstream body must not be attached');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('4.2. OpenAI Adapter: Context Length Exceeded Mapping', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: 'Maximum context length exceeded for model gpt-4o' } }),
    { status: 400 }
  );

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Huge prompt' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONTEXT_LENGTH_EXCEEDED && err.status === 400
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// 5. P32-05: Multi-Block Text Preservation (Anthropic)
// -------------------------------------------------------------------
await runAsyncTest('5.1. Anthropic Adapter: Multiple Text Blocks & Non-Text Filtering', async () => {
  let capturedHeaders = null;
  let capturedBody = null;

  globalThis.fetch = async (url, options) => {
    capturedHeaders = options.headers;
    capturedBody = JSON.parse(options.body);
    return new Response(
      JSON.stringify({
        id: 'msg_anthropic_789',
        model: 'claude-3-5-sonnet-20241022',
        role: 'assistant',
        content: [
          { type: 'text', text: 'First part of Claude answer. ' },
          { type: 'tool_use', id: 'call_1', name: 'calc', input: {} }, // Non-text block
          { type: 'text', text: 'Second part of Claude answer.' }
        ],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 42,
          output_tokens: 28
        }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' });
    const result = await adapter.generateCompletion(
      {
        systemInstruction: 'Primary system instructions.',
        messages: [{ role: 'user', content: 'User question.' }],
        maxTokens: 2048
      },
      { apiKey: 'anthropic-secret-key-999' }
    );

    assert.equal(capturedHeaders['x-api-key'], 'anthropic-secret-key-999');
    assert.equal(capturedHeaders['anthropic-version'], '2023-06-01');

    // Multi-block text joined in chronological order
    assert.equal(result.text, 'First part of Claude answer. Second part of Claude answer.');
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.usage.promptTokens, 42);
    assert.equal(result.usage.completionTokens, 28);
    assert.equal(result.usage.totalTokens, 70);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('5.2. Anthropic Adapter: Rejection when No Text Blocks Exist', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      id: 'msg_tool_only',
      content: [{ type: 'tool_use', id: '1', name: 'call' }]
    }),
    { status: 200 }
  );

  try {
    const adapter = new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Test' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// 6. P32-04 & P32-05: Google Gemini Safety & Multi-Part Tests
// -------------------------------------------------------------------
await runAsyncTest('6.1. Gemini Adapter: Header-Only Auth & Multi-Part Text Joining', async () => {
  let capturedUrl = null;
  let capturedHeaders = null;
  let capturedBody = null;

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedHeaders = options.headers;
    capturedBody = JSON.parse(options.body);
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Part one of analysis. ' },
                { functionCall: { name: 'compute' } }, // Non-text part
                { text: 'Part two of analysis.' }
              ],
              role: 'model'
            },
            finishReason: 'STOP'
          }
        ],
        usageMetadata: {
          promptTokenCount: 18,
          candidatesTokenCount: 12,
          totalTokenCount: 30
        }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    const result = await adapter.generateCompletion(
      {
        systemInstruction: 'Act as a finance specialist.',
        messages: [{ role: 'user', content: 'What is EBITDA?' }]
      },
      { apiKey: 'gemini-secret-key-111' }
    );

    assert.equal(capturedHeaders['x-goog-api-key'], 'gemini-secret-key-111');
    assert.ok(!capturedUrl.includes('key='), 'API key must NEVER be in URL query params');

    // Multi-part text assembled
    assert.equal(result.text, 'Part one of analysis. Part two of analysis.');
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.usage.totalTokens, 30);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('6.2. Gemini Adapter: Valid Prompt Safety Block (CONTENT_FILTER)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [],
      promptFeedback: { blockReason: 'SAFETY' }
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Dangerous query' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONTENT_FILTER && err.status === 400
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('6.3. Gemini Adapter: Candidate Safety Block (CONTENT_FILTER)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text: '' }] },
          finishReason: 'SAFETY'
        }
      ]
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Query' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONTENT_FILTER && err.status === 400
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('6.4. Gemini Adapter: Empty Candidates Without Block Reason (MALFORMED_RESPONSE)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ candidates: [] }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Query' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('6.5. Gemini Adapter: Malformed Candidate Parts (MALFORMED_RESPONSE)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [] } }]
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Query' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// 7. P32-06: Strict Adapter Registration & Registry Tests
// -------------------------------------------------------------------
runTest('7.1. AdapterRegistry: Resolves All 4 Supported Providers', () => {
  const registry = new AdapterRegistry();

  assert.ok(registry.getAdapter('mistral') instanceof MistralAdapter);
  assert.ok(registry.getAdapter('openai') instanceof OpenAIAdapter);
  assert.ok(registry.getAdapter('anthropic') instanceof AnthropicAdapter);
  assert.ok(registry.getAdapter('gemini') instanceof GeminiAdapter);

  // Case-insensitive resolution
  assert.ok(registry.getAdapter('MISTRAL') instanceof MistralAdapter);
  assert.ok(registry.getAdapter('OpenAI') instanceof OpenAIAdapter);
});

runTest('7.2. AdapterRegistry: Strict Rejection of Unsupported Providers', () => {
  const registry = new AdapterRegistry();

  assert.throws(
    () => registry.getAdapter('cohere'),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  assert.throws(
    () => registry.getAdapter('llama'),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  assert.throws(
    () => registry.getAdapter(''),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
});

runTest('7.3. P32-06: Valid Custom Adapter Registration', () => {
  const registry = new AdapterRegistry();
  const customMistral = new MistralAdapter({ defaultModel: 'mistral-medium-custom' });

  registry.registerAdapter('mistral', customMistral);
  assert.equal(registry.getAdapter('mistral'), customMistral);
});

runTest('7.4. P32-06: Rejection of Invalid Adapter Instances during Registration', () => {
  const registry = new AdapterRegistry();

  // Null adapter
  assert.throws(
    () => registry.registerAdapter('mistral', null),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Primitive adapter
  assert.throws(
    () => registry.registerAdapter('mistral', 'not-an-adapter'),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Missing generateCompletion
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: 'mistral' }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('generateCompletion')
  );

  // Provider identity mismatch (adapter declares openai, registered as mistral)
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: 'openai', generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('mismatch')
  );

  // Unsupported provider registration
  assert.throws(
    () => registry.registerAdapter('unsupported-llm', { generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
});

// -------------------------------------------------------------------
// 8. Parameter Bounds, Finish Reasons & Missing Metadata
// -------------------------------------------------------------------
runTest('8.1. Parameter Bounds: Rejection of Invalid Temperature & MaxTokens Values', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  // Negative temperature
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Test' }], temperature: -0.5 },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Temperature > 2.0
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Test' }], temperature: 2.5 },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // maxTokens <= 0
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Test' }], maxTokens: 0 },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Non-integer maxTokens
  assert.throws(
    () => adapter.normalizeRequest(
      { messages: [{ role: 'user', content: 'Test' }], maxTokens: 12.5 },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
});

runTest('8.2. Finish Reason Normalization Across Providers', () => {
  assert.equal(normalizeFinishReason('stop'), 'stop');
  assert.equal(normalizeFinishReason('STOP'), 'stop');
  assert.equal(normalizeFinishReason('end_turn'), 'stop');
  assert.equal(normalizeFinishReason('stop_sequence'), 'stop');

  assert.equal(normalizeFinishReason('length'), 'length');
  assert.equal(normalizeFinishReason('max_tokens'), 'length');
  assert.equal(normalizeFinishReason('MAX_TOKENS'), 'length');

  assert.equal(normalizeFinishReason('content_filter'), 'content_filter');
  assert.equal(normalizeFinishReason('SAFETY'), 'content_filter');

  assert.equal(normalizeFinishReason('unknown_reason'), 'unknown');
  assert.equal(normalizeFinishReason(null), 'unknown');
  assert.equal(normalizeFinishReason(undefined), 'unknown');
});

await runAsyncTest('8.3. Graceful Handling of Missing Usage Metadata', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      id: 'test-no-usage',
      model: 'gpt-4o',
      choices: [{ message: { content: 'Response without usage stats.' }, finish_reason: 'stop' }]
    }),
    { status: 200 }
  );

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    const result = await adapter.generateCompletion(
      { messages: [{ role: 'user', content: 'Test' }] },
      { apiKey: 'test-key' }
    );

    assert.equal(result.text, 'Response without usage stats.');
    assert.equal(result.usage.promptTokens, undefined);
    assert.equal(result.usage.completionTokens, undefined);
    assert.equal(result.usage.totalTokens, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// 9. P32-R01: Namespaced Provider Options Validation & Wiring
// -------------------------------------------------------------------
runTest('9.1. Empty providerOptions: {} is deterministic no-op across all adapters', () => {
  const adapters = [
    new MistralAdapter({ defaultModel: 'mistral-large-latest' }),
    new OpenAIAdapter({ defaultModel: 'gpt-4o' }),
    new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' }),
    new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' })
  ];

  for (const adapter of adapters) {
    const res = adapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hello' }],
        providerOptions: {}
      },
      { apiKey: 'test-key' }
    );
    assert.deepEqual(res.providerOptions, {});
  }
});

await runAsyncTest('9.2. MistralAdapter: Validates and wires safe_prompt and random_seed into payload', async () => {
  let capturedBody = null;
  globalThis.fetch = async (url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        id: 'test-mistral',
        model: 'mistral-large-latest',
        choices: [{ message: { content: 'Mistral response' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
    const res = await adapter.generateCompletion(
      {
        messages: [{ role: 'user', content: 'Test' }],
        providerOptions: {
          mistral: {
            safe_prompt: true,
            random_seed: 42
          }
        }
      },
      { apiKey: 'test-key' }
    );

    assert.equal(res.text, 'Mistral response');
    assert.equal(capturedBody.safe_prompt, true);
    assert.equal(capturedBody.random_seed, 42);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('9.3. OpenAIAdapter: Validates and wires user and seed into payload', async () => {
  let capturedBody = null;
  globalThis.fetch = async (url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        id: 'test-openai',
        model: 'gpt-4o',
        choices: [{ message: { content: 'OpenAI response' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 15, total_tokens: 20 }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
    const res = await adapter.generateCompletion(
      {
        messages: [{ role: 'user', content: 'Test' }],
        providerOptions: {
          openai: {
            user: 'analyst-user-uuid-1234',
            seed: 9999
          }
        }
      },
      { apiKey: 'test-key' }
    );

    assert.equal(res.text, 'OpenAI response');
    assert.equal(capturedBody.user, 'analyst-user-uuid-1234');
    assert.equal(capturedBody.seed, 9999);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('9.4. AnthropicAdapter: Validates and wires top_k into payload', async () => {
  let capturedBody = null;
  globalThis.fetch = async (url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        id: 'test-anthropic',
        model: 'claude-3-5-sonnet-20241022',
        content: [{ type: 'text', text: 'Anthropic response' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 12, output_tokens: 24 }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' });
    const res = await adapter.generateCompletion(
      {
        messages: [{ role: 'user', content: 'Test' }],
        providerOptions: {
          anthropic: {
            top_k: 40
          }
        }
      },
      { apiKey: 'test-key' }
    );

    assert.equal(res.text, 'Anthropic response');
    assert.equal(capturedBody.top_k, 40);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('9.5. GeminiAdapter: Validates and wires topK into generationConfig payload', async () => {
  let capturedBody = null;
  globalThis.fetch = async (url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: 'Gemini response' }] },
            finishReason: 'STOP'
          }
        ],
        usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 30, totalTokenCount: 45 }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    const res = await adapter.generateCompletion(
      {
        messages: [{ role: 'user', content: 'Test' }],
        providerOptions: {
          gemini: {
            topK: 25
          }
        }
      },
      { apiKey: 'test-key' }
    );

    assert.equal(res.text, 'Gemini response');
    assert.ok(capturedBody.generationConfig);
    assert.equal(capturedBody.generationConfig.topK, 25);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

runTest('9.6. Rejection of Cross-Provider Options (CONFIG_ERROR)', () => {
  const openaiAdapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
  const mistralAdapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  // OpenAI adapter receiving mistral options
  assert.throws(
    () => openaiAdapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { mistral: { safe_prompt: true } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Cross-provider options')
  );

  // Mistral adapter receiving openai options
  assert.throws(
    () => mistralAdapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { openai: { user: 'user-1' } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Cross-provider options')
  );
});

runTest('9.7. Rejection of Unknown Nested Options (CONFIG_ERROR)', () => {
  const mistral = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
  const anthropic = new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' });

  assert.throws(
    () => mistral.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { mistral: { unknown_setting: 123 } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Unsupported provider option')
  );

  assert.throws(
    () => anthropic.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { anthropic: { unsupported_flag: true } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Unsupported provider option')
  );
});

runTest('9.8. Rejection of Security-Sensitive Overrides (CONFIG_ERROR)', () => {
  const openai = new OpenAIAdapter({ defaultModel: 'gpt-4o' });

  // Sensitive override attempt at top level of providerOptions
  assert.throws(
    () => openai.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { apiKey: 'injected-key' }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Security-sensitive')
  );

  // Sensitive override attempt nested inside providerOptions.openai
  assert.throws(
    () => openai.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { openai: { headers: { Authorization: 'Bearer evil' } } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Security-sensitive')
  );

  // Sensitive override endpoint / url
  assert.throws(
    () => openai.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { openai: { endpoint: 'https://evil.proxy' } }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('Security-sensitive')
  );
});

runTest('9.9. Rejection of Invalid Value Types (CONFIG_ERROR)', () => {
  const mistral = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
  const openai = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
  const anthropic = new AnthropicAdapter({ defaultModel: 'claude-3-5-sonnet-20241022' });
  const gemini = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });

  // Mistral safe_prompt must be boolean
  assert.throws(
    () => mistral.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { mistral: { safe_prompt: 'true' } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Mistral random_seed must be integer >= 0
  assert.throws(
    () => mistral.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { mistral: { random_seed: -1 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
  assert.throws(
    () => mistral.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { mistral: { random_seed: 3.14 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // OpenAI user must be non-empty string
  assert.throws(
    () => openai.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { openai: { user: '   ' } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
  assert.throws(
    () => openai.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { openai: { user: 12345 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Anthropic top_k must be integer > 0
  assert.throws(
    () => anthropic.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { anthropic: { top_k: 0 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
  assert.throws(
    () => anthropic.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { anthropic: { top_k: -10 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );

  // Gemini topK must be integer > 0
  assert.throws(
    () => gemini.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { gemini: { topK: 0 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
  assert.throws(
    () => gemini.normalizeRequest(
      { messages: [{ role: 'user', content: 'Hi' }], providerOptions: { gemini: { topK: 2.5 } } },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR
  );
});

// -------------------------------------------------------------------
// 10. P32-R02: Mandatory Adapter Provider Identity in AdapterRegistry
// -------------------------------------------------------------------
runTest('10.1. Rejection of Missing, Undefined, Null, or Non-String provider on Adapter Registration', () => {
  const registry = new AdapterRegistry();

  // Missing provider property
  assert.throws(
    () => registry.registerAdapter('mistral', { generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );

  // Null provider property
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: null, generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );

  // Undefined provider property
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: undefined, generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );

  // Non-string provider property (number, boolean)
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: 123, generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );
  assert.throws(
    () => registry.registerAdapter('mistral', { provider: true, generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );
});

runTest('10.2. Rejection of Empty or Whitespace-Only provider on Adapter Registration', () => {
  const registry = new AdapterRegistry();

  assert.throws(
    () => registry.registerAdapter('mistral', { provider: '', generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );

  assert.throws(
    () => registry.registerAdapter('mistral', { provider: '   ', generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("must declare a non-empty string 'provider' property")
  );
});

runTest('10.3. Rejection of Mismatched Provider on Adapter Registration', () => {
  const registry = new AdapterRegistry();

  assert.throws(
    () => registry.registerAdapter('mistral', { provider: 'openai', generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("Provider identity mismatch")
  );

  assert.throws(
    () => registry.registerAdapter('anthropic', { provider: 'gemini', generateCompletion: async () => {} }),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes("Provider identity mismatch")
  );
});

runTest('10.4. Acceptance of Valid Adapter with Case-Insensitive Matching Provider Identity', () => {
  const registry = new AdapterRegistry();

  const customAdapter = {
    provider: '  MISTRAL  ',
    generateCompletion: async () => ({ text: 'custom' })
  };

  registry.registerAdapter('mistral', customAdapter);
  assert.equal(registry.getAdapter('mistral'), customAdapter);
});

// -------------------------------------------------------------------
// 11. P32-R03: Gemini Safety Classification & Non-Blocked Finish Reasons
// -------------------------------------------------------------------
await runAsyncTest('11.1. Candidate Blocked Finish Reasons (SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII) map to CONTENT_FILTER (HTTP 400)', async () => {
  const blockedReasons = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'];

  for (const reason of blockedReasons) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: '' }] },
            finishReason: reason
          }
        ]
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
      await assert.rejects(
        () => adapter.generateCompletion(
          { messages: [{ role: 'user', content: 'Query' }] },
          { apiKey: 'key' }
        ),
        (err) => {
          assert.ok(err instanceof InferenceError);
          assert.equal(err.code, INFERENCE_ERROR_CODES.CONTENT_FILTER);
          assert.equal(err.status, 400);
          assert.equal(err.provider, 'gemini');
          assert.equal(err.reasonCategory, reason);
          assert.equal(err.message, STANDARD_PUBLIC_MESSAGES.CONTENT_FILTER);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

await runAsyncTest('11.2. Prompt Feedback Block Reasons map to CONTENT_FILTER (HTTP 400)', async () => {
  const promptBlockReasons = ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT'];

  for (const reason of promptBlockReasons) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [],
        promptFeedback: { blockReason: reason }
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
      await assert.rejects(
        () => adapter.generateCompletion(
          { messages: [{ role: 'user', content: 'Query' }] },
          { apiKey: 'key' }
        ),
        (err) => {
          assert.ok(err instanceof InferenceError);
          assert.equal(err.code, INFERENCE_ERROR_CODES.CONTENT_FILTER);
          assert.equal(err.status, 400);
          assert.equal(err.provider, 'gemini');
          assert.equal(err.reasonCategory, reason);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

await runAsyncTest('11.3. Non-Blocked Finish Reasons (STOP, MAX_TOKENS, OTHER) do NOT map to CONTENT_FILTER', async () => {
  const testCases = [
    { rawReason: 'STOP', expectedNormalized: 'stop' },
    { rawReason: 'MAX_TOKENS', expectedNormalized: 'length' },
    { rawReason: 'OTHER', expectedNormalized: 'unknown' }
  ];

  for (const { rawReason, expectedNormalized } of testCases) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: `Successful text for ${rawReason}` }] },
            finishReason: rawReason
          }
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 10, totalTokenCount: 15 }
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
      const result = await adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Normal prompt' }] },
        { apiKey: 'key' }
      );

      assert.equal(result.text, `Successful text for ${rawReason}`);
      assert.equal(result.finishReason, expectedNormalized);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

// -------------------------------------------------------------------
// 12. Phase 3.2 Final Hardening: Finding 1 — Strict Plain-Object Validation
// -------------------------------------------------------------------
runTest('12.1. Rejection of Date as top-level providerOptions value', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  assert.throws(
    () => adapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: new Date()
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('plain object')
  );
});

runTest('12.2. Rejection of Custom Class Instance as top-level providerOptions value', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
  class CustomOptions {
    constructor() {
      this.mistral = { safe_prompt: true };
    }
  }

  assert.throws(
    () => adapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: new CustomOptions()
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('plain object')
  );
});

runTest('12.3. Rejection of Date as nested provider options value', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  assert.throws(
    () => adapter.normalizeRequest(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        providerOptions: { mistral: new Date() }
      },
      { apiKey: 'key' }
    ),
    (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('plain object')
  );
});

runTest('12.4. Acceptance of ordinary object with valid provider options without mutation', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });
  const rawRequest = {
    messages: [{ role: 'user', content: 'Hi' }],
    providerOptions: { mistral: { safe_prompt: true, random_seed: 123 } }
  };
  const snapshotBefore = JSON.stringify(rawRequest);

  const normalized = adapter.normalizeRequest(rawRequest, { apiKey: 'key' });

  assert.deepEqual(normalized.providerOptions, { safe_prompt: true, random_seed: 123 });
  assert.equal(JSON.stringify(rawRequest), snapshotBefore, 'Original request must not be mutated');
});

runTest('12.5. Acceptance of empty ordinary object without mutation', () => {
  const adapter = new OpenAIAdapter({ defaultModel: 'gpt-4o' });
  const rawRequest = {
    messages: [{ role: 'user', content: 'Hi' }],
    providerOptions: {}
  };
  const snapshotBefore = JSON.stringify(rawRequest);

  const normalized = adapter.normalizeRequest(rawRequest, { apiKey: 'key' });

  assert.deepEqual(normalized.providerOptions, {});
  assert.equal(JSON.stringify(rawRequest), snapshotBefore, 'Original request must not be mutated');
});

runTest('12.6. Acceptance of null-prototype object (top-level and nested)', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  // Empty null-prototype object
  const emptyNullProto = Object.create(null);
  const normalizedEmpty = adapter.normalizeRequest(
    { messages: [{ role: 'user', content: 'Hi' }], providerOptions: emptyNullProto },
    { apiKey: 'key' }
  );
  assert.deepEqual(normalizedEmpty.providerOptions, {});

  // Nested null-prototype object with options
  const nestedNullProto = Object.create(null);
  nestedNullProto.safe_prompt = true;
  nestedNullProto.random_seed = 42;

  const topNullProto = Object.create(null);
  topNullProto.mistral = nestedNullProto;

  const normalizedWithOptions = adapter.normalizeRequest(
    { messages: [{ role: 'user', content: 'Hi' }], providerOptions: topNullProto },
    { apiKey: 'key' }
  );
  assert.deepEqual(normalizedWithOptions.providerOptions, { safe_prompt: true, random_seed: 42 });
});

// -------------------------------------------------------------------
// 13. Phase 3.2 Final Hardening: Finding 2 — Gemini finishReason Type Validation
// -------------------------------------------------------------------
await runAsyncTest('13.1. Rejection of numeric candidate finishReason (MALFORMED_RESPONSE)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text: 'Response with numeric finishReason' }] },
          finishReason: 400
        }
      ]
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Test' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('13.2. Rejection of object candidate finishReason (MALFORMED_RESPONSE)', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text: 'Response with object finishReason' }] },
          finishReason: { reason: 'STOP' }
        }
      ]
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
    await assert.rejects(
      () => adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Test' }] },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.MALFORMED_RESPONSE && err.status === 502
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('13.3. Gemini Finish Reasons: Comprehensive Blocked Reasons Coverage (SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII)', async () => {
  const blockedReasons = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'];

  for (const reason of blockedReasons) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: '' }] },
            finishReason: reason.toLowerCase() // Also verify case-insensitivity
          }
        ]
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
      await assert.rejects(
        () => adapter.generateCompletion(
          { messages: [{ role: 'user', content: 'Query' }] },
          { apiKey: 'key' }
        ),
        (err) => {
          assert.ok(err instanceof InferenceError);
          assert.equal(err.code, INFERENCE_ERROR_CODES.CONTENT_FILTER);
          assert.equal(err.status, 400);
          assert.equal(err.provider, 'gemini');
          assert.equal(err.reasonCategory, reason);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

await runAsyncTest('13.4. Gemini Finish Reasons: Normal STOP, MAX_TOKENS, OTHER, and Unknown String Semantics', async () => {
  const normalCases = [
    { raw: 'STOP', expectedFinish: 'stop' },
    { raw: 'stop', expectedFinish: 'stop' },
    { raw: 'MAX_TOKENS', expectedFinish: 'length' },
    { raw: 'max_tokens', expectedFinish: 'length' },
    { raw: 'OTHER', expectedFinish: 'unknown' },
    { raw: 'CUSTOM_UNRECOGNIZED_STRING', expectedFinish: 'unknown' }
  ];

  for (const { raw, expectedFinish } of normalCases) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: `Generated text for ${raw}` }] },
            finishReason: raw
          }
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 10, totalTokenCount: 15 }
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-1.5-pro' });
      const result = await adapter.generateCompletion(
        { messages: [{ role: 'user', content: 'Query' }] },
        { apiKey: 'key' }
      );

      assert.equal(result.text, `Generated text for ${raw}`);
      assert.equal(result.finishReason, expectedFinish);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

// -------------------------------------------------------------------
// 14. Phase 3.4 Stage 3 Hardening & Certified Models Test Suite
// -------------------------------------------------------------------
runTest('14.1. isPlainObject strictly rejects Date, RegExp, Map, Set, Array, and custom prototypes', () => {
  const adapter = new MistralAdapter({ defaultModel: 'mistral-large-latest' });

  const invalidOptions = [
    new Date(),
    /pattern/g,
    new Map(),
    new Set(),
    ['safe_prompt', true],
    Object.create({ prototypeProp: true }),
    Object.assign(new Date(), { safe_prompt: true })
  ];

  for (const invalid of invalidOptions) {
    assert.throws(
      () => adapter.normalizeRequest(
        {
          messages: [{ role: 'user', content: 'Test' }],
          providerOptions: invalid
        },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('plain object')
    );

    assert.throws(
      () => adapter.normalizeRequest(
        {
          messages: [{ role: 'user', content: 'Test' }],
          providerOptions: { mistral: invalid }
        },
        { apiKey: 'key' }
      ),
      (err) => err instanceof InferenceError && err.code === INFERENCE_ERROR_CODES.CONFIG_ERROR && err.message.includes('plain object')
    );
  }
});

await runAsyncTest('14.2. GeminiAdapter handles finishReason: null safely without throwing malformedResponse', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [
        {
          content: { parts: [{ text: 'Response with null finishReason' }] },
          finishReason: null
        }
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 }
    }),
    { status: 200 }
  );

  try {
    const adapter = new GeminiAdapter({ defaultModel: 'gemini-4-carbon' });
    const result = await adapter.generateCompletion(
      { messages: [{ role: 'user', content: 'Hello' }] },
      { apiKey: 'key' }
    );

    assert.equal(result.text, 'Response with null finishReason');
    assert.equal(result.finishReason, 'unknown');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('14.3. GeminiAdapter rejects non-string truthy finishReason without throwing TypeError', async () => {
  const nonStringReasons = [true, 100, { state: 'DONE' }, [1, 2, 3]];

  for (const reason of nonStringReasons) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: 'Response text' }] },
            finishReason: reason
          }
        ]
      }),
      { status: 200 }
    );

    try {
      const adapter = new GeminiAdapter({ defaultModel: 'gemini-4-carbon' });
      await assert.rejects(
        () => adapter.generateCompletion(
          { messages: [{ role: 'user', content: 'Hello' }] },
          { apiKey: 'key' }
        ),
        (err) => {
          assert.ok(err instanceof InferenceError);
          assert.equal(err.code, INFERENCE_ERROR_CODES.MALFORMED_RESPONSE);
          assert.equal(err.status, 502);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

await runAsyncTest('14.4. GeminiAdapter certified model default is gemini-4-carbon', async () => {
  let capturedUrl = '';
  globalThis.fetch = async (url) => {
    capturedUrl = url;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: 'Gemini 4 Carbon response' }] },
            finishReason: 'STOP'
          }
        ]
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new GeminiAdapter();
    const result = await adapter.generateCompletion(
      { messages: [{ role: 'user', content: 'Analyze data' }] },
      { apiKey: 'key' }
    );

    assert.equal(result.model, 'gemini-4-carbon');
    assert.ok(capturedUrl.includes('gemini-4-carbon:generateContent'), 'Target endpoint must contain gemini-4-carbon');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await runAsyncTest('14.5. AnthropicAdapter certified model default is claude-sonnet-5-5', async () => {
  let capturedBody = null;
  globalThis.fetch = async (url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return new Response(
      JSON.stringify({
        content: [{ type: 'text', text: 'Claude Sonnet 5.5 response' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 12, output_tokens: 24 }
      }),
      { status: 200 }
    );
  };

  try {
    const adapter = new AnthropicAdapter();
    const result = await adapter.generateCompletion(
      { messages: [{ role: 'user', content: 'Perform analysis' }] },
      { apiKey: 'key' }
    );

    assert.equal(result.model, 'claude-sonnet-5-5');
    assert.equal(capturedBody.model, 'claude-sonnet-5-5');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// -------------------------------------------------------------------
// Summary
// -------------------------------------------------------------------
console.log('======================================================================');
console.log(`ADAPTERS TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (Total: ${passedTests + failedTests})`);
console.log('======================================================================');

if (failedTests > 0) {
  process.exit(1);
}

