import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import { assertKekConfig } from './utils/vault.js';
import { assertJwtConfig } from './utils/token.js';
import { SUPPORTED_PROVIDERS } from './models/ApiKey.js';
import authRoutes from './routes/authRoutes.js';
import keyRoutes from './routes/keyRoutes.js';
import sessionRoutes from './routes/sessionRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import errorHandler from './middleware/errorHandler.js';
import { securityHeaders } from './middleware/securityHeaders.js';
import { createOriginCheckMiddleware } from './middleware/csrfProtection.js';

dotenv.config();

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  ...(process.env.CLIENT_URL ? [process.env.CLIENT_URL] : [])
];

// Security Middleware: Response headers, cookies, CSRF origin check, CORS, JSON parser
app.use(securityHeaders);
app.use(cookieParser());
app.use('/api', createOriginCheckMiddleware(allowedOrigins));
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, or same-origin server requests)
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS policy blocked access from origin: ${origin}`));
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Filename'],
    credentials: true
  })
);

// Body Parser Middleware
app.use(express.json({ limit: '1mb' }));

// Health / Status Check Endpoint
app.get('/api/health', (req, res) => {
  const dbState = mongoose.connection.readyState;
  const dbStateMap = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting'
  };

  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'AI-Assisted Data Analysis Agent Backend',
    version: '1.0.0',
    database: {
      status: dbStateMap[dbState] || 'unknown',
      connected: dbState === 1
    },
    providers: {
      mode: 'byok',
      supported: SUPPORTED_PROVIDERS
    }
  });
});

// Mount Approved API Routes
app.use('/api/auth', authRoutes);
app.use('/api/keys', keyRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/chat', chatRoutes);

// Catch-all 404 handler for unrecognized routes
app.use((req, res) => {
  res.status(404).json({
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `Cannot ${req.method} ${req.originalUrl}`
    }
  });
});

// Centralized Error Handling Middleware
app.use(errorHandler);

// Start Server & Connect Database
const startServer = async () => {
  // Enforce cryptographic and token readiness in production
  assertKekConfig();
  assertJwtConfig();
  const dbConnected = await connectDB();
  app.listen(PORT, () => {
    console.log(`[Server] Running on port ${PORT}`);
    console.log(`[Database] MongoDB status: ${dbConnected ? 'CONNECTED' : 'NOT CONNECTED (Check MONGODB_URI)'}`);
    console.log(`[Inference] BYOK multi-provider mode active (${SUPPORTED_PROVIDERS.join(', ')})`);
  });
};

// Auto-start server only when executed directly (not during testing imports)
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export default app;
