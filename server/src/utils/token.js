import jwt from 'jsonwebtoken';

export const DEV_FALLBACK_JWT_SECRET = 'analyst_agent_jwt_default_dev_secret_key_2026';
export const JWT_EXPIRES_IN = '7d';
export const MIN_JWT_SECRET_BYTES = 32;

/**
 * Retrieves and validates the JWT signing secret for the current execution environment.
 *
 * Rules:
 * 1. In production (NODE_ENV === 'production'):
 *    - Must be explicitly configured via process.env.JWT_SECRET.
 *    - Must not be empty or whitespace-only.
 *    - Must not equal the publicly known development fallback secret.
 *    - Must be at least 32 bytes in length (measured via Buffer.byteLength in UTF-8).
 *    - Throws a descriptive configuration error if any condition fails (fail-closed).
 * 2. In non-production (development, test):
 *    - Uses trimmed process.env.JWT_SECRET if provided and non-empty.
 *    - Safely falls back to DEV_FALLBACK_JWT_SECRET if absent, empty, or whitespace-only.
 * 3. Never logs or discloses the secret value in error messages or logs.
 */
export function getJwtSecret() {
  const isProduction = process.env.NODE_ENV === 'production';
  const rawSecret = process.env.JWT_SECRET;

  if (rawSecret !== undefined && rawSecret !== null) {
    const trimmed = String(rawSecret).trim();

    if (trimmed.length === 0) {
      if (isProduction) {
        throw new Error('CRITICAL: JWT_SECRET is configured with an empty or whitespace-only value in production environment.');
      }
      return DEV_FALLBACK_JWT_SECRET;
    }

    if (isProduction && trimmed === DEV_FALLBACK_JWT_SECRET) {
      throw new Error('CRITICAL: JWT_SECRET must not use the default development fallback secret in production environment.');
    }

    if (isProduction) {
      const secretByteLength = Buffer.byteLength(trimmed, 'utf8');
      if (secretByteLength < MIN_JWT_SECRET_BYTES) {
        throw new Error(`CRITICAL: JWT_SECRET is too short in production environment (${secretByteLength} bytes). Minimum length is ${MIN_JWT_SECRET_BYTES} bytes.`);
      }
    }

    return trimmed;
  }

  // Missing JWT_SECRET
  if (isProduction) {
    throw new Error('CRITICAL: JWT_SECRET environment variable is missing in production environment. Set a secure, random JWT_SECRET.');
  }

  return DEV_FALLBACK_JWT_SECRET;
}

/**
 * Validates JWT configuration during application startup.
 * Throws a fatal configuration error in production if the secret is missing or insecure.
 */
export function assertJwtConfig() {
  getJwtSecret();
}

/**
 * Signs a JWT for a user entity.
 */
export function generateToken(user) {
  return jwt.sign(
    {
      id: user._id.toString(),
      email: user.email
    },
    getJwtSecret(),
    { expiresIn: JWT_EXPIRES_IN }
  );
}

/**
 * Verifies and decodes a JWT string.
 */
export function verifyToken(token) {
  return jwt.verify(token, getJwtSecret());
}

/**
 * Sets the authentication JWT cookie on the response.
 */
export function setAuthCookie(res, token) {
  const isProduction = process.env.NODE_ENV === 'production';
  res.cookie('token', token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  });
}

/**
 * Clears the authentication JWT cookie.
 */
export function clearAuthCookie(res) {
  const isProduction = process.env.NODE_ENV === 'production';
  res.clearCookie('token', {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax'
  });
}
