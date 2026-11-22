import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { handleChatCompletion } from '../controllers/chatController.js';

const router = express.Router();

// Apply database check and authentication to ensure message persistence and tenant isolation
router.use(requireDatabase);
router.use(requireAuth);

// POST /api/chat/completions - Dispatch message to Mistral agent with conversation history
router.post('/completions', handleChatCompletion);

export default router;
