import { InferenceError, INFERENCE_ERROR_CODES } from './InferenceError.js';

const ALLOWED_REQUEST_FIELDS = [
  'messages',
  'model',
  'systemInstruction',
  'temperature',
  'maxTokens',
  'timeoutMs',
  'providerOptions'
];

export const SUPPORTED_PROVIDER_OPTIONS = {
  mistral: {
    safe_prompt: (v) => typeof v === 'boolean',
    random_seed: (v) => Number.isInteger(v) && v >= 0
  },
  openai: {
    user: (v) => typeof v === 'string' && v.trim().length > 0,
    seed: (v) => Number.isInteger(v)
  },
  anthropic: {
    top_k: (v) => Number.isInteger(v) && v > 0
  },
  gemini: {
    topK: (v) => Number.isInteger(v) && v > 0
  }
};

export const SECURITY_SENSITIVE_KEYS = [
  'apikey',
  'api_key',
  'key',
  'token',
  'headers',
  'header',
  'url',
  'endpoint',
  'baseurl',
  'base_url',
  'signal',
  'timeout',
  'timeoutms',
  'model',
  'messages',
  'auth',
  'authorization'
];

/**
 * Strictly checks whether a value is a plain object (ordinary object or null-prototype object).
 * Rejects primitives, arrays, null, Date, RegExp, Maps, Sets, and class instances with custom prototypes.
 *
 * @param {*} val
 * @returns {boolean}
 */
