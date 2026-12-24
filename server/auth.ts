import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AppLanguage, UserProfile } from '../shared/types.ts';
import {
  createSession,
  createUser,
  deleteSessionByHash,
  getUserBySessionHash,
  purgeExpiredSessions,
} from './db.ts';

const BCRYPT_ROUNDS = 12;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  sessionTokenHash?: string;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export function issueSession(userId: string, isGuest = false): { token: string; expiresAt: string } {
  purgeExpiredSessions();
  const token = generateOpaqueToken();
  const tokenHash = hashToken(token);
  const ttl = isGuest ? GUEST_SESSION_TTL_MS : SESSION_TTL_MS;
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  createSession(tokenHash, userId, expiresAt);
  return { token, expiresAt };
}

export function revokeSession(rawToken: string): void {
  const tokenHash = hashToken(rawToken);
  deleteSessionByHash(tokenHash);
}

export async function createGuestUserAndSession(language: AppLanguage): Promise<{
  user: UserProfile;
  token: string;
  expiresAt: string;
}> {
  const randomSuffix = crypto.randomBytes(6).toString('hex');
  const unreachableSecret = crypto.randomBytes(32).toString('base64url');
  const passwordHash = await hashPassword(unreachableSecret);
  const user = createUser({
    name: 'Guest Analyst',
    email: `guest-${randomSuffix}@guest.local`,
    passwordHash,
    preferredLanguage: language,
    isGuest: true,
  });
  const { token, expiresAt } = issueSession(user.id, true);
  return { user, token, expiresAt };
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length >= 20 ? token : null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in to continue.' });
    return;
  }

  const tokenHash = hashToken(token);
  const user = getUserBySessionHash(tokenHash);
  if (!user) {
    res.status(401).json({ error: 'Your session has expired or is invalid. Please sign in again.' });
    return;
  }

  req.user = user;
  req.sessionTokenHash = tokenHash;
  next();
}
