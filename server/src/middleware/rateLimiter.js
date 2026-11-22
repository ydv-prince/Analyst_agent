/**
 * In-Memory User-Scoped Rate Limiter for Sensitive Cryptographic Operations.
 *
 * Enforces two constraints per authenticated user:
 * 1. Minimum interval between consecutive requests (burst throttle).
 * 2. Maximum requests allowed in a rolling time window.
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

export function createRotationRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  getTime = () => Date.now()
} = {}) {
  // Map<userIdString, { lastRequestTime: number, timestamps: number[] }>
  const store = new Map();

  /**
   * Cleans up expired user buckets to prevent memory leaks.
   */
  function cleanupInactive(now) {
    for (const [userId, entry] of store.entries()) {
      entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);
      if (entry.timestamps.length === 0 && now - entry.lastRequestTime >= windowMs) {
        store.delete(userId);
      }
    }
  }

  const limiterMiddleware = function rotationRateLimiter(req, res, next) {
    // 1. Derive user identity strictly from req.user._id (populated by requireAuth)
    const userId = req.user?._id?.toString();

    // 2. Reject safely if authenticated user identity is missing
    if (!userId) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required. Missing user identity.'
        }
      });
    }

    const now = getTime();

    // Passive cleanup if store grows beyond limit
    if (store.size > MAX_MAP_SIZE) {
      cleanupInactive(now);
    }

    let entry = store.get(userId);
    if (!entry) {
      entry = {
        lastRequestTime: 0,
        timestamps: []
      };
      store.set(userId, entry);
    }

    // Filter out expired timestamps for this user
    entry.timestamps = entry.timestamps.filter((t) => now - t < windowMs);

    // 3. Check minimum consecutive interval constraint (burst throttle)
    if (entry.lastRequestTime > 0) {
      const elapsedSinceLast = now - entry.lastRequestTime;
      if (elapsedSinceLast < minIntervalMs) {
        const retryAfterMs = minIntervalMs - elapsedSinceLast;
        const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));

        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: `Too many rotation requests. Please wait ${retryAfterSeconds} second(s) before trying again.`
          }
        });
      }
    }

    // 4. Check rolling window request limit constraint
    if (entry.timestamps.length >= maxRequests) {
      const oldestTimestamp = entry.timestamps[0];
      const timeUntilExpireMs = windowMs - (now - oldestTimestamp);
      const retryAfterSeconds = Math.max(1, Math.ceil(timeUntilExpireMs / 1000));

      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: `Key rotation rate limit exceeded. You can perform at most ${maxRequests} rotations per 15 minutes. Please try again later.`
        }
      });
    }

    // 5. Request permitted: record timestamps and advance
    entry.lastRequestTime = now;
    entry.timestamps.push(now);

    next();
  };

  // Attach store and helpers for deterministic testing and inspection
  limiterMiddleware.store = store;
  limiterMiddleware.cleanupInactive = cleanupInactive;
  limiterMiddleware.reset = () => store.clear();

  return limiterMiddleware;
}

// Export default singleton instance for production routes
export const rotationRateLimiter = createRotationRateLimiter();
export default rotationRateLimiter;
