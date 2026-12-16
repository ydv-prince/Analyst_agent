import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { chatRateLimiter } from '../middleware/rateLimiter.js';
import { handleChatCompletion } from '../controllers/chatController.js';

const router = express.Router();

// Apply database check and authentication to ensure message persistence and tenant isolation
router.use(requireDatabase);
router.use(requireAuth);

// POST /api/chat/completions - Dispatch message to AI inference adapter with conversation history
router.post('/completions', chatRateLimiter, handleChatCompletion);

export default router;
