import ApiKey, { SUPPORTED_PROVIDERS } from '../models/ApiKey.js';
import { decryptCredential, buildAad } from '../utils/vault.js';
import {
  PROVIDER_MODEL_PATTERNS,
  isModelCompatibleWithProvider
} from './providerValidation.js';

/**
 * Resolves the target provider from the request body or falls back to the saved session provider.
 * Returns { provider } or { error: { status, code, message } }.
 */
export function resolveProvider({ body, session }) {
  const bodyHasProvider = Boolean(body && Object.prototype.hasOwnProperty.call(body, 'provider'));

  if (bodyHasProvider) {
    const rawProvider = body.provider;
    if (typeof rawProvider !== 'string' || !rawProvider.trim()) {
      return {
        error: {
          status: 400,
          code: 'INVALID_PROVIDER',
          message: 'Provider must be a non-empty string when supplied.'
        }
      };
    }
    const normalized = rawProvider.toLowerCase().trim();
    if (!SUPPORTED_PROVIDERS.includes(normalized)) {
      return {
        error: {
          status: 400,
          code: 'UNSUPPORTED_PROVIDER',
          message: `Provider '${rawProvider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
        }
      };
    }
    return { provider: normalized };
  }

  if (
    session?.provider &&
    typeof session.provider === 'string' &&
    SUPPORTED_PROVIDERS.includes(session.provider.toLowerCase().trim())
  ) {
    return { provider: session.provider.toLowerCase().trim() };
  }

  return {
    error: {
      status: 400,
      code: 'MISSING_PROVIDER',
      message: `An AI inference provider must be specified. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
    }
  };
}

/**
 * Resolves the target model for a selected provider, rejecting cross-provider mismatches
 * and falling back to compatible saved session models or undefined (adapter default).
 * Returns { model } or { error: { status, code, message } }.
 */
export function resolveModel({ body, session, selectedProvider }) {
  const bodyHasModel = Boolean(body && Object.prototype.hasOwnProperty.call(body, 'model'));

  if (bodyHasModel) {
    const rawModel = body.model;
    if (typeof rawModel !== 'string' || !rawModel.trim()) {
      return {
        error: {
          status: 400,
          code: 'INVALID_MODEL',
          message: 'Model identifier must be a non-empty string when supplied.'
        }
      };
    }
    const trimmedModel = rawModel.trim();
    for (const [otherProvider, patterns] of Object.entries(PROVIDER_MODEL_PATTERNS)) {
      if (otherProvider !== selectedProvider && patterns.some((p) => p.test(trimmedModel))) {
        return {
          error: {
            status: 400,
            code: 'CONFIG_ERROR',
            message: `Model '${trimmedModel}' belongs to provider '${otherProvider}' and cannot be used with provider '${selectedProvider}'.`
          }
        };
      }
    }
    return { model: trimmedModel };
  }

  if (session?.model && typeof session.model === 'string' && session.model.trim()) {
    const sessionModelTrimmed = session.model.trim();
    const sessionProvider = session.provider ? String(session.provider).toLowerCase().trim() : null;

    if (sessionProvider === selectedProvider && isModelCompatibleWithProvider(sessionModelTrimmed, selectedProvider)) {
      return { model: sessionModelTrimmed };
    }
    if (!sessionProvider && selectedProvider === 'mistral' && isModelCompatibleWithProvider(sessionModelTrimmed, 'mistral')) {
      return { model: sessionModelTrimmed };
    }
  }

  return { model: undefined };
}

/**
 * Resolves both provider and model together.
 * Returns { provider, model } or { error: { status, code, message } }.
 */
export function resolveProviderAndModel({ body, session }) {
  const providerResult = resolveProvider({ body, session });
  if (providerResult.error) {
    return providerResult;
  }
  const modelResult = resolveModel({
    body,
    session,
    selectedProvider: providerResult.provider
  });
  if (modelResult.error) {
    return modelResult;
  }
  return {
    provider: providerResult.provider,
    model: modelResult.model
  };
}

/**
 * Fetches, status-validates, and decrypts the user's BYOK credential for the given provider.
 * Returns { decryptedKey } or { error: { status, code, message } }.
 */
export async function resolveAndDecryptCredential({ userId, provider }) {
  const keyRecord = await ApiKey.findOne({
    userId,
    provider
  });

  if (!keyRecord) {
    return {
      error: {
        status: 404,
        code: 'KEY_NOT_FOUND',
        message: `No credential configured for provider '${provider}'.`
      }
    };
  }

  if (keyRecord.validationStatus !== 'verified') {
    let code;
    let message;

    switch (keyRecord.validationStatus) {
      case 'unverified':
        code = 'UNVERIFIED_PROVIDER_KEY';
        message = `The stored API key for provider '${provider}' has not been verified. Please validate your credential in Settings before use.`;
        break;
      case 'rate_limited':
        code = 'RATE_LIMITED_PROVIDER_KEY';
        message = `The stored API key for provider '${provider}' is currently rate limited. Please retry later or update your API key.`;
        break;
      case 'invalid':
        code = 'INVALID_PROVIDER_KEY';
        message = `The stored API key for provider '${provider}' is invalid. Please update your API key in Settings.`;
        break;
      case 'expired':
        code = 'EXPIRED_PROVIDER_KEY';
        message = `The stored API key for provider '${provider}' has expired. Please update your API key in Settings.`;
        break;
      default:
        code = 'INVALID_CREDENTIAL_STATUS';
        message = `The stored credential for provider '${provider}' has an invalid or unsupported status.`;
        break;
    }

    return {
      error: {
        status: 400,
        code,
        message
      }
    };
  }

  const rawAadVersion = keyRecord.aadVersion;
  const contextVersion = (rawAadVersion === undefined || rawAadVersion === null || rawAadVersion === 'none')
    ? 'none'
    : rawAadVersion;

  if (contextVersion !== 'none' && contextVersion !== 'v1') {
    return {
      error: {
        status: 500,
        code: 'UNSUPPORTED_ENCRYPTION_CONTEXT',
        message: `Stored credential utilizes an unsupported encryption context version '${contextVersion}'.`
      }
    };
  }

  const aad = contextVersion === 'v1'
    ? buildAad({
        userId: userId.toString(),
        provider,
        contextVersion: 'v1'
      })
    : null;

  try {
    const decryptedKey = decryptCredential({
      encryptedKey: keyRecord.encryptedKey,
      wrappedDek: keyRecord.wrappedDek,
      nonce: keyRecord.nonce,
      authTag: keyRecord.authTag,
      keyVersion: keyRecord.keyVersion,
      aad,
      aadVersion: contextVersion
    });
    return { decryptedKey };
  } catch {
    return {
      error: {
        status: 500,
        code: 'CREDENTIAL_DECRYPTION_FAILED',
        message: 'Failed to decrypt stored credential securely. Please re-enter your API key.'
      }
    };
  }
}

export default {
  resolveProvider,
  resolveModel,
  resolveProviderAndModel,
  resolveAndDecryptCredential
};
