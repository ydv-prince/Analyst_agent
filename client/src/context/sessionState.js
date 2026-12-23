/**
 * Pure session state and validation utilities for Analyst Agent v2.
 * Establishes the backend as the sole authority for session configuration
 * and prevents client-side configuration overrides.
 */

import {
  SUPPORTED_PROVIDERS,
  isModelCompatibleWithProvider,
  MODEL_CATALOGUE,
  isModelEligible,
  isValidProviderModel
} from '../../../server/src/services/providerValidation.js';

export {
  SUPPORTED_PROVIDERS,
  isModelCompatibleWithProvider,
  MODEL_CATALOGUE,
  isModelEligible,
  isValidProviderModel
};

/**
 * Checks whether a session object possesses an authoritative, verified provider and model.
 * A session is considered configured only when:
 * 1. Provider is a non-empty string and is a supported provider.
 * 2. Model is a non-empty string.
 * 3. The provider/model combination is compatible according to existing project rules.
 *
 * Legacy sessions (with provider: null or undefined) or incompatible pairs evaluate strictly to false.
 *
 * @param {object|null} session - Session document from backend
 * @returns {boolean} True if provider and model are valid, supported, and compatible
 */
export function isSessionConfigured(session) {
  if (!session || typeof session !== 'object') {
    return false;
  }

  const rawId = session.id || session._id;
  if (!rawId) {
    return false;
  }
  const sessionId = typeof rawId === 'object' && typeof rawId.toString === 'function'
    ? rawId.toString()
    : rawId;
  if (typeof sessionId !== 'string' || !/^[0-9a-fA-F]{24}$/.test(sessionId.trim())) {
    return false;
  }

  // Provider must be a non-empty string and among SUPPORTED_PROVIDERS
  if (typeof session.provider !== 'string' || !session.provider.trim()) {
    return false;
  }
  const normalizedProvider = session.provider.trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
    return false;
  }

  // Model must be a non-empty string
  if (typeof session.model !== 'string' || !session.model.trim()) {
    return false;
  }
  const trimmedModel = session.model.trim();

  // The provider/model combination must be compatible according to existing project rules
  if (!isModelCompatibleWithProvider(trimmedModel, normalizedProvider)) {
    return false;
  }

  return true;
}

/**
 * Validates the structure and integrity of a session response received from the backend.
 * Enforces response envelope validity, robust session ID structure, valid field types,
 * permits legitimate unconfigured legacy sessions (provider: null), and rejects
 * malformed or contradictory configuration values.
 *
 * @param {object} payload - Response object from GET /api/sessions/:id or POST /api/sessions
 * @returns {object} The validated session object
 * @throws {Error} If the session structure is missing, malformed, or contradictory
 */
