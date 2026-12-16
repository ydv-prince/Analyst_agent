import mongoose from 'mongoose';
import Session from '../models/Session.js';
import Message from '../models/Message.js';
import { defaultRegistry, InferenceError, sanitizeDiagnostics, validateProviderOptions } from '../services/adapters/index.js';
import { SYSTEM_PROMPT } from '../prompts/analystPrompt.js';
import {
  resolveProvider,
  resolveModel,
  resolveAndDecryptCredential
} from '../services/chatService.js';
import {
  PROVIDER_MODEL_PATTERNS,
  isModelCompatibleWithProvider
} from '../services/providerValidation.js';

export { isModelCompatibleWithProvider, PROVIDER_MODEL_PATTERNS };

export const DEFAULT_MAX_HISTORY_MESSAGES = 40;
export const DEFAULT_MAX_HISTORY_CHARS = 120000;

let activeRegistry = defaultRegistry;
let historyConfig = {
  maxMessages: DEFAULT_MAX_HISTORY_MESSAGES,
  maxChars: DEFAULT_MAX_HISTORY_CHARS
};

/**
 * Process-local set of session IDs currently executing an inference request.
 * ARCHITECTURAL NOTE:
 * Like the in-memory rate limiter, this lock is process-local. Multi-instance
 * deployments should back this with a distributed lock (e.g. Redis SET NX PX).
 */
const inFlightSessions = new Set();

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
 * Testing helper to override history window bounds.
 */
export function _setHistoryConfigForTesting(cfg = {}) {
  historyConfig = {
    maxMessages: typeof cfg.maxMessages === 'number' && cfg.maxMessages > 0
      ? cfg.maxMessages
      : DEFAULT_MAX_HISTORY_MESSAGES,
    maxChars: typeof cfg.maxChars === 'number' && cfg.maxChars > 0
      ? cfg.maxChars
      : DEFAULT_MAX_HISTORY_CHARS
  };
}

/**
 * Testing helper to restore default history window bounds.
 */
export function _resetHistoryConfigForTesting() {
  historyConfig = {
    maxMessages: DEFAULT_MAX_HISTORY_MESSAGES,
    maxChars: DEFAULT_MAX_HISTORY_CHARS
  };
}

/**
 * Testing helpers for inspecting or clearing the in-flight session lock set.
 */
export function _getInFlightSessionsForTesting() {
  return inFlightSessions;
}

export function _clearInFlightSessionsForTesting() {
  inFlightSessions.clear();
}

/**
 * Selects a bounded chronological window of messages within message count and character budgets.
 * Always preserves the newest message (the current user prompt) and drops leading orphaned
 * assistant messages when at least one user turn follows.
 *
 * @param {Array<{role: string, content: string}>} messagesAsc - Chronological non-error messages
 * @param {{ maxMessages?: number, maxChars?: number }} [limits]
 * @returns {Array<{role: string, content: string}>}
 */
