import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import {
  createSession,
  listSessions,
  getSessionById,
  clearSessionMessages,
  updateSession,
  deleteSession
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

// DELETE /api/sessions/:id/messages - Clear conversation history for a session
router.delete('/:id/messages', clearSessionMessages);

export default router;
