import { OAuth2Client } from 'google-auth-library';
import User from '../models/User.js';
import { generateToken, setAuthCookie, clearAuthCookie } from '../utils/token.js';

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

/**
 * POST /api/auth/register
 * Registers a new user with email and password.
 */
export async function register(req, res, next) {
  try {
    const { email, password, displayName } = req.body || {};

    if (!email || typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email.trim())) {
      return res.status(400).json({
        error: {
          code: 'INVALID_EMAIL',
          message: 'A valid email address is required.'
        }
      });
    }

    if (!password || typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({
        error: {
          code: 'WEAK_PASSWORD',
          message: 'Password must be at least 8 characters long.'
        }
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await User.findOne({ email: normalizedEmail });

    if (existingUser) {
      return res.status(409).json({
        error: {
          code: 'EMAIL_ALREADY_EXISTS',
          message: 'An account with this email address already exists.'
        }
      });
    }

    const passwordHash = await User.hashPassword(password);
    let user;
    try {
      user = await User.create({
        email: normalizedEmail,
        passwordHash,
        displayName: displayName && typeof displayName === 'string' && displayName.trim() ? displayName.trim() : 'Data Analyst',
        authProvider: 'local'
      });
    } catch (createErr) {
      if (createErr?.code === 11000) {
        return res.status(409).json({
          error: {
            code: 'EMAIL_ALREADY_EXISTS',
            message: 'An account with this email address already exists.'
          }
        });
      }
      throw createErr;
    }

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(201).json({
      user,
      token
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/auth/login
 * Authenticates user with email and password.
 */
export async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};

    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        error: {
          code: 'MISSING_CREDENTIALS',
          message: 'Valid email and password strings are required.'
        }
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || !user.passwordHash) {
      return res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
    }

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(200).json({
      user,
      token
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/auth/google
 * Authenticates or registers user via Google OAuth ID token credential.
 */
export async function googleAuth(req, res, next) {
  try {
    const { credential } = req.body || {};

    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({
        error: {
          code: 'MISSING_CREDENTIAL',
          message: 'Google ID token credential is required.'
        }
      });
    }

    const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
    if (!googleClientId) {
      return res.status(503).json({
        error: {
          code: 'GOOGLE_AUTH_UNAVAILABLE',
          message: 'Google authentication is not configured.'
        }
      });
    }

    let payload;
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: googleClientId
      });
      payload = ticket.getPayload();
    } catch (verifyErr) {
      return res.status(401).json({
        error: {
          code: 'INVALID_GOOGLE_TOKEN',
          message: 'Google token verification failed.'
        }
      });
    }

    const { sub: googleId, email, name, picture, email_verified } = payload || {};

    if (!googleId) {
      return res.status(401).json({
        error: {
          code: 'INVALID_GOOGLE_TOKEN',
          message: 'Google token payload is missing subject identity (sub).'
        }
      });
    }

    // 1. Check if an account is already linked to this verified Google sub
    let user = await User.findOne({ googleId });

    if (user) {
      // Legitimate authentication for already-linked Google identity
      // Update avatar only if currently missing; do not overwrite email or profile
      if (picture && !user.avatarUrl) {
        user.avatarUrl = picture;
        await user.save();
      }
      const token = generateToken(user);
      setAuthCookie(res, token);
      return res.status(200).json({
        user,
        token
      });
    }

    // 2. Account linking by email or new account creation REQUIRES verified email
    if (!email || typeof email !== 'string' || email_verified !== true) {
      return res.status(403).json({
        error: {
          code: 'UNVERIFIED_EMAIL',
          message: 'Google account email must be verified to link or create an account.'
        }
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // 3. Search for existing local user matching the verified email
    user = await User.findOne({ email: normalizedEmail });

    if (user) {
      // Link Google ID to existing verified account and rotate tokenVersion to revoke prior local sessions
      user.googleId = googleId;
      user.authProvider = user.passwordHash ? 'both' : 'google';
      user.tokenVersion = (Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0) + 1;
      if (picture && !user.avatarUrl) {
        user.avatarUrl = picture;
      }
      await user.save();
    } else {
      // Create new account for verified Google user
      try {
        user = await User.create({
          email: normalizedEmail,
          googleId,
          displayName: name && typeof name === 'string' && name.trim() ? name.trim() : 'Data Analyst',
          avatarUrl: picture || null,
          authProvider: 'google'
        });
      } catch (createErr) {
        if (createErr?.code === 11000) {
          return res.status(409).json({
            error: {
              code: 'EMAIL_ALREADY_EXISTS',
              message: 'An account with this email address already exists. Please retry sign-in.'
            }
          });
        }
        throw createErr;
      }
    }

    const token = generateToken(user);
    setAuthCookie(res, token);

    return res.status(200).json({
      user,
      token
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/auth/logout
 * Revokes all previously issued JWTs for the authenticated user (if any) by
 * incrementing tokenVersion, then clears the authentication cookie.
 * Note: revocation applies to every session/device of the user ("sign out everywhere").
 */
export async function logout(req, res, next) {
  try {
    if (req.user?._id) {
      await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
    }
    clearAuthCookie(res);
    return res.status(200).json({
      success: true,
      message: 'Logged out successfully.'
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/auth/me
 * Retrieves the currently authenticated user profile.
 */
export async function getCurrentUser(req, res) {
  return res.status(200).json({
    user: req.user
  });
}
