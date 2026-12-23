const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Origin / Fetch-Metadata / Referer CSRF protection middleware for state-changing API requests.
 * Intended for same-origin deployments using HttpOnly cookies.
 */
export function createOriginCheckMiddleware(allowedOrigins = []) {
  const normalizedAllowed = new Set(
    (Array.isArray(allowedOrigins) ? allowedOrigins : [])
      .filter((origin) => typeof origin === 'string' && origin.trim())
      .map((origin) => origin.trim())
  );

  return function originCheckMiddleware(req, res, next) {
    const method = String(req.method || 'GET').toUpperCase();
    if (SAFE_METHODS.has(method)) {
      return next();
    }

    const secFetchSite = req.headers?.['sec-fetch-site'];
    if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') {
      return res.status(403).json({
        error: {
          code: 'CSRF_ORIGIN_MISMATCH',
          message: 'Cross-site state-changing request blocked.'
        }
      });
    }

    const originHeader = req.headers?.origin;
    if (typeof originHeader === 'string' && originHeader.trim()) {
      if (!normalizedAllowed.has(originHeader.trim())) {
        return res.status(403).json({
          error: {
            code: 'CSRF_ORIGIN_MISMATCH',
            message: 'Untrusted request origin blocked.'
          }
        });
      }
      return next();
    }

    const refererHeader = req.headers?.referer;
    if (typeof refererHeader === 'string' && refererHeader.trim() && req.cookies?.token) {
      let refererOrigin = null;
      try {
        refererOrigin = new URL(refererHeader.trim()).origin;
      } catch {
        refererOrigin = null;
      }

      if (!refererOrigin || !normalizedAllowed.has(refererOrigin)) {
        return res.status(403).json({
          error: {
            code: 'CSRF_ORIGIN_MISMATCH',
            message: 'Untrusted request referer blocked.'
          }
        });
      }
    }

    return next();
  };
}

export default createOriginCheckMiddleware;
