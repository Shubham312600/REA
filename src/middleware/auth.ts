import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthenticatedFirebaseUser {
  uid: string;
  email: string;
  decoded: DecodedIdToken;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: DecodedIdToken;
      firebaseUser?: AuthenticatedFirebaseUser;
    }
  }
}

export async function verifyFirebaseBearerToken(
  authHeader: string | undefined,
): Promise<AuthenticatedFirebaseUser | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length < 32) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : '',
      decoded,
    };
  } catch {
    return null;
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const verified = await verifyFirebaseBearerToken(req.headers.authorization);
  if (!verified) {
    res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Valid authentication token required.',
    });
    return;
  }
  req.user = verified.decoded;
  req.firebaseUser = verified;
  next();
}
