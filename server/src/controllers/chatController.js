import mongoose from 'mongoose';
import Session from '../models/Session.js';
import Message from '../models/Message.js';
import ApiKey, { SUPPORTED_PROVIDERS } from '../models/ApiKey.js';
import { decryptCredential, buildAad } from '../utils/vault.js';
import { defaultRegistry, InferenceError, sanitizeDiagnostics } from '../services/adapters/index.js';
import { SYSTEM_PROMPT } from '../services/mistralService.js';
import {
  PROVIDER_MODEL_PATTERNS,
  isModelCompatibleWithProvider
} from '../services/providerValidation.js';

export { isModelCompatibleWithProvider, PROVIDER_MODEL_PATTERNS };

let activeRegistry = defaultRegistry;

/**
 * Testing helper to inject a custom or mock registry.
 * Strictly for test isolation; defaults to defaultRegistry.
 */
export function _setRegistryForTesting(reg) {
  activeRegistry = reg || defaultRegistry;
}

/**
 * Testing helper to restore the production default registry.
 */
export function _resetRegistryForTesting() {
  activeRegistry = defaultRegistry;
}

/**
 * POST /api/chat/completions
 * Dispatches a user prompt to the selected multi-provider inference adapter.
 * Uses the authenticated user's own BYOK credential decrypted in memory from the vault.
 * Strictly verifies session ownership before inference and enforces multi-tenant isolation.
 */