export function selectBoundedHistory(
  messagesAsc,
  {
    maxMessages = DEFAULT_MAX_HISTORY_MESSAGES,
    maxChars = DEFAULT_MAX_HISTORY_CHARS
  } = {}
) {
  if (!Array.isArray(messagesAsc) || messagesAsc.length === 0) {
    return [];
  }

  const boundedByCount = maxMessages > 0 ? messagesAsc.slice(-maxMessages) : [];
  if (boundedByCount.length === 0) {
    return [];
  }

  const selectedDesc = [];
  let totalChars = 0;

  for (let i = boundedByCount.length - 1; i >= 0; i--) {
    const msg = boundedByCount[i];
    const msgLen = typeof msg?.content === 'string' ? msg.content.length : 0;

    // Always retain the newest message (the current prompt) even if it exceeds maxChars
    if (selectedDesc.length === 0) {
      selectedDesc.push(msg);
      totalChars += msgLen;
      continue;
    }

    if (totalChars + msgLen > maxChars) {
      break;
    }

    selectedDesc.push(msg);
    totalChars += msgLen;
  }

  const selectedAsc = selectedDesc.reverse();

  while (
    selectedAsc.length > 1 &&
    selectedAsc[0]?.role === 'assistant' &&
    selectedAsc.slice(1).some((m) => m?.role === 'user')
  ) {
    selectedAsc.shift();
  }

  return selectedAsc;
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
    const providerResult = resolveProvider({ body: req.body, session });
    if (providerResult.error) {
      return res.status(providerResult.error.status).json({
        error: {
          code: providerResult.error.code,
          message: providerResult.error.message
        }
      });
    }
    const selectedProvider = providerResult.provider;

    // 6 & 7. User-Owned BYOK Credential Resolution, Status Policy, & Decryption (Finding 2)
    const credResult = await resolveAndDecryptCredential({ userId, provider: selectedProvider });
    if (credResult.error) {
      return res.status(credResult.error.status).json({
        error: {
          code: credResult.error.code,
          message: credResult.error.message
        }
      });
    }
    const decryptedKey = credResult.decryptedKey;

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
    const modelResult = resolveModel({ body: req.body, session, selectedProvider });
    if (modelResult.error) {
      return res.status(modelResult.error.status).json({
        error: {
          code: modelResult.error.code,
          message: modelResult.error.message
        }
      });
    }
    const resolvedModel = modelResult.model;

    // 9b. Pre-persistence validation of providerOptions (S3)
    if (
      req.body &&
      Object.prototype.hasOwnProperty.call(req.body, 'providerOptions') &&
      req.body.providerOptions !== undefined
    ) {
      try {
        validateProviderOptions(selectedProvider, req.body.providerOptions);
      } catch (optErr) {
        const status = (optErr instanceof InferenceError && optErr.status) || 400;
        const code = (optErr instanceof InferenceError && optErr.code) || 'CONFIG_ERROR';
        return res.status(status).json({
          error: {
            code,
            message: optErr.message
          }
        });
      }
    }

    // 10. Acquire per-session in-flight lock before persisting prompt (B4)
    const sessionKey = session._id.toString();
    if (inFlightSessions.has(sessionKey)) {
      return res.status(409).json({
        error: {
          code: 'SESSION_IN_FLIGHT',
          message: 'A response is already being generated for this session. Please wait for it to finish before sending another message.'
        }
      });
    }

    inFlightSessions.add(sessionKey);
    try {
      // Persist User Prompt (only after all pre-inference validations and lock acquisition pass)
      const userMessage = await Message.create({
        sessionId: session._id,
        content: content.trim(),
        role: 'user',
        timestamp: new Date(),
        isError: false
      });

      // 11. Retrieve Bounded Conversation History (chronological order, omitting past error bubbles)
      const recentDocsDesc = await Message.find({
        sessionId: session._id,
        isError: { $ne: true }
      })
        .sort({ timestamp: -1, _id: -1 })
        .limit(historyConfig.maxMessages);

      const chronologicalDocs = recentDocsDesc
        .reverse()
        .map((doc) => ({
          role: doc.role,
          content: doc.content
        }));

      const historyPayload = selectBoundedHistory(chronologicalDocs, historyConfig);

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

        // Record error message bubble in the session (best-effort; never mask the upstream error)
        let savedErrorMessage = null;
        try {
          savedErrorMessage = await Message.create({
            sessionId: session._id,
            content: `Error: ${safeMessage}`,
            role: 'assistant',
            timestamp: new Date(),
            isError: true
          });
        } catch (persistErr) {
          console.error('[ChatController] Failed to persist error message bubble:', persistErr?.message || persistErr);
        }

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
    } finally {
      inFlightSessions.delete(sessionKey);
    }
  } catch (error) {
    return next(error);
  }
}

export default {
  handleChatCompletion,
  isModelCompatibleWithProvider,
  selectBoundedHistory,
  DEFAULT_MAX_HISTORY_MESSAGES,
  DEFAULT_MAX_HISTORY_CHARS,
  _setRegistryForTesting,
  _resetRegistryForTesting,
  _setHistoryConfigForTesting,
  _resetHistoryConfigForTesting,
  _getInFlightSessionsForTesting,
  _clearInFlightSessionsForTesting
};
