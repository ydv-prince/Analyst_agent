import { sanitizeMessage } from '../providerValidation.js';

export const INFERENCE_ERROR_CODES = {
  CONFIG_ERROR: 'CONFIG_ERROR',
  MISSING_CREDENTIALS: 'MISSING_CREDENTIALS',
  AUTH_FAILED: 'AUTH_FAILED',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  RATE_LIMITED: 'RATE_LIMITED',
  INVALID_REQUEST: 'INVALID_REQUEST',
  CONTEXT_LENGTH_EXCEEDED: 'CONTEXT_LENGTH_EXCEEDED',
  CONTENT_FILTER: 'CONTENT_FILTER',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  TIMEOUT: 'TIMEOUT',
  MALFORMED_RESPONSE: 'MALFORMED_RESPONSE',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR'
};

export const STANDARD_PUBLIC_MESSAGES = {
  CONFIG_ERROR: 'Invalid inference configuration or request parameters.',
  MISSING_CREDENTIALS: 'API credentials are required and must be explicitly provided.',
  AUTH_FAILED: 'Authentication failed with the upstream AI provider. Please verify your credentials.',
  PERMISSION_DENIED: 'Permission denied by the upstream AI provider for the requested model or operation.',
  RATE_LIMITED: 'Upstream rate limit or usage quota exceeded. Please retry later.',
  INVALID_REQUEST: 'The request format or parameters were rejected by the upstream AI provider.',
  CONTEXT_LENGTH_EXCEEDED: 'The conversation context exceeds the maximum token length supported by this model.',
  CONTENT_FILTER: 'The request or response was blocked by upstream safety and content moderation filters.',
  PROVIDER_UNAVAILABLE: 'The upstream AI service is temporarily unavailable. Please retry later.',
  NETWORK_ERROR: 'Network communication with the upstream AI provider failed.',
  TIMEOUT: 'The inference request timed out waiting for the upstream provider.',
  MALFORMED_RESPONSE: 'Invalid, malformed, or empty response received from the upstream provider.',
  UNKNOWN_ERROR: 'An unexpected error occurred during inference execution.'
};

export const ALLOWED_CONTENT_FILTER_REASONS = [
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'OTHER',
  'CONTENT_FILTER'
];

/**
 * Strips raw secrets, authorization headers, and token-like patterns from any string.
 *
 * @param {string|object} input - Text or object to sanitize
 * @param {string} [rawKey] - Raw API key to explicitly excise
 * @returns {string} Sanitized string
 */
