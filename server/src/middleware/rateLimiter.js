/**
 * In-Memory Rate Limiter Factory & Endpoint-Specific Limiters.
 *
 * Enforces per-key constraints:
 * 1. Optional minimum interval between consecutive requests (burst throttle).
 * 2. Maximum requests allowed in a rolling time window.
 * 3. Bounded in-memory Map size with inactive cleanup and oldest-entry eviction.
 *
 * ARCHITECTURAL NOTE:
 * This rate limiter is strictly in-memory and process-local. It does not provide
 * shared cross-node quota synchronization across multiple clustered instances or
 * container replicas. In distributed production environments, an external distributed
 * store (such as Redis with atomic sliding logs or token bucket) is recommended.
 */

const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes rolling window
const DEFAULT_MAX_REQUESTS = 5;          // Maximum 5 requests per window
const DEFAULT_MIN_INTERVAL_MS = 5 * 1000; // Minimum 5 seconds between consecutive requests
const MAX_MAP_SIZE = 10000;              // Guardrail against unbounded memory growth

/**
 * Generic sliding-window + optional burst-interval rate limiter factory.
 */
export function createRateLimiter({
  windowMs,
  maxRequests,
  minIntervalMs = 0,
  keyGenerator,
  onMissingKey,
  burstMessage = (retryAfterSeconds) =>
    `Too many requests. Please wait ${retryAfterSeconds} second(s) before trying again.`,
  windowMessage = (retryAfterSeconds) =>
    `Rate limit exceeded. Please try again in ${retryAfterSeconds} second(s).`,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  // Map<keyString, { lastRequestTime: number, timestamps: number[] }>
  const store = new Map();

  /**
   * Cleans up expired buckets to prevent memory leaks.
   */
  function cleanupInactive(now = getTime()) {
    for (const [key, entry] of store.entries()) {
      entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);
      if (entry.timestamps.length === 0 && now - entry.lastRequestTime >= windowMs) {
        store.delete(key);
      }
    }
  }

  const limiterMiddleware = function rateLimiter(req, res, next) {
    const rawKey = typeof keyGenerator === 'function' ? keyGenerator(req) : null;
    const key = rawKey !== undefined && rawKey !== null ? String(rawKey) : '';

    if (!key) {
      if (typeof onMissingKey === 'function') {
        return onMissingKey(req, res, next);
      }
      return next();
    }

    const now = getTime();

    let entry = store.get(key);
    if (!entry) {
      // Bound map memory before inserting a new bucket
      if (maxMapSize > 0 && store.size >= maxMapSize) {
        cleanupInactive(now);
        while (store.size >= maxMapSize) {
          const oldestKey = store.keys().next().value;
          if (oldestKey === undefined) break;
          store.delete(oldestKey);
        }
      }
      entry = {
        lastRequestTime: 0,
        timestamps: []
      };
      store.set(key, entry);
    } else {
      // Refresh key recency in Map iteration order
      store.delete(key);
      store.set(key, entry);
    }

    // Filter out expired timestamps for this key
    entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);

    // Check minimum consecutive interval constraint (burst throttle)
    if (minIntervalMs > 0 && entry.lastRequestTime > 0) {
      const elapsedSinceLast = now - entry.lastRequestTime;
      if (elapsedSinceLast < minIntervalMs) {
        const retryAfterMs = minIntervalMs - elapsedSinceLast;
        const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));

        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: burstMessage(retryAfterSeconds)
          }
        });
      }
    }

    // Check rolling window request limit constraint
    if (entry.timestamps.length >= maxRequests) {
      const oldestTimestamp = entry.timestamps[0];
      const timeUntilExpireMs = windowMs - (now - oldestTimestamp);
      const retryAfterSeconds = Math.max(1, Math.ceil(timeUntilExpireMs / 1000));

      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: windowMessage(retryAfterSeconds)
        }
      });
    }

    // Request permitted: record timestamps and advance
    entry.lastRequestTime = now;
    entry.timestamps.push(now);

    next();
  };

  limiterMiddleware.store = store;
  limiterMiddleware.cleanupInactive = cleanupInactive;
  limiterMiddleware.reset = () => store.clear();
  limiterMiddleware.maxRequests = maxRequests;

  return limiterMiddleware;
}

