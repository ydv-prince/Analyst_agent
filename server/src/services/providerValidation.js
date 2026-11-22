const VALIDATION_TIMEOUT_MS = 6000;

export const SUPPORTED_PROVIDERS = ['mistral', 'gemini', 'openai', 'anthropic'];

export const PROVIDER_MODEL_PATTERNS = {
  mistral: [/^mistral/i, /^codestral/i, /^pixtral/i, /^ministral/i, /^open-mistral/i, /^open-mixtral/i],
  openai: [/^gpt-/i, /^o1/i, /^o3/i, /^chatgpt-/i, /^text-embedding-/i, /^dall-e/i],
  anthropic: [/^claude/i],
  gemini: [/^gemini/i, /^models\/gemini/i]
};

export const MODEL_CATALOGUE = {
  'mistral-large-latest': { provider: 'mistral', enabled: true, status: 'verified' },
  'mistral-small-latest': { provider: 'mistral', enabled: false, status: 'provisional' },
  'codestral-latest': { provider: 'mistral', enabled: false, status: 'provisional' },
  'gpt-4o': { provider: 'openai', enabled: true, status: 'verified' },
  'gpt-4o-mini': { provider: 'openai', enabled: false, status: 'provisional' },
  'o1-preview': { provider: 'openai', enabled: false, status: 'provisional' },
  'o1-mini': { provider: 'openai', enabled: false, status: 'provisional' },
  'gemini-4-carbon': { provider: 'gemini', enabled: true, status: 'verified' },
  'gemini-4-hydrogen': { provider: 'gemini', enabled: false, status: 'provisional' },
  'gemini-3.8-flash': { provider: 'gemini', enabled: false, status: 'provisional' },
  'gemini-1.5-pro': { provider: 'gemini', enabled: false, status: 'retired' },
  'gemini-1.5-flash': { provider: 'gemini', enabled: false, status: 'retired' },
  'claude-sonnet-5-5': { provider: 'anthropic', enabled: true, status: 'verified' },
  'claude-haiku-5-5': { provider: 'anthropic', enabled: false, status: 'provisional' },
  'claude-opus-5-5': { provider: 'anthropic', enabled: false, status: 'provisional' },
  'claude-3-7-sonnet-20250219': { provider: 'anthropic', enabled: false, status: 'retired' },
  'claude-3-5-sonnet-20241022': { provider: 'anthropic', enabled: false, status: 'retired' },
  'claude-3-5-haiku-20241022': { provider: 'anthropic', enabled: false, status: 'retired' },
  'claude-3-opus-20240229': { provider: 'anthropic', enabled: false, status: 'legacy' }
};

/**
 * Checks whether a model is currently active, supported, and eligible for configuration.
 * Only models explicitly marked enabled: true in MODEL_CATALOGUE evaluate to true.
 *
 * @param {string} provider - Provider identifier string
 * @param {string} model - Model identifier string
 * @returns {boolean} True if model belongs to provider and is enabled
 */
export function isModelEligible(provider, model) {
  if (!provider || !model || typeof provider !== 'string' || typeof model !== 'string') return false;
  const normalizedProvider = provider.toLowerCase().trim();
  const trimmedModel = model.trim();
  const entry = MODEL_CATALOGUE[trimmedModel];
  if (!entry) return false;
  return entry.provider === normalizedProvider && entry.enabled === true;
}

/**
 * Syntactic validation checking if a model string belongs to a provider's pattern family.
 */
export function isValidProviderModel(provider, model) {
  return isModelCompatibleWithProvider(model, provider);
}

/**
 * Checks whether a model identifier is known to belong to a specific provider.
 * Returns false if the model matches known patterns for another provider.
 *
 * @param {string} model - Model identifier string
 * @param {string} provider - Provider identifier string
 * @returns {boolean} True if model matches provider pattern and no conflicting provider pattern
 */
export function isModelCompatibleWithProvider(model, provider) {
  if (!model || typeof model !== 'string') return false;
  const trimmed = model.trim();
  const normalizedProvider = (provider || '').toLowerCase().trim();

  // If the model matches patterns for another known provider, it is NOT compatible
  for (const [otherProvider, patterns] of Object.entries(PROVIDER_MODEL_PATTERNS)) {
    if (otherProvider !== normalizedProvider) {
      if (patterns.some((p) => p.test(trimmed))) {
        return false;
      }
    }
  }

  // If the model matches patterns for this provider, it is compatible
  const providerPatterns = PROVIDER_MODEL_PATTERNS[normalizedProvider];
  if (providerPatterns && providerPatterns.some((p) => p.test(trimmed))) {
    return true;
  }

  return false;
}

