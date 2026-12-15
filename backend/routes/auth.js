import { Router } from 'express';
import { UserModel } from '../models/index.js';
import {
  createJWT,
  verifyJWT,
  hashPassword,
  generateSalt,
  activeSessions,
} from '../middleware/auth.js';

import crypto from 'crypto';

export const authRouter = Router();

const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'sachinkumar.gheura@gmail.com').trim().toLowerCase();

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Reusable password verification helper (salted SHA-256 or legacy bare SHA-256 only; no hardcoded passwords)
export function verifyPassword(inputPassword, user) {
  if (!user || typeof inputPassword !== 'string' || !inputPassword) return false;

  // 1. Salted SHA-256
  if (user.passwordSalt && user.passwordHash) {
    const computed = hashPassword(inputPassword, user.passwordSalt);
    if (safeEqual(computed, String(user.passwordHash))) return true;
  }

  // 2. Legacy bare SHA-256 (only if no salt was stored)
  if (!user.passwordSalt && user.passwordHash) {
    const bareSha256 = crypto.createHash('sha256').update(inputPassword).digest('hex');
    if (safeEqual(bareSha256, String(user.passwordHash))) return true;
  }

  return false;
}

// 1. REGISTER DISABLED (Single Admin Only Rule)
authRouter.post('/register', async (_req, res) => {
  return res.status(403).json({
    success: false,
    error: 'Admin registration is disabled. Only one admin account is allowed.',
  });
});

// 2. LOGIN WITH USERNAME OR EMAIL AND PASSWORD (Verified in MongoDB or env ADMIN_PASSWORD)
authRouter.post('/login', async (req, res) => {
  try {
    const { identifier, username, email, password } = req.body || {};
    const loginKey = String(identifier || username || email || '').trim().toLowerCase();

    if (!loginKey || typeof password !== 'string' || !password) {
      return res.status(400).json({
        success: false,
        error: 'Please enter your username/email and password.',
      });
    }

    const allUsers = await UserModel.find();

    // Match all candidate users by username or email (in case multiple records share an email)
    const matchingUsers = allUsers.filter(
      (u) =>
        (u.username && u.username.toLowerCase() === loginKey) ||
        (u.email && u.email.toLowerCase() === loginKey)
    );

    let user = matchingUsers.find((u) => verifyPassword(password, u)) || matchingUsers[0];

    const hasExistingAdmin = allUsers.some((u) => (u.role || 'admin') === 'admin');
    const envInitialPassword = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
    const isAdminLoginKey =
      loginKey === 'admin' ||
      loginKey === DEFAULT_ADMIN_EMAIL;

    // Only allow ADMIN_INITIAL_PASSWORD bootstrap login when no admin account exists in the database yet
    if (
      !hasExistingAdmin &&
      envInitialPassword &&
      isAdminLoginKey &&
      safeEqual(password, envInitialPassword)
    ) {
      user = {
        id: 'admin_default',
        _id: 'admin_default',
        username: 'admin',
        email: DEFAULT_ADMIN_EMAIL,
        name: 'Sachin Kumar (Admin)',
        role: 'admin',
      };
    } else if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Invalid username/email or password.',
      });
    } else if (!verifyPassword(password, user)) {
      return res.status(401).json({
        success: false,
        error: 'Incorrect password. Please try again.',
      });
    }

    const safeUser = {
      id: user.id || user._id,
      username: user.username || 'admin',
      email: user.email || DEFAULT_ADMIN_EMAIL,
      name: user.name || 'Sachin Kumar (Admin)',
      role: user.role || 'admin',
    };

    // Issue signed JWT token
    const token = createJWT(safeUser);

    return res.json({
      success: true,
      message: `Logged in successfully as ${safeUser.username}!`,
      token,
      user: safeUser,
    });
  } catch (err) {
    console.error('[Auth Login Error]:', err);
    return res.status(500).json({
      success: false,
      error: `Login error: ${err.message}`,
    });
  }
});

