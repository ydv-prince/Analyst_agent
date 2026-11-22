import express from 'express';
import { requireDatabase } from '../middleware/dbCheck.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { rotationRateLimiter } from '../middleware/rateLimiter.js';
import {
  getKeys,
  setKey,
  validateKey,
  deleteKey,
  rotateKeys
} from '../controllers/keyController.js';

const router = express.Router();

// Enforce active MongoDB connection and authentication on all BYOK routes
router.use(requireDatabase);
router.use(requireAuth);

router.get('/', getKeys);
router.post('/rotate', rotationRateLimiter, rotateKeys);
router.post('/:provider', setKey);
router.post('/:provider/validate', validateKey);
router.delete('/:provider', deleteKey);

export default router;
