import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth, optionalAuth } from '../middleware/authMiddleware.js';
import { authIpRateLimiter, authEmailRateLimiter } from '../middleware/rateLimiter.js';
import {
  register,
  login,
  googleAuth,
  logout,
  getCurrentUser
} from '../controllers/authController.js';

const router = express.Router();

// Ensure MongoDB is connected for all authentication routes
router.use(requireDatabase);

// Public Auth Endpoints
router.post('/register', authIpRateLimiter, authEmailRateLimiter, register);
router.post('/login', authIpRateLimiter, authEmailRateLimiter, login);
router.post('/google', authIpRateLimiter, googleAuth);
router.post('/logout', optionalAuth, logout);

// Protected Auth Endpoints
router.get('/me', requireAuth, getCurrentUser);

export default router;
