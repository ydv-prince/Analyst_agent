import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { uploadRateLimiter, executeRateLimiter } from '../middleware/rateLimiter.js';
import {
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
} from '../controllers/sessionController.js';

const router = express.Router();

// Apply database check and authentication to all session routes
router.use(requireDatabase);
router.use(requireAuth);

// GET /api/sessions - List authenticated user's sessions
router.get('/', listSessions);

// POST /api/sessions - Create new analysis session
router.post('/', createSession);

// GET /api/sessions/:id - Retrieve session and chronological messages
router.get('/:id', getSessionById);

// PATCH /api/sessions/:id - Update session configuration (provider, model, agentName)
router.patch('/:id', updateSession);

// DELETE /api/sessions/:id - Delete a session and cascade delete its messages
router.delete('/:id', deleteSession);

// POST /api/sessions/:id/dataset - Upload and profile a session dataset
router.post(
  '/:id/dataset',
  uploadRateLimiter,
  express.raw({
    limit: '10mb',
    type: [
      'application/octet-stream',
      'text/csv',
      'text/plain',
      'text/tab-separated-values',
      'application/x-ndjson'
    ]
  }),
  uploadSessionDataset
);

// DELETE /api/sessions/:id/dataset - Remove an attached dataset from a session
router.delete('/:id/dataset', deleteSessionDataset);

// POST /api/sessions/:id/execute - Execute Python code in an isolated Docker sandbox
router.post('/:id/execute', executeRateLimiter, executeSessionCode);

// GET /api/sessions/:id/artifacts/:filename - Serve generated PNG chart artifacts
router.get('/:id/artifacts/:filename', getSessionArtifact);

// DELETE /api/sessions/:id/messages - Clear conversation history for a session
router.delete('/:id/messages', clearSessionMessages);

export default router;
