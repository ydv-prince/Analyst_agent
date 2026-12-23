import { SUPPORTED_PROVIDERS } from '../../models/ApiKey.js';
import { InferenceError } from './InferenceError.js';
import { MistralAdapter } from './MistralAdapter.js';
import { OpenAIAdapter } from './OpenAIAdapter.js';
import { AnthropicAdapter } from './AnthropicAdapter.js';
import { GeminiAdapter } from './GeminiAdapter.js';

/**
 * Registry and factory for multi-provider inference adapters.
 * Strictly allowlists supported providers and prevents silent fallbacks or credential leakage.
 * Validates adapter instances during registration (P32-06).
 */
export class AdapterRegistry {
  /**
   * @param {Object} [config] - Optional configuration overrides per provider
   */
  constructor(config = {}) {
    this.adapters = new Map();
    this.config = config;

    // Initialize default instances for supported providers
    this.registerAdapter('mistral', new MistralAdapter(config.mistral || {}));
    this.registerAdapter('openai', new OpenAIAdapter(config.openai || {}));
    this.registerAdapter('anthropic', new AnthropicAdapter(config.anthropic || {}));
    this.registerAdapter('gemini', new GeminiAdapter(config.gemini || {}));
  }

  /**
   * Registers or overrides an adapter instance for a supported provider.
   * STRICT: Validates that the adapter implements generateCompletion and matches provider identity (P32-06).
   */
  registerAdapter(provider, adapter) {
    if (!provider || typeof provider !== 'string' || !provider.trim()) {
      throw InferenceError.configError('Provider identifier must be a valid non-empty string.');
    }
    const normalized = provider.toLowerCase().trim();
    if (!SUPPORTED_PROVIDERS.includes(normalized)) {
      throw InferenceError.configError(
        `Cannot register adapter for unsupported provider '${provider}'. Supported providers are: ${SUPPORTED_PROVIDERS.join(', ')}.`
      );
    }

    // P32-06: Strict validation of adapter instance
    if (!adapter || typeof adapter !== 'object') {
      throw InferenceError.configError(
        `Adapter for provider '${normalized}' must be a non-null object.`
      );
    }

    if (typeof adapter.generateCompletion !== 'function') {
      throw InferenceError.configError(
        `Adapter for provider '${normalized}' must implement a callable generateCompletion() method.`
      );
    }

    // P32-06 & P32-R02: Require and validate adapter provider identity
    if (typeof adapter.provider !== 'string' || !adapter.provider.trim()) {
      throw InferenceError.configError(
        `Adapter for provider '${normalized}' must declare a non-empty string 'provider' property.`
      );
    }

    const adapterProvider = adapter.provider.toLowerCase().trim();
    if (adapterProvider !== normalized) {
      throw InferenceError.configError(
        `Provider identity mismatch: adapter declares provider '${adapter.provider}', but was registered as '${normalized}'.`
      );
    }

    this.adapters.set(normalized, adapter);
  }

  /**
   * Checks whether a provider identifier is supported.
   */
  isSupported(provider) {
    if (!provider || typeof provider !== 'string') return false;
    return SUPPORTED_PROVIDERS.includes(provider.toLowerCase().trim());
  }

  /**
   * Returns list of supported provider identifiers.
   */
  getSupportedProviders() {
    return [...SUPPORTED_PROVIDERS];
  }

  /**
   * Resolves an adapter for a given provider.
   * STRICT: Throws CONFIG_ERROR if provider is unknown or unsupported.
   * Never falls back to a default or alternative provider.
   */
  getAdapter(provider) {
    if (!provider || typeof provider !== 'string' || !provider.trim()) {
      throw InferenceError.configError(
        `Provider identifier is required. Supported providers are: ${SUPPORTED_PROVIDERS.join(', ')}.`
      );
    }

    const normalized = provider.toLowerCase().trim();

    if (!SUPPORTED_PROVIDERS.includes(normalized)) {
      throw InferenceError.configError(
        `Unsupported AI provider '${provider}'. Supported providers are: ${SUPPORTED_PROVIDERS.join(', ')}.`,
        normalized
      );
    }

    const adapter = this.adapters.get(normalized);
    if (!adapter) {
      throw InferenceError.configError(
        `No adapter registered for supported provider '${normalized}'.`,
        normalized
      );
    }

    return adapter;
  }
}

// Default singleton registry instance pre-configured with certified active model defaults
export const defaultRegistry = new AdapterRegistry({
  mistral: { defaultModel: 'mistral-large-latest' },
  openai: { defaultModel: 'gpt-4o' }
});

export default defaultRegistry;