export async function handleChatCompletion(req, res, next) {
  try {
    const { sessionId, content } = req.body || {};

    // 1. Validate sessionId format
    if (!sessionId || typeof sessionId !== 'string' || !mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION_ID',
          message: 'A valid MongoDB sessionId must be provided.'
        }
      });
    }

    // 2. Validate message content
    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({
        error: {
          code: 'INVALID_MESSAGE_CONTENT',
          message: 'Message content cannot be empty.'
        }
      });
    }

    // 3. Confirm authentication (derive user identity exclusively from req.user._id)
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to send messages to a session.'
        }
      });
    }

    // 4. Confirm that session exists and belongs strictly to the authenticated user
    const session = await Session.findOne({
      _id: sessionId,
      userId
    });
    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${sessionId}' was not found.`
        }
      });
    }

    // 5. Strict Provider Selection and Validation (Finding 1)
    let selectedProvider = null;
    const bodyHasProvider = Boolean(req.body && Object.prototype.hasOwnProperty.call(req.body, 'provider'));

    if (bodyHasProvider) {
      const rawProvider = req.body.provider;
      if (typeof rawProvider !== 'string' || !rawProvider.trim()) {
        return res.status(400).json({
          error: {
            code: 'INVALID_PROVIDER',
            message: 'Provider must be a non-empty string when supplied.'
          }
        });
      }
      const normalized = rawProvider.toLowerCase().trim();
      if (!SUPPORTED_PROVIDERS.includes(normalized)) {
        return res.status(400).json({
          error: {
            code: 'UNSUPPORTED_PROVIDER',
            message: `Provider '${rawProvider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
          }
        });
      }
      selectedProvider = normalized;
    } else {
      // Provider field omitted from request body: fall back to saved session.provider if valid
      if (session.provider && typeof session.provider === 'string' && SUPPORTED_PROVIDERS.includes(session.provider.toLowerCase().trim())) {
        selectedProvider = session.provider.toLowerCase().trim();
      } else {
        return res.status(400).json({
          error: {
            code: 'MISSING_PROVIDER',
            message: `An AI inference provider must be specified. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
          }
        });
      }
    }

    // 6. User-Owned BYOK Credential Resolution & Validation (Finding 2)
    const keyRecord = await ApiKey.findOne({
      userId,
      provider: selectedProvider
    });

    if (!keyRecord) {
      return res.status(404).json({
        error: {
          code: 'KEY_NOT_FOUND',
          message: `No credential configured for provider '${selectedProvider}'.`
        }
      });
    }

    // Strict validation status policy: Only 'verified' is eligible for inference
    if (keyRecord.validationStatus !== 'verified') {
      let code;
      let message;

      switch (keyRecord.validationStatus) {
        case 'unverified':
          code = 'UNVERIFIED_PROVIDER_KEY';
          message = `The stored API key for provider '${selectedProvider}' has not been verified. Please validate your credential in Settings before use.`;
          break;
        case 'rate_limited':
          code = 'RATE_LIMITED_PROVIDER_KEY';
          message = `The stored API key for provider '${selectedProvider}' is currently rate limited. Please retry later or update your API key.`;
          break;
        case 'invalid':
          code = 'INVALID_PROVIDER_KEY';
          message = `The stored API key for provider '${selectedProvider}' is invalid. Please update your API key in Settings.`;
          break;
        case 'expired':
          code = 'EXPIRED_PROVIDER_KEY';
          message = `The stored API key for provider '${selectedProvider}' has expired. Please update your API key in Settings.`;
          break;
        default:
          code = 'INVALID_CREDENTIAL_STATUS';
          message = `The stored credential for provider '${selectedProvider}' has an invalid or unsupported status.`;
          break;
      }

      return res.status(400).json({
        error: {
          code,
          message
        }
      });
    }

    // 7. Credential Decryption with AAD Verification
    const rawAadVersion = keyRecord.aadVersion;
    const contextVersion = (rawAadVersion === undefined || rawAadVersion === null || rawAadVersion === 'none')
      ? 'none'
      : rawAadVersion;

    if (contextVersion !== 'none' && contextVersion !== 'v1') {
      return res.status(500).json({
        error: {
          code: 'UNSUPPORTED_ENCRYPTION_CONTEXT',
          message: `Stored credential utilizes an unsupported encryption context version '${contextVersion}'.`
        }
      });
    }

    const aad = contextVersion === 'v1'
      ? buildAad({
          userId: userId.toString(),
          provider: selectedProvider,
          contextVersion: 'v1'
        })
      : null;

    let decryptedKey;
    try {
      decryptedKey = decryptCredential({
        encryptedKey: keyRecord.encryptedKey,
        wrappedDek: keyRecord.wrappedDek,
        nonce: keyRecord.nonce,
        authTag: keyRecord.authTag,
        keyVersion: keyRecord.keyVersion,
        aad,
        aadVersion: contextVersion
      });
    } catch (cryptoErr) {
      return res.status(500).json({
        error: {
          code: 'CREDENTIAL_DECRYPTION_FAILED',
          message: 'Failed to decrypt stored credential securely. Please re-enter your API key.'
        }
      });
    }

    // 8. Adapter Resolution from Registry
    let adapter;
    try {
      adapter = activeRegistry.getAdapter(selectedProvider);
    } catch (registryErr) {
      const status = (registryErr instanceof InferenceError && registryErr.status) || 400;
      const code = (registryErr instanceof InferenceError && registryErr.code) || 'CONFIG_ERROR';
      return res.status(status).json({
        error: {
          code,
          message: registryErr.message
        }
      });
    }

    // 9. Provider/Model Consistency (Finding 3)
    let resolvedModel = undefined;
    const bodyHasModel = Boolean(req.body && Object.prototype.hasOwnProperty.call(req.body, 'model'));

    if (bodyHasModel) {
      const rawModel = req.body.model;
      if (typeof rawModel !== 'string' || !rawModel.trim()) {
        return res.status(400).json({
          error: {
            code: 'INVALID_MODEL',
            message: 'Model identifier must be a non-empty string when supplied.'
          }
        });
      }
      const trimmedModel = rawModel.trim();
      // Check if explicitly supplied model belongs to another provider
      for (const [otherProvider, patterns] of Object.entries(PROVIDER_MODEL_PATTERNS)) {
        if (otherProvider !== selectedProvider && patterns.some((p) => p.test(trimmedModel))) {
          return res.status(400).json({
            error: {
              code: 'CONFIG_ERROR',
              message: `Model '${trimmedModel}' belongs to provider '${otherProvider}' and cannot be used with provider '${selectedProvider}'.`
            }
          });
        }
      }
      resolvedModel = trimmedModel;
    } else {
      // Model omitted from request: only reuse saved session model when compatible with selected provider
      if (session.model && typeof session.model === 'string' && session.model.trim()) {
        const sessionModelTrimmed = session.model.trim();
        const sessionProvider = session.provider ? String(session.provider).toLowerCase().trim() : null;

        if (sessionProvider === selectedProvider && isModelCompatibleWithProvider(sessionModelTrimmed, selectedProvider)) {
          resolvedModel = sessionModelTrimmed;
        } else if (!sessionProvider && selectedProvider === 'mistral' && isModelCompatibleWithProvider(sessionModelTrimmed, 'mistral')) {
          resolvedModel = sessionModelTrimmed;
        } else {
          // Model is incompatible with selected provider: omit and let adapter's configured default apply
          resolvedModel = undefined;
        }
      }
    }

    // 10. Persist User Prompt (only after all pre-inference validations pass)
    const userMessage = await Message.create({
      sessionId: session._id,
      content: content.trim(),
      role: 'user',
      timestamp: new Date(),
      isError: false
    });

    // 11. Retrieve Conversation History (chronological order, omitting past error bubbles)
    const historyDocs = await Message.find({ sessionId: session._id }).sort({ timestamp: 1 });
    const historyPayload = historyDocs
      .filter((doc) => !doc.isError)
      .map((doc) => ({
        role: doc.role,
        content: doc.content
      }));

    // 12. Dispatch inference via resolved adapter using user's decrypted BYOK key
    const inferenceRequest = {
      systemInstruction: SYSTEM_PROMPT,
      messages: historyPayload,
      model: resolvedModel,
      providerOptions: req.body?.providerOptions
    };

    let completionResult;
    try {
      completionResult = await adapter.generateCompletion(inferenceRequest, {
        apiKey: decryptedKey
      });
    } catch (inferenceErr) {
      const statusCode = (inferenceErr instanceof InferenceError && inferenceErr.status)
        ? inferenceErr.status
        : (inferenceErr.status || 502);

      const errorCode = (inferenceErr instanceof InferenceError && inferenceErr.code)
        ? inferenceErr.code
        : (inferenceErr.code || 'INFERENCE_ERROR');

      const safeMessage = (inferenceErr instanceof InferenceError)
        ? inferenceErr.message
        : sanitizeDiagnostics(inferenceErr.message || 'An error occurred during inference execution.', decryptedKey);

      // Record error message bubble in the session
      const savedErrorMessage = await Message.create({
        sessionId: session._id,
        content: `Error: ${safeMessage}`,
        role: 'assistant',
        timestamp: new Date(),
        isError: true
      });

      return res.status(statusCode).json({
        error: {
          code: errorCode,
          message: safeMessage
        },
        message: savedErrorMessage
      });
    }

    // 13. Persist the assistant response
    const assistantMessage = await Message.create({
      sessionId: session._id,
      content: completionResult.text,
      role: 'assistant',
      timestamp: new Date(),
      isError: false
    });

    // 14. Return the assistant response message
    return res.status(200).json(assistantMessage);
  } catch (error) {
    return next(error);
  }
}

export default {
  handleChatCompletion,
  isModelCompatibleWithProvider,
  _setRegistryForTesting,
  _resetRegistryForTesting
};
