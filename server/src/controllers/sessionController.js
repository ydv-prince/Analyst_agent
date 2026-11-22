import mongoose from 'mongoose';
import Session from '../models/Session.js';
import Message from '../models/Message.js';
import ApiKey, { SUPPORTED_PROVIDERS } from '../models/ApiKey.js';
import { isModelCompatibleWithProvider, isModelEligible } from '../services/providerValidation.js';

/**
 * POST /api/sessions
 * Creates a new agent session strictly owned by the authenticated user.
 */
export async function createSession(req, res, next) {
  try {
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to create a session.'
        }
      });
    }

    const { agentName, model, provider } = req.body || {};

    const sessionData = {
      userId
    };

    if (typeof agentName === 'string' && agentName.trim()) {
      sessionData.agentName = agentName.trim();
    }
    if (typeof model === 'string' && model.trim()) {
      sessionData.model = model.trim();
    }
    if (typeof provider === 'string' && provider.trim()) {
      const normalizedProvider = provider.trim().toLowerCase();
      if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
        return res.status(400).json({
          error: {
            code: 'UNSUPPORTED_PROVIDER',
            message: `Provider '${provider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
          }
        });
      }
      sessionData.provider = normalizedProvider;
    }

    const session = await Session.create(sessionData);

    return res.status(201).json(session);
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/sessions
 * Retrieves all sessions belonging strictly to the authenticated user.
 */
export async function listSessions(req, res, next) {
  try {
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to list sessions.'
        }
      });
    }

    const sessions = await Session.find({ userId }).sort({ createdAt: -1 });

    return res.status(200).json({ sessions });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/sessions/:id
 * Retrieves a specific session and its chronological message history.
 * Strictly scoped to the authenticated user; cross-tenant requests return 404.
 */
export async function getSessionById(req, res, next) {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION_ID',
          message: 'The provided session ID is not a valid MongoDB ObjectId.'
        }
      });
    }

    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to access a session.'
        }
      });
    }

    const session = await Session.findOne({
      _id: id,
      userId
    });

    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    const messages = await Message.find({ sessionId: id }).sort({ timestamp: 1 });

    return res.status(200).json({
      session,
      messages
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * DELETE /api/sessions/:id/messages
 * Clears message history for a given session while preserving the session entity.
 * Strictly scoped to the authenticated user; cross-tenant requests return 404.
 */
export async function clearSessionMessages(req, res, next) {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION_ID',
          message: 'The provided session ID is not a valid MongoDB ObjectId.'
        }
      });
    }

    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to clear session messages.'
        }
      });
    }

    const session = await Session.findOne({
      _id: id,
      userId
    });

    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    const result = await Message.deleteMany({ sessionId: id });

    return res.status(200).json({
      success: true,
      message: 'Conversation history cleared successfully.',
      clearedCount: result.deletedCount
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * PATCH /api/sessions/:id
 * Updates session configuration (agentName, provider, model) strictly owned by the authenticated user.
 * Enforces:
 * 1. User ownership check (cross-tenant returns 404).
 * 2. Paired provider and model updates (if one is provided, both must be provided).
 * 3. Provider/model compatibility (isModelCompatibleWithProvider).
 * 4. Model eligibility (isModelEligible - rejects retired/disabled models with 400 UNSUPPORTED_MODEL).
 * 5. Credential readiness check: user must possess an ApiKey record with validationStatus === 'verified'.
 */
export async function updateSession(req, res, next) {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION_ID',
          message: 'The provided session ID is not a valid MongoDB ObjectId.'
        }
      });
    }

    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required to update a session.'
        }
      });
    }

    const session = await Session.findOne({
      _id: id,
      userId
    });

    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    const { agentName, provider, model } = req.body || {};

    // 1. Paired provider/model update rule
    const hasProvider = provider !== undefined && provider !== null;
    const hasModel = model !== undefined && model !== null;

    if (hasProvider !== hasModel) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION_UPDATE',
          message: 'Provider and model must be updated together.'
        }
      });
    }

    if (hasProvider && hasModel) {
      if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) {
        return res.status(400).json({
          error: {
            code: 'INVALID_SESSION_UPDATE',
            message: 'Provider and model must be non-empty strings.'
          }
        });
      }

      const normalizedProvider = provider.trim().toLowerCase();
      const trimmedModel = model.trim();

      if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
        return res.status(400).json({
          error: {
            code: 'UNSUPPORTED_PROVIDER',
            message: `Provider '${provider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
          }
        });
      }

      // Check syntactic compatibility
      if (!isModelCompatibleWithProvider(trimmedModel, normalizedProvider)) {
        return res.status(400).json({
          error: {
            code: 'INCOMPATIBLE_PROVIDER_MODEL',
            message: `Model '${trimmedModel}' is not compatible with provider '${normalizedProvider}'.`
          }
        });
      }

      // Check model eligibility (enabled/active in catalogue)
      if (!isModelEligible(normalizedProvider, trimmedModel)) {
        return res.status(400).json({
          error: {
            code: 'UNSUPPORTED_MODEL',
            message: `Model '${trimmedModel}' is not currently active or eligible for provider '${normalizedProvider}'.`
          }
        });
      }

      // Verified credential readiness check
      const verifiedKey = await ApiKey.findOne({
        userId,
        provider: normalizedProvider,
        validationStatus: 'verified'
      });

      if (!verifiedKey) {
        return res.status(400).json({
          error: {
            code: 'CREDENTIAL_NOT_READY',
            message: `A verified API key for provider '${normalizedProvider}' is required before configuring the session.`
          }
        });
      }

      session.provider = normalizedProvider;
      session.model = trimmedModel;
    }

    if (typeof agentName === 'string' && agentName.trim()) {
      session.agentName = agentName.trim();
    }

    await session.save();

    return res.status(200).json(session);
  } catch (error) {
    return next(error);
  }
}

export default {
  createSession,
  listSessions,
  getSessionById,
  clearSessionMessages,
  updateSession
};