export function sanitizeDiagnostics(input, rawKey) {
  if (input === null || input === undefined) return '';
  let text = typeof input === 'string' ? input : JSON.stringify(input);

  // Apply baseline providerValidation sanitizer
  text = sanitizeMessage(text, rawKey);

  // Additional defense-in-depth sanitization:
  // Redact general API key formats (e.g. OpenAI sk-..., Anthropic sk-ant-..., Google AIzaSy...)
  text = text.replace(/sk-[a-zA-Z0-9_\-\.]{15,}/gi, 'sk-[REDACTED]');
  text = text.replace(/AIzaSy[a-zA-Z0-9_\-]{20,}/g, 'AIzaSy[REDACTED]');
  text = text.replace(/anthropic-version:\s*[^\s,]+/gi, 'anthropic-version: [REDACTED]');
  text = text.replace(/authorization:\s*[^\s,]+/gi, 'Authorization: [REDACTED]');

  // Strip HTML error page tags (e.g. from cloud reverse proxies / 502 HTML pages)
  text = text.replace(/<[^>]*>/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();

  return text;
}

/**
 * Standard normalized error representation for all AI inference adapters.
 * Strictly separates public error messages from internal diagnostic information.
 * Guarantees zero credential, prompt, or raw provider payload leakage.
 */
export class InferenceError extends Error {
  /**
   * @param {string} [message] - Safe public error description
   * @param {string} [code] - Standardized error code from INFERENCE_ERROR_CODES
   * @param {Object} [options] - Additional error options
   * @param {string} [options.provider] - Provider identifier ('mistral', 'openai', 'anthropic', 'gemini')
   * @param {number} [options.status] - Corresponding HTTP status code (400, 401, 403, 429, 500, 502, 504)
   * @param {string} [options.apiKey] - Raw API key used in call (for explicit redaction)
   * @param {string} [options.reasonCategory] - Allowlisted safe diagnostic category (never raw bodies)
   */
  constructor(message, code = INFERENCE_ERROR_CODES.UNKNOWN_ERROR, options = {}) {
    const validCode = Object.values(INFERENCE_ERROR_CODES).includes(code)
      ? code
      : INFERENCE_ERROR_CODES.UNKNOWN_ERROR;

    const rawKey = options.apiKey || '';
    // Public message: use provided sanitized message or fall back to standard safe message
    const publicMsg = message && typeof message === 'string' && message.trim()
      ? sanitizeDiagnostics(message, rawKey)
      : STANDARD_PUBLIC_MESSAGES[validCode] || STANDARD_PUBLIC_MESSAGES.UNKNOWN_ERROR;

    super(publicMsg);
    this.name = 'InferenceError';
    this.code = validCode;
    this.provider = options.provider ? String(options.provider).toLowerCase().trim() : 'unknown';
    this.status = typeof options.status === 'number' ? options.status : 500;

    // Allowlisted, non-sensitive category for internal diagnostics (e.g. 'CONTEXT_LENGTH', 'SAFETY')
    if (options.reasonCategory && typeof options.reasonCategory === 'string') {
      this.reasonCategory = sanitizeDiagnostics(options.reasonCategory, rawKey);
    }

    // Sanitize stack trace if present
    if (this.stack) {
      this.stack = sanitizeDiagnostics(this.stack, rawKey);
    }
  }

  /**
   * Factory method for missing or empty credentials.
   */
  static missingCredentials(provider) {
    return new InferenceError(
      STANDARD_PUBLIC_MESSAGES.MISSING_CREDENTIALS,
      INFERENCE_ERROR_CODES.MISSING_CREDENTIALS,
      { provider, status: 401 }
    );
  }

  /**
   * Factory method for configuration errors.
   */
  static configError(message, provider = 'unknown') {
    return new InferenceError(
      message || STANDARD_PUBLIC_MESSAGES.CONFIG_ERROR,
      INFERENCE_ERROR_CODES.CONFIG_ERROR,
      { provider, status: 400 }
    );
  }

  /**
   * Factory method for timeout errors.
   */
  static timeout(provider, timeoutMs, apiKey) {
    return new InferenceError(
      STANDARD_PUBLIC_MESSAGES.TIMEOUT,
      INFERENCE_ERROR_CODES.TIMEOUT,
      { provider, status: 504, apiKey, reasonCategory: `TIMEOUT_${timeoutMs}MS` }
    );
  }

  /**
   * Factory method for network or socket connectivity failures.
   */
  static networkError(provider, apiKey) {
    return new InferenceError(
      STANDARD_PUBLIC_MESSAGES.NETWORK_ERROR,
      INFERENCE_ERROR_CODES.NETWORK_ERROR,
      { provider, status: 502, apiKey }
    );
  }

  /**
   * Factory method for malformed, non-JSON, or empty responses from provider.
   */
  static malformedResponse(provider, apiKey) {
    return new InferenceError(
      STANDARD_PUBLIC_MESSAGES.MALFORMED_RESPONSE,
      INFERENCE_ERROR_CODES.MALFORMED_RESPONSE,
      { provider, status: 502, apiKey }
    );
  }

  /**
   * Factory method for safety / content filter rejections (P32-04, P32-R03).
   * Strictly allowlists internal reason categories; never exposes arbitrary provider text.
   */
  static contentFilter(provider, blockReason, apiKey) {
    const rawReason = blockReason ? String(blockReason).toUpperCase().trim() : 'CONTENT_FILTER';
    const safeReason = ALLOWED_CONTENT_FILTER_REASONS.includes(rawReason) ? rawReason : 'CONTENT_FILTER';
    return new InferenceError(
      STANDARD_PUBLIC_MESSAGES.CONTENT_FILTER,
      INFERENCE_ERROR_CODES.CONTENT_FILTER,
      {
        provider,
        status: 400,
        apiKey,
        reasonCategory: safeReason
      }
    );
  }

  /**
   * Maps upstream HTTP error responses to standardized, safe InferenceError instances.
   * STRICT: Never exposes raw provider response bodies or arbitrary messages in public fields.
   */
  static fromHttpStatus(provider, status, rawErrorText, apiKey) {
    const rawStr = typeof rawErrorText === 'string'
      ? rawErrorText
      : (rawErrorText?.message || rawErrorText?.error?.message || '');

    const isContextLength = /context[_\s-]?length|maximum[_\s-]?context|token[_\s-]?limit|max[_\s-]?tokens|too_many_tokens/i.test(rawStr);
    const isSafety = /safety|blocked|harmful|policy|content[_\s-]?filter/i.test(rawStr);

    let code;
    let mappedStatus;
    let reasonCategory;

    if (status === 401) {
      code = INFERENCE_ERROR_CODES.AUTH_FAILED;
      mappedStatus = 401;
      reasonCategory = 'UPSTREAM_AUTH_FAILED';
    } else if (status === 403) {
      code = INFERENCE_ERROR_CODES.PERMISSION_DENIED;
      mappedStatus = 403;
      reasonCategory = 'UPSTREAM_PERMISSION_DENIED';
    } else if (status === 429) {
      code = INFERENCE_ERROR_CODES.RATE_LIMITED;
      mappedStatus = 429;
      reasonCategory = 'UPSTREAM_RATE_LIMITED';
    } else if (status === 400) {
      if (isContextLength) {
        code = INFERENCE_ERROR_CODES.CONTEXT_LENGTH_EXCEEDED;
        mappedStatus = 400;
        reasonCategory = 'CONTEXT_LENGTH_EXCEEDED';
      } else if (isSafety) {
        code = INFERENCE_ERROR_CODES.CONTENT_FILTER;
        mappedStatus = 400;
        reasonCategory = 'CONTENT_FILTER';
      } else {
        code = INFERENCE_ERROR_CODES.INVALID_REQUEST;
        mappedStatus = 400;
        reasonCategory = 'INVALID_REQUEST';
      }
    } else if (status === 404) {
      code = INFERENCE_ERROR_CODES.CONFIG_ERROR;
      mappedStatus = 404;
      reasonCategory = 'MODEL_NOT_FOUND';
    } else if (status >= 500 && status <= 599) {
      code = INFERENCE_ERROR_CODES.PROVIDER_UNAVAILABLE;
      mappedStatus = 502;
      reasonCategory = `UPSTREAM_${status}`;
    } else {
      code = INFERENCE_ERROR_CODES.UNKNOWN_ERROR;
      mappedStatus = status >= 400 && status < 600 ? status : 502;
      reasonCategory = `HTTP_${status}`;
    }

    return new InferenceError(STANDARD_PUBLIC_MESSAGES[code], code, {
      provider,
      status: mappedStatus,
      apiKey,
      reasonCategory
    });
  }

  /**
   * Safe serialization: strictly returns public, non-sensitive fields.
   * Guarantees zero credential, prompt, or raw upstream body leakage in client-facing JSON.
   */
  toJSON() {
    return {
      name: this.name,
      code: this.code,
      provider: this.provider,
      status: this.status,
      message: this.message
    };
  }
}

export default InferenceError;