export function isPlainObject(val) {
  if (val === null || typeof val !== 'object') {
    return false;
  }
  if (Object.prototype.toString.call(val) !== '[object Object]') {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Normalizes finish reason across providers to a consistent enum.
 * Supported values: 'stop', 'length', 'content_filter', 'unknown'.
 */
export function normalizeFinishReason(reason) {
  if (!reason || typeof reason !== 'string') return 'unknown';
  const lower = reason.toLowerCase();
  if (lower === 'stop' || lower === 'end_turn' || lower === 'stop_sequence') return 'stop';
  if (lower === 'length' || lower === 'max_tokens' || lower === 'max_output_tokens') return 'length';
  if (
    lower === 'content_filter' ||
    lower === 'safety' ||
    lower === 'blocked' ||
    lower === 'recitation' ||
    lower === 'blocklist' ||
    lower === 'prohibited_content' ||
    lower === 'spii'
  ) {
    return 'content_filter';
  }
  return 'unknown';
}

/**
 * Validates provider-specific options against the certified allowlist for the target provider.
 * Rejects non-plain objects, security-sensitive overrides, cross-provider namespaces, and unknown keys.
 *
 * @param {string} provider - Normalized provider identifier
 * @param {*} providerOptions - Raw providerOptions payload
 * @returns {Object} Validated provider-specific options object
 */
export function validateProviderOptions(provider, providerOptions) {
  const normalizedProvider = typeof provider === 'string' ? provider.toLowerCase().trim() : '';
  const validatedProviderOptions = {};

  if (providerOptions === undefined || providerOptions === null) {
    return validatedProviderOptions;
  }

  if (!isPlainObject(providerOptions)) {
    throw InferenceError.configError(
      `providerOptions for provider '${normalizedProvider}' must be a plain object.`,
      normalizedProvider
    );
  }

  const topKeys = Object.keys(providerOptions);
  if (topKeys.length === 0) {
    return validatedProviderOptions;
  }

  for (const topKey of topKeys) {
    const lowerKey = topKey.toLowerCase().trim();
    if (SECURITY_SENSITIVE_KEYS.includes(lowerKey)) {
      throw InferenceError.configError(
        `Security-sensitive parameter '${topKey}' cannot be specified via providerOptions.`,
        normalizedProvider
      );
    }
    if (lowerKey !== normalizedProvider) {
      if (['mistral', 'openai', 'anthropic', 'gemini'].includes(lowerKey)) {
        throw InferenceError.configError(
          `Cross-provider options for '${topKey}' cannot be used with adapter '${normalizedProvider}'.`,
          normalizedProvider
        );
      }
      throw InferenceError.configError(
        `providerOptions must be namespaced under '${normalizedProvider}'. Unexpected key '${topKey}'.`,
        normalizedProvider
      );
    }

    const rawOptions = providerOptions[topKey];
    if (!isPlainObject(rawOptions)) {
      throw InferenceError.configError(
        `providerOptions.${topKey} must be a plain object.`,
        normalizedProvider
      );
    }

    const supported = SUPPORTED_PROVIDER_OPTIONS[normalizedProvider] || {};
    const supportedKeys = Object.keys(supported);
    const nestedKeys = Object.keys(rawOptions);

    for (const optKey of nestedKeys) {
      const lowerOptKey = optKey.toLowerCase().trim();
      if (SECURITY_SENSITIVE_KEYS.includes(lowerOptKey)) {
        throw InferenceError.configError(
          `Security-sensitive parameter '${optKey}' cannot be specified via providerOptions.`,
          normalizedProvider
        );
      }
      if (!supportedKeys.includes(optKey)) {
        throw InferenceError.configError(
          `Unsupported provider option '${optKey}' for provider '${normalizedProvider}'. Supported options: ${supportedKeys.join(', ')}.`,
          normalizedProvider
        );
      }
      const validator = supported[optKey];
      const optVal = rawOptions[optKey];
      if (!validator(optVal)) {
        throw InferenceError.configError(
          `Invalid value for provider option '${optKey}' on provider '${normalizedProvider}'.`,
          normalizedProvider
        );
      }
      validatedProviderOptions[optKey] = optVal;
    }
  }

  return validatedProviderOptions;
}

/**
 * Abstract Base Class for multi-provider inference adapters.
 * Implements deterministic parameter validation, credential verification,
 * request pre-processing, full lifecycle execution, and safe metadata construction.
 */
export class BaseAdapter {
  /**
   * @param {string} provider - Provider identifier ('mistral', 'openai', 'anthropic', 'gemini')
   * @param {Object} [config] - Adapter configuration
   * @param {string} [config.defaultModel] - Optional default model identifier
   * @param {number} [config.timeoutMs] - Default timeout in milliseconds (default: 60000)
   */
  constructor(provider, config = {}) {
    if (!provider || typeof provider !== 'string') {
      throw new Error('Adapter must be instantiated with a valid provider identifier.');
    }
    this.provider = provider.toLowerCase().trim();
    this.defaultModel = typeof config.defaultModel === 'string' && config.defaultModel.trim()
      ? config.defaultModel.trim()
      : null;
    this.defaultTimeoutMs = typeof config.timeoutMs === 'number' && config.timeoutMs > 0
      ? config.timeoutMs
      : 60000;
  }

  /**
   * Resolves the target model without silent substitution.
   * Throws explicit CONFIG_ERROR if neither request model nor configured defaultModel exists.
   */
  resolveModel(request) {
    const requestedModel = request?.model;
    if (requestedModel !== undefined && requestedModel !== null) {
      if (typeof requestedModel !== 'string' || !requestedModel.trim()) {
        throw InferenceError.configError(
          `Invalid model identifier specified for provider '${this.provider}'. Model must be a non-empty string.`,
          this.provider
        );
      }
      return requestedModel.trim();
    }

    if (this.defaultModel) {
      return this.defaultModel;
    }

    throw InferenceError.configError(
      `Model identifier must be explicitly specified for provider '${this.provider}'. Neither request model nor adapter defaultModel was configured.`,
      this.provider
    );
  }

  /**
   * Validates explicit credential presence.
   * STRICT: Never reads process.env or falls back to shared credentials.
   */
  validateApiKey(options) {
    const key = options?.apiKey;
    if (!key || typeof key !== 'string' || !key.trim()) {
      throw InferenceError.missingCredentials(this.provider);
    }
    return key.trim();
  }

  /**
   * Validates and normalizes request parameters into a consistent structure.
   * STRICT: Rejects any unsupported generation or top-level request parameters (P32-02).
   */
  normalizeRequest(request, options) {
    const apiKey = this.validateApiKey(options);

    if (!isPlainObject(request)) {
      throw InferenceError.configError('Inference request payload must be a plain object.', this.provider);
    }

    // 1. P32-02: Strictly reject unknown generation or request parameters
    const requestKeys = Object.keys(request);
    for (const key of requestKeys) {
      if (!ALLOWED_REQUEST_FIELDS.includes(key)) {
        throw InferenceError.configError(
          `Unsupported request parameter '${key}'. Allowed parameters: ${ALLOWED_REQUEST_FIELDS.join(', ')}.`,
          this.provider
        );
      }
    }

    // 2. Validate providerOptions if provided (P32-R01 & Hardening)
    const validatedProviderOptions = validateProviderOptions(this.provider, request.providerOptions);

    // 3. Resolve model
    const resolvedModel = this.resolveModel(request);

    // 4. Validate messages array
    if (!Array.isArray(request.messages) || request.messages.length === 0) {
      throw InferenceError.configError('Messages must be a non-empty array of message objects.', this.provider);
    }

    // 5. Validate individual messages and extract system instructions deterministically
    const systemInstructionParts = [];
    if (typeof request.systemInstruction === 'string' && request.systemInstruction.trim()) {
      systemInstructionParts.push(request.systemInstruction.trim());
    }

    const chatMessages = [];
    const ALLOWED_ROLES = ['system', 'user', 'assistant'];

    for (let i = 0; i < request.messages.length; i++) {
      const msg = request.messages[i];
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        throw InferenceError.configError(`Message at index ${i} must be a valid message object.`, this.provider);
      }
      if (!ALLOWED_ROLES.includes(msg.role)) {
        throw InferenceError.configError(
          `Message at index ${i} has unauthorized role '${msg.role}'. Allowed roles: ${ALLOWED_ROLES.join(', ')}.`,
          this.provider
        );
      }
      if (typeof msg.content !== 'string') {
        throw InferenceError.configError(`Message at index ${i} content must be a string.`, this.provider);
      }

      if (msg.role === 'system') {
        if (msg.content.trim()) {
          systemInstructionParts.push(msg.content.trim());
        }
      } else {
        chatMessages.push({
          role: msg.role,
          content: msg.content
        });
      }
    }

    // Ensure at least one user or assistant message is provided
    if (chatMessages.length === 0) {
      throw InferenceError.configError(
        'At least one user or assistant message must be provided in conversation history.',
        this.provider
      );
    }

    // Combine all system instructions in order of appearance
    const combinedSystemInstruction = systemInstructionParts.length > 0
      ? systemInstructionParts.join('\n\n')
      : null;

    // 6. Validate optional generation parameters
    let temperature;
    if (request.temperature !== undefined && request.temperature !== null) {
      if (typeof request.temperature !== 'number' || isNaN(request.temperature) || request.temperature < 0 || request.temperature > 2) {
        throw InferenceError.configError(
          `Temperature for provider '${this.provider}' must be a number between 0.0 and 2.0.`,
          this.provider
        );
      }
      temperature = request.temperature;
    }

    let maxTokens;
    if (request.maxTokens !== undefined && request.maxTokens !== null) {
      if (typeof request.maxTokens !== 'number' || !Number.isInteger(request.maxTokens) || request.maxTokens <= 0) {
        throw InferenceError.configError(
          `maxTokens for provider '${this.provider}' must be a positive integer.`,
          this.provider
        );
      }
      maxTokens = request.maxTokens;
    }

    let timeoutMs = this.defaultTimeoutMs;
    if (request.timeoutMs !== undefined && request.timeoutMs !== null) {
      if (typeof request.timeoutMs !== 'number' || !Number.isInteger(request.timeoutMs) || request.timeoutMs <= 0) {
        throw InferenceError.configError(
          `timeoutMs for provider '${this.provider}' must be a positive integer.`,
          this.provider
        );
      }
      timeoutMs = request.timeoutMs;
    }

    return {
      apiKey,
      resolvedModel,
      combinedSystemInstruction,
      chatMessages,
      temperature,
      maxTokens,
      timeoutMs,
      providerOptions: validatedProviderOptions
    };
  }

  /**
   * P32-03: Executes HTTP request with full lifecycle error normalization.
   * Guards fetch invocation, body streaming/reading, and JSON parsing in a unified boundary.
   */
  async executeHttpRequest(url, fetchOptions, timeoutMs, apiKey) {
    let response;
    let rawBody;

    try {
      response = await fetch(url, {
        ...fetchOptions,
        signal: AbortSignal.timeout(timeoutMs)
      });
      rawBody = await response.text();
    } catch (networkOrTimeoutErr) {
      if (networkOrTimeoutErr.name === 'TimeoutError' || networkOrTimeoutErr.name === 'AbortError') {
        throw InferenceError.timeout(this.provider, timeoutMs, apiKey);
      }
      throw InferenceError.networkError(this.provider, apiKey);
    }

    if (!response.ok) {
      throw InferenceError.fromHttpStatus(this.provider, response.status, rawBody, apiKey);
    }

    if (!rawBody || !rawBody.trim()) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    try {
      return JSON.parse(rawBody);
    } catch {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }
  }

  /**
   * Validates generated text from upstream responses.
   * Rejects missing, non-string, or empty text.
   */
  validateGeneratedText(text, apiKey) {
    if (typeof text !== 'string') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }
    if (!text.trim()) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }
    return text;
  }

  /**
   * Constructs safe normalized response metadata.
   * STRICT: Never attaches raw upstream response bodies.
   */
  buildNormalizedResponse({ model, text, finishReason, usage, safeMetadata = {} }) {
    return {
      provider: this.provider,
      model,
      text,
      finishReason: normalizeFinishReason(finishReason),
      usage: {
        promptTokens: typeof usage?.promptTokens === 'number' ? usage.promptTokens : undefined,
        completionTokens: typeof usage?.completionTokens === 'number' ? usage.completionTokens : undefined,
        totalTokens: typeof usage?.totalTokens === 'number' ? usage.totalTokens : undefined
      },
      metadata: {
        provider: this.provider,
        model,
        ...safeMetadata
      }
    };
  }

  /**
   * Abstract inference execution method to be implemented by concrete adapters.
   *
   * @param {Object} request - Normalized request object
   * @param {Object} options - Adapter options containing explicit { apiKey }
   * @returns {Promise<NormalizedResponse>}
   */
  async generateCompletion(request, options) {
    throw new Error(`generateCompletion() must be implemented by adapter '${this.provider}'.`);
  }
}

export default BaseAdapter;
