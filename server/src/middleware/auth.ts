import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

export const generateTokens = (payload: { id: string; email: string }) => {
  const accessToken = jwt.sign(
    payload,
    process.env.JWT_SECRET!,
    { expiresIn: '15m' }
  );

  const refreshToken = jwt.sign(
    payload,
    process.env.JWT_SECRET_REFRESH!,
    { expiresIn: '7d' }
  );

  return { accessToken, refreshToken };
};

export const verifyToken = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET!) as { id: string; email: string };
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({ error: 'Invalid or expired token' });
  }
};

/**
 * Decode a valid access token if present and set req.user, but never reject the request.
 * Runs app-wide BEFORE rate limiters so authenticated traffic is keyed by user id (routes still enforce
 * verifyToken themselves). Signature-verified, so the key can't be spoofed with a forged token.
 */
export const attachUser = (req: AuthRequest, _res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (token && process.env.JWT_SECRET) {
    try {
      req.user = jwt.verify(token, process.env.JWT_SECRET) as { id: string; email: string };
    } catch {
      /* invalid/expired: treat as anonymous; the route's verifyToken will reject if auth is required */
    }
  }
  next();
};

export const verifyRefreshToken = (refreshToken: string) => {
  try {
    return jwt.verify(refreshToken, process.env.JWT_SECRET_REFRESH!) as { id: string; email: string };
  } catch (error) {
    throw new Error('Invalid refresh token');
  }
};