// 3. GET CURRENT LOGGED IN USER (/api/auth/me)
authRouter.get('/me', (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Not authenticated. No authorization token provided.',
    });
  }

  const user = verifyJWT(token);

  if (user) {
    return res.json({
      success: true,
      user,
    });
  }

  return res.status(401).json({
    success: false,
    error: 'Not authenticated or session expired.',
  });
});

// 4. LOGOUT
authRouter.post('/logout', (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (token) {
    activeSessions.delete(token);
  }
  return res.json({ success: true, message: 'Logged out successfully.' });
});

// 5. ENV-CONFIGURED PASSCODE VERIFY (Returns Signed JWT only when ADMIN_PASSCODE env var matches)
authRouter.post('/verify', (req, res) => {
  const { passcode } = req.body || {};
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();

  if (!envPasscode) {
    return res.status(403).json({
      success: false,
      error: 'Passcode login is disabled. Sign in with your admin username/password or configure ADMIN_PASSCODE on the server.',
    });
  }

  if (typeof passcode === 'string' && safeEqual(passcode, envPasscode)) {
    const safeUser = {
      id: 'master_admin',
      username: 'admin',
      email: DEFAULT_ADMIN_EMAIL,
      name: 'Sachin Kumar (Admin)',
      role: 'admin',
    };
    const token = createJWT(safeUser);

    return res.json({
      success: true,
      role: 'admin',
      databaseAccess: 'MongoDB Full Read/Write/Delete',
      user: safeUser,
      token,
    });
  }

  return res.status(401).json({
    success: false,
    error: 'Invalid credentials or passcode.',
  });
});

// 6. CHANGE PASSWORD (For authenticated or current-password-verified admins)
authRouter.post('/change-password', async (req, res) => {
  try {
    const { identifier, currentPassword, newPassword } = req.body || {};
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();

    let authenticatedUser = null;
    if (token) {
      const verified = verifyJWT(token);
      if (verified && verified.role === 'admin') {
        authenticatedUser = verified;
      }
    }

    if (!authenticatedUser && !currentPassword) {
      return res.status(401).json({
        success: false,
        error: 'Authentication or current password is required to change your password.',
      });
    }

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 6 characters long.',
      });
    }

    const allUsers = await UserModel.find();
    let targetUser = null;

    if (authenticatedUser?.username || authenticatedUser?.email) {
      const authUsername = String(authenticatedUser.username || '').toLowerCase();
      const authEmail = String(authenticatedUser.email || '').toLowerCase();
      targetUser = allUsers.find(
        (u) =>
          (u.username && authUsername && u.username.toLowerCase() === authUsername) ||
          (u.email && authEmail && u.email.toLowerCase() === authEmail)
      );
    }

    if (!targetUser && identifier) {
      const cleanKey = String(identifier).trim().toLowerCase();
      targetUser = allUsers.find(
        (u) =>
          (u.username && u.username.toLowerCase() === cleanKey) ||
          (u.email && u.email.toLowerCase() === cleanKey)
      );
    }

    // If an authenticated admin exists via env login but has no DB record yet, create it with the new password
    if (!targetUser && authenticatedUser?.role === 'admin') {
      const newSalt = generateSalt();
      const newHash = hashPassword(newPassword, newSalt);
      const created = await UserModel.create({
        username: authenticatedUser.username || 'admin',
        email: authenticatedUser.email || DEFAULT_ADMIN_EMAIL,
        name: authenticatedUser.name || 'Sachin Kumar (Admin)',
        role: 'admin',
        passwordSalt: newSalt,
        passwordHash: newHash,
        updatedAt: new Date().toISOString(),
      });
      const safeUser = {
        id: created?.id || created?._id || 'admin_default',
        username: created?.username || 'admin',
        email: created?.email || DEFAULT_ADMIN_EMAIL,
        name: created?.name || 'Sachin Kumar (Admin)',
        role: 'admin',
      };
      return res.json({
        success: true,
        message: `Password updated successfully for @${safeUser.username}!`,
        token: createJWT(safeUser),
        user: safeUser,
      });
    }

    if (!targetUser) {
      return res.status(404).json({
        success: false,
        error: 'Admin account not found.',
      });
    }

    // Always verify currentPassword when provided or when caller is not JWT-authenticated
    if (!authenticatedUser || currentPassword) {
      if (!currentPassword || !verifyPassword(currentPassword, targetUser)) {
        return res.status(401).json({
          success: false,
          error: 'Current password is incorrect.',
        });
      }
    }

    // Hash and store new password with fresh salt
    const newSalt = generateSalt();
    const newHash = hashPassword(newPassword, newSalt);

    const updated = await UserModel.findByIdAndUpdate(targetUser.id || targetUser._id, {
      passwordSalt: newSalt,
      passwordHash: newHash,
      updatedAt: new Date().toISOString(),
    });

    const safeUser = {
      id: updated?.id || targetUser.id || targetUser._id,
      username: targetUser.username,
      email: targetUser.email,
      name: targetUser.name,
      role: 'admin',
    };

    const newToken = createJWT(safeUser);

    return res.json({
      success: true,
      message: `Password updated successfully for @${targetUser.username}!`,
      token: newToken,
      user: safeUser,
    });
  } catch (err) {
    console.error('[Change Password Error]:', err);
    return res.status(500).json({
      success: false,
      error: `Password change error: ${err.message}`,
    });
  }
});