export function assertValidSessionPayload(payload) {
  // 1. Validate response envelope
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const error = new Error('Invalid session payload: expected a non-null object.');
    error.code = 'MALFORMED_SESSION_PAYLOAD';
    throw error;
  }

  // Reject explicit error envelopes masquerading as payloads
  if (payload.error && typeof payload.error === 'object') {
    const error = new Error(payload.error.message || 'API error response received.');
    error.code = payload.error.code || 'API_ERROR';
    throw error;
  }

  // Support both direct session object ({ id, provider, ... }) and nested ({ session: { id, ... } })
  const session = payload.session && typeof payload.session === 'object' && !Array.isArray(payload.session)
    ? payload.session
    : payload;

  // 2. Validate session ID robustly (reject malformed)
  const rawId = session.id || session._id;
  if (!rawId) {
    const error = new Error('Malformed session data: session must contain a valid id or _id.');
    error.code = 'INVALID_SESSION_IDENTIFIER';
    throw error;
  }

  const sessionId = typeof rawId === 'object' && typeof rawId.toString === 'function'
    ? rawId.toString()
    : rawId;

  if (
    typeof sessionId !== 'string' ||
    !sessionId.trim() ||
    !/^[0-9a-fA-F]{24}$/.test(sessionId.trim())
  ) {
    const error = new Error(`Malformed session identifier: '${rawId}' is not a valid 24-character hex ObjectId.`);
    error.code = 'INVALID_SESSION_IDENTIFIER';
    throw error;
  }

  // 3. Validate provider and model field types
  if (session.provider !== undefined && session.provider !== null) {
    if (typeof session.provider !== 'string') {
      const error = new Error('Malformed session data: provider must be a string or null.');
      error.code = 'MALFORMED_SESSION_DATA';
      throw error;
    }
    if (!session.provider.trim()) {
      const error = new Error('Malformed session data: provider cannot be empty or whitespace.');
      error.code = 'MALFORMED_SESSION_DATA';
      throw error;
    }
  }

  if (session.model !== undefined && session.model !== null) {
    if (typeof session.model !== 'string') {
      const error = new Error('Malformed session data: model must be a string or null.');
      error.code = 'MALFORMED_SESSION_DATA';
      throw error;
    }
    if (!session.model.trim()) {
      const error = new Error('Malformed session data: model cannot be empty or whitespace.');
      error.code = 'MALFORMED_SESSION_DATA';
      throw error;
    }
  }

  // 4. Permit legitimate legacy sessions (provider: null) as unconfigured
  // If provider is null or undefined, the session is a legitimate unconfigured session.
  const hasProvider = typeof session.provider === 'string' && session.provider.trim().length > 0;
  const hasModel = typeof session.model === 'string' && session.model.trim().length > 0;

  if (hasProvider) {
    const normalizedProvider = session.provider.trim().toLowerCase();

    // 5. Reject unsupported providers
    if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
      const error = new Error(
        `Unsupported session provider '${session.provider}'. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
      );
      error.code = 'UNSUPPORTED_SESSION_PROVIDER';
      throw error;
    }

    // 6. Reject contradictory or incompatible configuration values
    if (hasModel) {
      const trimmedModel = session.model.trim();
      if (!isModelCompatibleWithProvider(trimmedModel, normalizedProvider)) {
        const error = new Error(
          `Contradictory session configuration: model '${session.model}' is incompatible with provider '${session.provider}'.`
        );
        error.code = 'CONTRADICTORY_SESSION_CONFIG';
        throw error;
      }
    }
  }

  return session;
}

/**
 * Resolves active provider and model metadata strictly from the persisted backend session record.
 * Never allows client-side local preferences or browser storage to override session metadata.
 *
 * @param {object|null} session - Backend session document
 * @returns {{ provider: string|null, model: string|null, isConfigured: boolean, isUnconfigured: boolean }}
 */
export function resolveSessionMetadata(session) {
  if (!session || typeof session !== 'object') {
    return {
      provider: null,
      model: null,
      isConfigured: false,
      isUnconfigured: false
    };
  }

  const configured = isSessionConfigured(session);
  return {
    provider: typeof session.provider === 'string' && session.provider.trim() ? session.provider.trim() : null,
    model: typeof session.model === 'string' && session.model.trim() ? session.model.trim() : null,
    isConfigured: configured,
    isUnconfigured: !configured
  };
}

/**
 * Validates chat completion invocation prerequisites.
 * Enforces that the session is valid, configured, and that the prompt is non-empty.
 * Guarantees that chat completion payloads contain only { sessionId, content },
 * preventing client-side provider/model overrides from being transmitted.
 *
 * @param {object|null} session - Active session record
 * @param {string} content - User prompt text
 * @returns {{ sessionId: string, content: string }}
 * @throws {Error} If session is absent, unconfigured, or content is invalid
 */
export function prepareChatPayload(session, content) {
  if (!session || typeof session !== 'object') {
    const error = new Error('No active session. Please start or load a session before sending messages.');
    error.code = 'NO_ACTIVE_SESSION';
    error.status = 400;
    throw error;
  }

  const rawId = session.id || session._id;
  const sessionId = typeof rawId === 'object' && typeof rawId.toString === 'function'
    ? rawId.toString()
    : rawId;

  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    const error = new Error('Active session lacks a valid string identifier.');
    error.code = 'INVALID_SESSION_ID';
    error.status = 400;
    throw error;
  }

  if (!isSessionConfigured(session)) {
    const error = new Error(
      'Session is unconfigured. A valid inference provider and model must be established before sending chat messages.'
    );
    error.code = 'UNCONFIGURED_SESSION';
    error.status = 400;
    throw error;
  }

  if (!content || typeof content !== 'string' || !content.trim()) {
    const error = new Error('Message content cannot be empty.');
    error.code = 'INVALID_MESSAGE_CONTENT';
    error.status = 400;
    throw error;
  }

  // Strict payload structure: only sessionId and content.
  // The backend resolves provider and model exclusively from the persisted session record.
  return {
    sessionId: sessionId.trim(),
    content: content.trim()
  };
}

/**
 * Audits browser storage for prohibited secrets, raw API keys, or decrypted credentials.
 * Implements robust Storage API enumeration using standard length, key(index), and getItem(key).
 * Inspects both storage keys and storage values (including nested JSON structures).
 *
 * @param {Storage|object} storageInstance - Storage object to audit (e.g. localStorage or sessionStorage)
 * @returns {{ secure: boolean, violations: string[], auditedKeysCount: number }}
 */
export function auditStorageSecurity(storageInstance) {
  const violations = [];
  if (!storageInstance) {
    return { secure: true, violations, auditedKeysCount: 0 };
  }

  const prohibitedPatterns = [
    /api[_-]?key/i,
    /secret/i,
    /credential/i,
    /bearer\s+[a-zA-Z0-9_\-\.]+/i,
    /^sk-[a-zA-Z0-9_\-]{8,}/,
    /mistral[_-]?key/i,
    /openai[_-]?key/i,
    /anthropic[_-]?key/i,
    /gemini[_-]?key/i,
    /x-goog-api-key/i,
    /provider_override/i,
    /model_override/i,
    /analyst_provider/i,
    /analyst_model/i
  ];

  function inspectValue(val, keyName) {
    if (!val) return;
    if (typeof val === 'string') {
      for (const pattern of prohibitedPatterns) {
        if (pattern.test(val)) {
          violations.push(`Prohibited secret pattern found in value of key '${keyName}'`);
          break;
        }
      }
      // If the string appears to be JSON, attempt parsing to inspect nested fields
      if ((val.startsWith('{') && val.endsWith('}')) || (val.startsWith('[') && val.endsWith(']'))) {
        try {
          const parsed = JSON.parse(val);
          inspectNested(parsed, keyName);
        } catch {
          // Not valid JSON, string check suffices
        }
      }
    } else if (typeof val === 'object') {
      inspectNested(val, keyName);
    }
  }

  function inspectNested(obj, parentKey) {
    if (!obj || typeof obj !== 'object') return;
    for (const [nestedKey, nestedVal] of Object.entries(obj)) {
      for (const pattern of prohibitedPatterns) {
        if (pattern.test(nestedKey)) {
          violations.push(`Prohibited key pattern found in nested JSON under key '${parentKey}': '${nestedKey}'`);
          break;
        }
      }
      inspectValue(nestedVal, `${parentKey}.${nestedKey}`);
    }
  }

  let auditedKeysCount = 0;
  try {
    const keys = [];
    const len = typeof storageInstance.length === 'number' ? storageInstance.length : 0;

    // Use standard Storage API enumeration: storage.key(index)
    if (typeof storageInstance.key === 'function') {
      for (let i = 0; i < len; i++) {
        const k = storageInstance.key(i);
        if (k !== null && k !== undefined) {
          keys.push(k);
        }
      }
    } else {
      // Fallback for plain dictionary mock
      for (const k of Object.keys(storageInstance)) {
        if (k !== 'length' && typeof storageInstance[k] !== 'function') {
          keys.push(k);
        }
      }
    }

    auditedKeysCount = keys.length;

    for (const key of keys) {
      // Check the key name itself
      for (const pattern of prohibitedPatterns) {
        if (pattern.test(key)) {
          violations.push(`Prohibited key found in storage: '${key}'`);
          break;
        }
      }

      // Check the value using storage.getItem(key)
      const val = typeof storageInstance.getItem === 'function'
        ? storageInstance.getItem(key)
        : storageInstance[key];

      inspectValue(val, key);
    }
  } catch (err) {
    violations.push(`Error auditing storage: ${err.message}`);
  }

  return {
    secure: violations.length === 0,
    violations,
    auditedKeysCount
  };
}

export default {
  SUPPORTED_PROVIDERS,
  isModelCompatibleWithProvider,
  isSessionConfigured,
  assertValidSessionPayload,
  resolveSessionMetadata,
  prepareChatPayload,
  auditStorageSecurity
};
