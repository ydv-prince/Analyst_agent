import fs from 'node:fs/promises';
import mongoose from 'mongoose';
import Session from '../models/Session.js';
import Message from '../models/Message.js';
import ApiKey, { SUPPORTED_PROVIDERS } from '../models/ApiKey.js';
import { isModelCompatibleWithProvider, isModelEligible } from '../services/providerValidation.js';
import {
  sanitizeOriginalFilename,
  validateDatasetBuffer,
  saveDatasetBuffer,
  deleteDatasetFile,
  deleteSessionDatasetDir
} from '../services/datasetStorage.js';
import { profileDataset } from '../services/datasetProfiler.js';
import { executePython, resolveArtifactPath } from '../services/sandboxRunner.js';

/**
 * Validates paired provider and model configuration, compatibility, catalogue eligibility,
 * and verified user credential readiness for both session creation and updates.
 */
async function validateSessionProviderModel({
  provider,
  model,
  userId,
  invalidCode = 'INVALID_SESSION_UPDATE'
}) {
  const hasProvider = provider !== undefined && provider !== null;
  const hasModel = model !== undefined && model !== null;

  if (!hasProvider && !hasModel) {
    return { configured: false };
  }

  if (hasProvider !== hasModel) {
    return {
      error: {
        status: 400,
        code: invalidCode,
        message: 'Provider and model must be specified together.'
      }
    };
  }

  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) {
    return {
      error: {
        status: 400,
        code: invalidCode,
        message: 'Provider and model must be non-empty strings.'
      }
    };
  }

  const normalizedProvider = provider.trim().toLowerCase();
  const trimmedModel = model.trim();

  if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
    return {
      error: {
        status: 400,
        code: 'UNSUPPORTED_PROVIDER',
        message: `Provider '${provider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
      }
    };
  }

  if (!isModelCompatibleWithProvider(trimmedModel, normalizedProvider)) {
    return {
      error: {
        status: 400,
        code: 'INCOMPATIBLE_PROVIDER_MODEL',
        message: `Model '${trimmedModel}' is not compatible with provider '${normalizedProvider}'.`
      }
    };
  }

  if (!isModelEligible(normalizedProvider, trimmedModel)) {
    return {
      error: {
        status: 400,
        code: 'UNSUPPORTED_MODEL',
        message: `Model '${trimmedModel}' is not currently active or eligible for provider '${normalizedProvider}'.`
      }
    };
  }

  const verifiedKey = await ApiKey.findOne({
    userId,
    provider: normalizedProvider,
    validationStatus: 'verified'
  });

  if (!verifiedKey) {
    return {
      error: {
        status: 400,
        code: 'CREDENTIAL_NOT_READY',
        message: `A verified API key for provider '${normalizedProvider}' is required before configuring the session.`
      }
    };
  }

  return {
    configured: true,
    provider: normalizedProvider,
    model: trimmedModel
  };
}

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

    const validation = await validateSessionProviderModel({
      provider,
      model,
      userId,
      invalidCode: 'INVALID_SESSION_CONFIG'
    });
    if (validation.error) {
      return res.status(validation.error.status).json({
        error: {
          code: validation.error.code,
          message: validation.error.message
        }
      });
    }

    const sessionData = {
      userId
    };

    if (typeof agentName === 'string' && agentName.trim()) {
      sessionData.agentName = agentName.trim();
    }
    if (validation.configured) {
      sessionData.provider = validation.provider;
      sessionData.model = validation.model;
    }

    const session = await Session.create(sessionData);

    return res.status(201).json(session);
  } catch (error) {
    return next(error);
  }
}

export const DEFAULT_SESSIONS_LIMIT = 20;
export const MAX_SESSIONS_LIMIT = 100;

/**
 * Parses and validates positive integer pagination parameters.
 */
function parsePositiveIntQuery(raw, defaultValue) {
  if (raw === undefined || raw === null || raw === '') {
    return defaultValue;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return null;
  }
  const num = Number(str);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

/**
 * GET /api/sessions
 * Retrieves paginated sessions belonging strictly to the authenticated user.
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

    const page = parsePositiveIntQuery(req.query?.page, 1);
    const limit = parsePositiveIntQuery(req.query?.limit, DEFAULT_SESSIONS_LIMIT);

    if (page === null || limit === null || limit > MAX_SESSIONS_LIMIT) {
      return res.status(400).json({
        error: {
          code: 'INVALID_PAGINATION',
          message: `Query parameters 'page' (>= 1) and 'limit' (1-${MAX_SESSIONS_LIMIT}) must be positive integers.`
        }
      });
    }

    const skip = (page - 1) * limit;
    const [sessions, total] = await Promise.all([
      Session.find({ userId })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Session.countDocuments({ userId })
    ]);

    return res.status(200).json({
      sessions,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: skip + sessions.length < total
      }
    });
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

    const messages = await Message.find({ sessionId: id }).sort({ timestamp: 1, _id: 1 });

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

    const validation = await validateSessionProviderModel({
      provider,
      model,
      userId,
      invalidCode: 'INVALID_SESSION_UPDATE'
    });
    if (validation.error) {
      return res.status(validation.error.status).json({
        error: {
          code: validation.error.code,
          message: validation.error.message
        }
      });
    }

    if (validation.configured) {
      session.provider = validation.provider;
      session.model = validation.model;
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

/**
 * DELETE /api/sessions/:id
 * Deletes a session owned by the authenticated user and cascades deletion to its messages.
 */
export async function deleteSession(req, res, next) {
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
          message: 'Authentication is required to delete a session.'
        }
      });
    }

    const deletedSession = await Session.findOneAndDelete({
      _id: id,
      userId
    });

    if (!deletedSession) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    const msgResult = await Message.deleteMany({ sessionId: id });
    try {
      await deleteSessionDatasetDir({ userId: userId.toString(), sessionId: id });
    } catch (cleanupErr) {
      console.error('[SessionController] Failed to clean up session dataset directory:', cleanupErr?.message || cleanupErr);
    }

    return res.status(200).json({
      success: true,
      deletedSessionId: id,
      deletedMessagesCount: msgResult.deletedCount
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * POST /api/sessions/:id/dataset
 * Uploads, validates, and profiles a dataset file (CSV, TSV, JSON, NDJSON) for a session.
 * Accepts raw binary/text body with X-Filename header, or JSON { filename, content }.
 */
export async function uploadSessionDataset(req, res, next) {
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
          message: 'Authentication is required to upload a dataset.'
        }
      });
    }

    const session = await Session.findOne({ _id: id, userId });
    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    let rawFilename = null;
    let buffer = null;

    if (Buffer.isBuffer(req.body)) {
      const headerName = req.headers?.['x-filename'];
      if (typeof headerName === 'string' && headerName.trim()) {
        try {
          rawFilename = decodeURIComponent(headerName.trim());
        } catch {
          rawFilename = headerName.trim();
        }
      }
      buffer = req.body;
    } else if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      rawFilename = req.body.filename;
      if (typeof req.body.content === 'string') {
        buffer = Buffer.from(req.body.content, 'utf8');
      }
    }

    let originalName;
    let ext;
    let profile;
    try {
      ({ originalName, ext } = sanitizeOriginalFilename(rawFilename));
      validateDatasetBuffer(buffer);
      profile = profileDataset({ buffer, ext, originalName });
    } catch (validationErr) {
      return res.status(validationErr.status || 400).json({
        error: {
          code: validationErr.code || 'INVALID_DATASET',
          message: validationErr.message
        }
      });
    }

    const previousDatasetPath = session.datasetPath;
    const saved = await saveDatasetBuffer({
      userId: userId.toString(),
      sessionId: id,
      originalFilename: originalName,
      buffer
    });

    session.datasetPath = saved.datasetPath;
    session.datasetSummary = profile.summary;
    session.datasetMeta = {
      originalName: saved.originalName,
      format: profile.format,
      sizeBytes: saved.sizeBytes,
      rowCount: profile.rowCount,
      columnCount: profile.columnCount,
      uploadedAt: new Date()
    };
    await session.save();

    if (previousDatasetPath && previousDatasetPath !== saved.datasetPath) {
      await deleteDatasetFile(previousDatasetPath).catch(() => {});
    }

    return res.status(200).json({
      session,
      datasetMeta: session.datasetMeta,
      datasetSummary: session.datasetSummary
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * DELETE /api/sessions/:id/dataset
 * Removes the attached dataset file and metadata for a session.
 */
export async function deleteSessionDataset(req, res, next) {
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
          message: 'Authentication is required to remove a dataset.'
        }
      });
    }

    const session = await Session.findOne({ _id: id, userId });
    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    if (session.datasetPath) {
      await deleteDatasetFile(session.datasetPath).catch(() => {});
    }

    session.datasetPath = null;
    session.datasetSummary = null;
    session.datasetMeta = null;
    await session.save();

    return res.status(200).json({
      success: true,
      session
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * POST /api/sessions/:id/execute
 * Executes Python code inside the session's isolated Docker sandbox.
 */
export async function executeSessionCode(req, res, next) {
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
          message: 'Authentication is required to execute code.'
        }
      });
    }

    const session = await Session.findOne({ _id: id, userId });
    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    const { code } = req.body || {};
    if (typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({
        error: {
          code: 'INVALID_CODE',
          message: 'Python code must be a non-empty string.'
        }
      });
    }

    try {
      const result = await executePython({
        userId: userId.toString(),
        sessionId: id,
        code,
        datasetPath: session.datasetPath || null
      });
      return res.status(200).json(result);
    } catch (execErr) {
      if (execErr && execErr.status && execErr.code) {
        return res.status(execErr.status).json({
          error: {
            code: execErr.code,
            message: execErr.message
          }
        });
      }
      throw execErr;
    }
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/sessions/:id/artifacts/:filename
 * Serves a generated PNG chart artifact strictly scoped to the owning user's session.
 */
export async function getSessionArtifact(req, res, next) {
  try {
    const { id, filename } = req.params;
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
          message: 'Authentication is required to access artifacts.'
        }
      });
    }

    const session = await Session.findOne({ _id: id, userId });
    if (!session) {
      return res.status(404).json({
        error: {
          code: 'SESSION_NOT_FOUND',
          message: `Session with ID '${id}' was not found.`
        }
      });
    }

    let artifactPath;
    try {
      artifactPath = resolveArtifactPath({
        userId: userId.toString(),
        sessionId: id,
        filename
      });
    } catch (pathErr) {
      return res.status(pathErr.status || 400).json({
        error: {
          code: pathErr.code || 'INVALID_ARTIFACT_NAME',
          message: pathErr.message
        }
      });
    }

    let fileBuffer;
    try {
      fileBuffer = await fs.readFile(artifactPath);
    } catch (readErr) {
      if (readErr.code === 'ENOENT') {
        return res.status(404).json({
          error: {
            code: 'ARTIFACT_NOT_FOUND',
            message: 'The requested chart artifact was not found.'
          }
        });
      }
      throw readErr;
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(fileBuffer);
  } catch (error) {
    return next(error);
  }
}

export default {
  createSession,
  listSessions,
  getSessionById,
  clearSessionMessages,
  updateSession,
  deleteSession,
  uploadSessionDataset,
  deleteSessionDataset,
  executeSessionCode,
  getSessionArtifact
};
