import jwt from 'jsonwebtoken';

export const DEV_FALLBACK_JWT_SECRET = 'analyst_agent_jwt_default_dev_secret_key_2026';
const DISALLOWED_PROD_JWT_SECRETS = new Set([
  DEV_FALLBACK_JWT_SECRET,
  'your_jwt_secret_min_32_characters_here'
]);
export const DEFAULT_JWT_TTL_SECONDS = 24 * 60 * 60; // 1 day
export const MIN_JWT_SECRET_BYTES = 32;

function isStrictDeploymentEnv() {
  const env = String(process.env.NODE_ENV || '').trim().toLowerCase();
  return env === 'production' || env === 'prod' || env === 'staging';
}

/**
 * Retrieves and validates the JWT signing secret for the current execution environment.
 *
 * Rules:
 * 1. In production/staging (NODE_ENV in production|prod|staging):
 *    - Must be explicitly configured via process.env.JWT_SECRET.
 *    - Must not be empty or whitespace-only.
 *    - Must not equal the publicly known development fallback or .env.example placeholder secret.
 *    - Must be at least 32 bytes in length (measured via Buffer.byteLength in UTF-8).
 *    - Throws a descriptive configuration error if any condition fails (fail-closed).
 * 2. In non-production (development, test):
 *    - Uses trimmed process.env.JWT_SECRET if provided and non-empty.
 *    - Safely falls back to DEV_FALLBACK_JWT_SECRET if absent, empty, or whitespace-only.
 * 3. Never logs or discloses the secret value in error messages or logs.
 */
export function getJwtSecret() {
  const isProduction = isStrictDeploymentEnv();
  const rawSecret = process.env.JWT_SECRET;

  if (rawSecret !== undefined && rawSecret !== null) {
    const trimmed = String(rawSecret).trim();

    if (trimmed.length === 0) {
      if (isProduction) {
        throw new Error('CRITICAL: JWT_SECRET is configured with an empty or whitespace-only value in production environment.');
      }
      return DEV_FALLBACK_JWT_SECRET;
    }

    if (isProduction && DISALLOWED_PROD_JWT_SECRETS.has(trimmed)) {
      throw new Error('CRITICAL: JWT_SECRET must not use the default development fallback or example placeholder secret in production environment.');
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
 * Resolves the JWT / auth cookie lifetime in seconds.
 * Reads JWT_TTL_SECONDS when it is a positive integer; otherwise uses DEFAULT_JWT_TTL_SECONDS.
 */
export function getJwtTtlSeconds() {
  const raw = process.env.JWT_TTL_SECONDS;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const parsed = Number(String(raw).trim());
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_JWT_TTL_SECONDS;
}

/**
 * Returns the token version embedded in a decoded JWT payload.
 * Legacy tokens issued before token versioning carry no `tv` claim and are treated as version 0.
 */
export function getTokenVersionClaim(decoded) {
  return Number.isInteger(decoded?.tv) ? decoded.tv : 0;
}

/**
 * Signs a JWT for a user entity, embedding the user's current token version.
 */
export function generateToken(user) {
  return jwt.sign(
    {
      id: user._id.toString(),
      email: user.email,
      tv: Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0
    },
    getJwtSecret(),
    { expiresIn: getJwtTtlSeconds() }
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
    sameSite: 'lax',
    maxAge: getJwtTtlSeconds() * 1000 // Matches JWT lifetime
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
    sameSite: 'lax'
  });
}