/**
 * Sanitizes an error message by stripping potential key fragments, headers, or query parameters.
 */
export function sanitizeMessage(msg, rawKey) {
  if (!msg || typeof msg !== 'string') return 'Unknown upstream error';
  let clean = msg;
  if (rawKey && rawKey.length > 5) {
    clean = clean.replaceAll(rawKey.trim(), '[REDACTED_API_KEY]');
  }
  clean = clean.replace(/bearer\s+[a-zA-Z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
  clean = clean.replace(/x-goog-api-key:\s*[^\s,]+/gi, 'x-goog-api-key: [REDACTED]');
  clean = clean.replace(/x-api-key:\s*[^\s,]+/gi, 'x-api-key: [REDACTED]');
  clean = clean.replace(/key=[a-zA-Z0-9_\-\.]+/gi, 'key=[REDACTED]');
  return clean;
}

/**
 * Helper to check if an upstream error message indicates credential expiration.
 */
function isExpiredError(message) {
  if (!message || typeof message !== 'string') return false;
  return /expired|token_expired|key_expired/i.test(message);
}

/**
 * Validates a Mistral API key against the official models metadata endpoint.
 * Zero-cost metadata query (does not consume prompt/completion tokens).
 */
async function validateMistral(apiKey) {
  try {
    const res = await fetch('https://api.mistral.ai/v1/models', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey.trim()}`
      },
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS)
    });

    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      return {
        valid: true,
        status: 'verified',
        code: 'VALID',
        message: 'Mistral API key verified successfully.',
        modelCount: Array.isArray(data?.data) ? data.data.length : undefined
      };
    }

    if (res.status === 401) {
      const errData = await res.json().catch(() => ({}));
      const reason = errData?.message || '';
      const expired = isExpiredError(reason);
      return {
        valid: false,
        status: expired ? 'expired' : 'invalid',
        code: expired ? 'KEY_EXPIRED' : 'INVALID_KEY',
        message: expired
          ? 'Mistral API key has expired. Please refresh your credentials.'
          : 'Invalid Mistral API key. Please check your credentials.'
      };
    }

    if (res.status === 403) {
      return {
        valid: false,
        status: 'invalid',
        code: 'PERMISSION_DENIED',
        message: 'Access forbidden. Key lacks permissions or account is restricted.'
      };
    }

    if (res.status === 429) {
      return {
        valid: false,
        status: 'rate_limited',
        code: 'RATE_LIMITED',
        message: 'Mistral rate limit exceeded. Key is currently throttled.'
      };
    }

    return {
      valid: false,
      status: 'unverified',
      code: 'SERVICE_UNAVAILABLE',
      message: `Mistral API responded with status ${res.status}.`
    };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return {
        valid: false,
        status: 'unverified',
        code: 'TIMEOUT',
        message: 'Connection timed out while contacting Mistral API.'
      };
    }
    return {
      valid: false,
      status: 'unverified',
      code: 'NETWORK_ERROR',
      message: sanitizeMessage(err.message, apiKey)
    };
  }
}

/**
 * Validates a Google Gemini API key against Google Generative Language models endpoint.
 * Zero-cost metadata query.
 * USES x-goog-api-key HEADER: API key is NEVER placed in URL parameters.
 */
async function validateGemini(apiKey) {
  try {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models';
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim()
      },
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS)
    });

    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      return {
        valid: true,
        status: 'verified',
        code: 'VALID',
        message: 'Google Gemini API key verified successfully.',
        modelCount: Array.isArray(data?.models) ? data.models.length : undefined
      };
    }

    if (res.status === 400 || res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      const reason = errData?.error?.message || 'Invalid API key';
      const expired = isExpiredError(reason);
      return {
        valid: false,
        status: expired ? 'expired' : 'invalid',
        code: expired ? 'KEY_EXPIRED' : 'INVALID_KEY',
        message: sanitizeMessage(`Google Gemini verification failed: ${reason}`, apiKey)
      };
    }

    if (res.status === 429) {
      return {
        valid: false,
        status: 'rate_limited',
        code: 'RATE_LIMITED',
        message: 'Google Gemini quota or rate limit exceeded.'
      };
    }

    return {
      valid: false,
      status: 'unverified',
      code: 'SERVICE_UNAVAILABLE',
      message: `Google Gemini API responded with status ${res.status}.`
    };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return {
        valid: false,
        status: 'unverified',
        code: 'TIMEOUT',
        message: 'Connection timed out while contacting Google Gemini API.'
      };
    }
    return {
      valid: false,
      status: 'unverified',
      code: 'NETWORK_ERROR',
      message: sanitizeMessage(err.message, apiKey)
    };
  }
}

/**
 * Validates an OpenAI API key against the official models metadata endpoint.
 * Zero-cost metadata query (does not consume inference tokens).
 */
async function validateOpenAI(apiKey) {
  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey.trim()}`
      },
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS)
    });

    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      return {
        valid: true,
        status: 'verified',
        code: 'VALID',
        message: 'OpenAI API key verified successfully.',
        modelCount: Array.isArray(data?.data) ? data.data.length : undefined
      };
    }

    if (res.status === 401) {
      const errData = await res.json().catch(() => ({}));
      const reason = errData?.error?.message || '';
      const expired = isExpiredError(reason);
      return {
        valid: false,
        status: expired ? 'expired' : 'invalid',
        code: expired ? 'KEY_EXPIRED' : 'INVALID_KEY',
        message: expired
          ? 'OpenAI API key has expired. Please check your account.'
          : 'Invalid OpenAI API key. Please check your credentials.'
      };
    }

    if (res.status === 429) {
      return {
        valid: false,
        status: 'rate_limited',
        code: 'RATE_LIMITED',
        message: 'OpenAI rate limit or usage quota exceeded.'
      };
    }

    return {
      valid: false,
      status: 'unverified',
      code: 'SERVICE_UNAVAILABLE',
      message: `OpenAI API responded with status ${res.status}.`
    };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return {
        valid: false,
        status: 'unverified',
        code: 'TIMEOUT',
        message: 'Connection timed out while contacting OpenAI API.'
      };
    }
    return {
      valid: false,
      status: 'unverified',
      code: 'NETWORK_ERROR',
      message: sanitizeMessage(err.message, apiKey)
    };
  }
}