// 7. FORGOT / RESET PASSWORD (Requires server-side ADMIN_RECOVERY_KEY or ADMIN_PASSCODE env var)
authRouter.post('/reset-password', async (req, res) => {
  try {
    const { identifier, email, recoveryKey, newPassword } = req.body || {};

    const cleanUsername = String(identifier || '').trim().toLowerCase();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (!cleanUsername && !cleanEmail) {
      return res.status(400).json({
        success: false,
        error: 'Please enter your username or registered email.',
      });
    }

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 6 characters long.',
      });
    }

    const envRecoveryKey = (process.env.ADMIN_RECOVERY_KEY || process.env.ADMIN_PASSCODE || '').trim();
    if (!envRecoveryKey) {
      return res.status(403).json({
        success: false,
        error: 'Password recovery is disabled until ADMIN_RECOVERY_KEY is configured in server environment variables.',
      });
    }

    if (typeof recoveryKey !== 'string' || !safeEqual(recoveryKey, envRecoveryKey)) {
      return res.status(401).json({
        success: false,
        error: 'Invalid recovery key. Please provide the server-configured ADMIN_RECOVERY_KEY.',
      });
    }

    const allUsers = await UserModel.find();

    // Match user by username or email
    let user = allUsers.find(
      (u) =>
        (u.username && cleanUsername && u.username.toLowerCase() === cleanUsername) ||
        (u.email && cleanEmail && u.email.toLowerCase() === cleanEmail)
    );

    const newSalt = generateSalt();
    const newHash = hashPassword(newPassword, newSalt);

    if (!user) {
      if (cleanUsername === 'admin' || cleanEmail === DEFAULT_ADMIN_EMAIL) {
        const created = await UserModel.create({
          username: 'admin',
          email: DEFAULT_ADMIN_EMAIL,
          name: 'Sachin Kumar (Admin)',
          role: 'admin',
          passwordSalt: newSalt,
          passwordHash: newHash,
          updatedAt: new Date().toISOString(),
        });
        return res.json({
          success: true,
          message: `Password for @${created?.username || 'admin'} has been reset successfully! You can now log in with your new password.`,
        });
      }
      return res.status(404).json({
        success: false,
        error: 'No account found matching this username or email.',
      });
    }

    await UserModel.findByIdAndUpdate(user.id || user._id, {
      passwordSalt: newSalt,
      passwordHash: newHash,
      updatedAt: new Date().toISOString(),
    });

    return res.json({
      success: true,
      message: `Password for @${user.username} has been reset successfully! You can now log in with your new password.`,
    });
  } catch (err) {
    console.error('[Reset Password Error]:', err);
    return res.status(500).json({
      success: false,
      error: `Password reset error: ${err.message}`,
    });
  }
});