/**
 * User-scoped rate limiter for KEK rotation (SEC-05).
 */
export function createRotationRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.user?._id?.toString(),
    onMissingKey: (req, res) =>
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      }),
    burstMessage: (retryAfterSeconds) =>
      `Too many rotation requests. Please wait ${retryAfterSeconds} second(s) before trying again.`,
    windowMessage: () =>
      `Key rotation rate limit exceeded. You can perform at most ${maxRequests} rotations per 15 minutes. Please try again later.`
  });
}

/**
 * IP-scoped rate limiter for authentication endpoints (register, login, google).
 */
export function createAuthIpRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxRequests = 30,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.ip || req.socket?.remoteAddress || 'unknown',
    windowMessage: (retryAfterSeconds) =>
      `Too many authentication attempts from this IP. Please try again in ${retryAfterSeconds} second(s).`
  });
}

/**
 * Email-scoped rate limiter for credentialed authentication endpoints (register, login).
 * Non-string or empty emails pass through to controller 400 validation.
 */
export function createAuthEmailRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxRequests = 10,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) =>
      typeof req.body?.email === 'string' && req.body.email.trim()
        ? req.body.email.trim().toLowerCase()
        : null,
    windowMessage: (retryAfterSeconds) =>
      `Too many authentication attempts for this email. Please try again in ${retryAfterSeconds} second(s).`
  });
}

/**
 * User-scoped rate limiter for chat completion endpoints.
 */
export function createChatRateLimiter({
  windowMs = 60 * 1000,
  maxRequests = 60,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.user?._id?.toString(),
    onMissingKey: (req, res) =>
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      }),
    windowMessage: (retryAfterSeconds) =>
      `Chat rate limit exceeded. Please wait ${retryAfterSeconds} second(s) before sending another message.`
  });
}

/**
 * User-scoped rate limiter for dataset upload endpoints.
 */
export function createUploadRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxRequests = 20,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.user?._id?.toString(),
    onMissingKey: (req, res) =>
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      }),
    windowMessage: (retryAfterSeconds) =>
      `Dataset upload rate limit exceeded. Please try again in ${retryAfterSeconds} second(s).`
  });
}

/**
 * User-scoped rate limiter for sandboxed code execution endpoints.
 */
export function createExecuteRateLimiter({
  windowMs = 5 * 60 * 1000,
  maxRequests = 15,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.user?._id?.toString(),
    onMissingKey: (req, res) =>
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      }),
    windowMessage: (retryAfterSeconds) =>
      `Code execution rate limit exceeded. Please try again in ${retryAfterSeconds} second(s).`
  });
}

/**
 * User-scoped rate limiter for BYOK key validation and save operations (outbound HTTPS guard).
 */
export function createKeyOpsRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxRequests = 120,
  minIntervalMs = 0,
  getTime = () => Date.now(),
  maxMapSize = MAX_MAP_SIZE
} = {}) {
  return createRateLimiter({
    windowMs,
    maxRequests,
    minIntervalMs,
    getTime,
    maxMapSize,
    keyGenerator: (req) => req.user?._id?.toString(),
    onMissingKey: (req, res) =>
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      }),
    windowMessage: (retryAfterSeconds) =>
      `API key operation rate limit exceeded. Please try again in ${retryAfterSeconds} second(s).`
  });
}

// Export default singleton instances for production routes
export const rotationRateLimiter = createRotationRateLimiter();
export const keyOpsRateLimiter = createKeyOpsRateLimiter();
export const authIpRateLimiter = createAuthIpRateLimiter();
export const authEmailRateLimiter = createAuthEmailRateLimiter();
export const chatRateLimiter = createChatRateLimiter();
export const uploadRateLimiter = createUploadRateLimiter();
export const executeRateLimiter = createExecuteRateLimiter();

export default rotationRateLimiter;
