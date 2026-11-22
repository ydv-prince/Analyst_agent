/**
 * Opt-In Live Provider Certification Script
 * Analyst Agent v2 - Phase 3.4 Stage 3
 *
 * This test suite is strictly OPT-IN. It connects to live upstream provider endpoints
 * using explicit user-supplied credentials provided via environment variables.
 *
 * It is deliberately excluded from default `npm test` and `npm run test:server`.
 *
 * To run:
 *   RUN_LIVE_CERTIFICATION=true \
 *   LIVE_MISTRAL_API_KEY="your-mistral-key" \
 *   LIVE_OPENAI_API_KEY="your-openai-key" \
 *   LIVE_GEMINI_API_KEY="your-gemini-key" \
 *   LIVE_ANTHROPIC_API_KEY="your-anthropic-key" \
 *   node server/test/live_certification.js
 */

import assert from 'node:assert';
import { validateProviderKey } from '../src/services/providerValidation.js';
import { MistralAdapter } from '../src/services/adapters/MistralAdapter.js';
import { OpenAIAdapter } from '../src/services/adapters/OpenAIAdapter.js';
import { GeminiAdapter } from '../src/services/adapters/GeminiAdapter.js';
import { AnthropicAdapter } from '../src/services/adapters/AnthropicAdapter.js';

// Strict Safety Guard: Never execute live calls unless explicitly opted-in
if (process.env.RUN_LIVE_CERTIFICATION !== 'true') {
  console.log('='.repeat(70));
  console.log('LIVE PROVIDER CERTIFICATION: SKIPPED (OPT-IN ONLY)');
  console.log('='.repeat(70));
  console.log('Live provider certification was not requested.');
  console.log('To run live certification, execute with:');
  console.log('  RUN_LIVE_CERTIFICATION=true LIVE_<PROVIDER>_API_KEY="..." node server/test/live_certification.js');
  console.log('='.repeat(70));
  process.exit(0);
}

const PROVIDER_CONFIGS = [
  {
    provider: 'mistral',
    envKey: 'LIVE_MISTRAL_API_KEY',
    model: 'mistral-large-latest',
    adapterFactory: () => new MistralAdapter({ defaultModel: 'mistral-large-latest' })
  },
  {
    provider: 'openai',
    envKey: 'LIVE_OPENAI_API_KEY',
    model: 'gpt-4o',
    adapterFactory: () => new OpenAIAdapter({ defaultModel: 'gpt-4o' })
  },
  {
    provider: 'gemini',
    envKey: 'LIVE_GEMINI_API_KEY',
    model: 'gemini-4-carbon',
    adapterFactory: () => new GeminiAdapter({ defaultModel: 'gemini-4-carbon' })
  },
  {
    provider: 'anthropic',
    envKey: 'LIVE_ANTHROPIC_API_KEY',
    model: 'claude-sonnet-5-5',
    adapterFactory: () => new AnthropicAdapter({ defaultModel: 'claude-sonnet-5-5' })
  }
];

let passed = 0;
let failed = 0;
let skipped = 0;

async function runLiveCertification() {
  console.log('='.repeat(70));
  console.log('PHASE 3.4 STAGE 3: OPT-IN LIVE PROVIDER CERTIFICATION SUITE');
  console.log('='.repeat(70));

  let keysConfiguredCount = 0;

  for (const config of PROVIDER_CONFIGS) {
    const rawKey = process.env[config.envKey]?.trim();

    if (!rawKey) {
      console.log(`[SKIP] Provider '${config.provider}': ${config.envKey} is not set.`);
      skipped++;
      continue;
    }

    keysConfiguredCount++;
    console.log(`\n--- Certifying Provider: ${config.provider.toUpperCase()} (${config.model}) ---`);

    // 1. Live Provider Key Validation Probe
    try {
      console.log(`[RUN] Validating '${config.provider}' key with official endpoint...`);
      const validationResult = await validateProviderKey(config.provider, rawKey);

      assert.strictEqual(
        validationResult.status,
        'verified',
        `Provider '${config.provider}' validation status must be 'verified', received: ${validationResult.status} (${validationResult.message})`
      );
      assert.strictEqual(validationResult.valid, true);

      // Verify zero secret leakage in validation response object
      const serializedValidation = JSON.stringify(validationResult);
      assert.ok(
        !serializedValidation.includes(rawKey),
        `Zero secret leakage: validation result must not contain raw key material.`
      );

      console.log(`[PASS] ${config.provider}: Live Key Validation Probe Verified`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${config.provider}: Live Key Validation Failed - ${err.message}`);
      failed++;
      continue; // Skip inference if validation failed
    }

    // 2. Minimal Inference Execution
    try {
      console.log(`[RUN] Executing minimal inference with model '${config.model}'...`);
      const adapter = config.adapterFactory();
      const response = await adapter.generateCompletion(
        {
          model: config.model,
          messages: [{ role: 'user', content: 'Respond with strictly the single word: CERTIFIED' }]
        },
        { apiKey: rawKey }
      );

      assert.strictEqual(response.provider, config.provider);
      assert.strictEqual(response.model, config.model);
      assert.ok(typeof response.text === 'string' && response.text.trim().length > 0, 'Must return non-empty text');
      assert.ok(typeof response.finishReason === 'string', 'finishReason must be normalized string');

      // Verify zero secret leakage in response object
      const serializedResponse = JSON.stringify(response);
      assert.ok(
        !serializedResponse.includes(rawKey),
        `Zero secret leakage: response object must not contain raw key material.`
      );

      console.log(`[PASS] ${config.provider}: Live Inference Completed Successfully (Output: "${response.text.trim().slice(0, 30)}")`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${config.provider}: Live Inference Failed - ${err.message}`);
      failed++;
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log(`LIVE CERTIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED, ${skipped} SKIPPED`);
  console.log('='.repeat(70));

  if (keysConfiguredCount === 0) {
    console.log('Note: Zero provider keys were configured. All live provider probes were safely skipped.');
  }

  process.exit(failed > 0 ? 1 : 0);
}

runLiveCertification().catch((err) => {
  console.error('Fatal live certification error:', err);
  process.exit(1);
});