/**
 * Validates an Anthropic API key against the official models metadata endpoint.
 * Zero-cost metadata query (does not consume messages inference tokens).
 */
async function validateAnthropic(apiKey) {
  try {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      method: 'GET',
      headers: {
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01'
      },
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS)
    });

    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      return {
        valid: true,
        status: 'verified',
        code: 'VALID',
        message: 'Anthropic Claude API key verified successfully.',
        modelCount: Array.isArray(data?.data) ? data.data.length : undefined
      };
    }

    if (res.status === 401) {
      const errData = await res.json().catch(() => ({}));
      const reason = errData?.error?.message || '';
      const expired = isExpiredError(reason);
      return {
        valid: false,
        status: expired ? 'expired' : 'invalid',
        code: expired ? 'KEY_EXPIRED' : 'INVALID_KEY',
        message: expired
          ? 'Anthropic API key has expired. Please refresh your credentials.'
          : 'Invalid Anthropic API key. Authentication failed.'
      };
    }

    if (res.status === 403) {
      return {
        valid: false,
        status: 'invalid',
        code: 'PERMISSION_DENIED',
        message: 'Anthropic access forbidden. Key lacks permissions.'
      };
    }

    if (res.status === 429) {
      return {
        valid: false,
        status: 'rate_limited',
        code: 'RATE_LIMITED',
        message: 'Anthropic rate limit exceeded.'
      };
    }

    return {
      valid: false,
      status: 'unverified',
      code: 'SERVICE_UNAVAILABLE',
      message: `Anthropic API responded with status ${res.status}.`
    };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return {
        valid: false,
        status: 'unverified',
        code: 'TIMEOUT',
        message: 'Connection timed out while contacting Anthropic API.'
      };
    }
    return {
      valid: false,
      status: 'unverified',
      code: 'NETWORK_ERROR',
      message: sanitizeMessage(err.message, apiKey)
    };
  }
}

/**
 * Universal dispatcher to validate an API key for any supported provider.
 */
export async function validateProviderKey(provider, apiKey) {
  if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 8) {
    return {
      valid: false,
      status: 'invalid',
      code: 'MALFORMED_KEY',
      message: 'API key is too short or malformed.'
    };
  }

  const normalizedProvider = (provider || '').toLowerCase().trim();

  let result;
  switch (normalizedProvider) {
    case 'mistral':
      result = await validateMistral(apiKey);
      break;
    case 'gemini':
      result = await validateGemini(apiKey);
      break;
    case 'openai':
      result = await validateOpenAI(apiKey);
      break;
    case 'anthropic':
      result = await validateAnthropic(apiKey);
      break;
    default:
      return {
        valid: false,
        status: 'invalid',
        code: 'UNSUPPORTED_PROVIDER',
        message: `Provider '${provider}' is not supported. Supported: mistral, gemini, openai, anthropic.`
      };
  }

  return {
    ...result,
    testedAt: new Date()
  };
}

export default validateProviderKey;
