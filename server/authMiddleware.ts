import type { NextFunction, Request, Response } from 'express';
import type { CanonicalRole, User } from '../src/types/domain.ts';
import { SERVER_CONFIG } from './config.ts';
import { isDemoToken, verifyDemoToken } from './demoAuth.ts';
import { ApiError } from './errors.ts';
import { adminAuth } from './firebaseAdmin.ts';
import { createDocRest, getDocRest } from './firebaseRest.ts';
import { isGoogleSessionToken, resolveGoogleSession } from './googleSessionStore.ts';

export interface AuthContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  idToken: string;
  user: User;
  isDemo?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function computeCanonicalRole(roles: { staff: boolean; faq_admin: boolean }): CanonicalRole {
  if (roles.staff || roles.faq_admin) return 'staff';
  return 'user';
}

export function computeRoleLabel(roles: { staff: boolean; faq_admin: boolean }): string {
  if (roles.staff || roles.faq_admin) return 'Help Desk Staff';
  return 'Campus Users';
}

function extractRequestToken(req: Request): string | null {
  const customToken = req.header('x-campus-token')?.trim();
  if (customToken) {
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(customToken);
    return bearerMatch && bearerMatch[1] ? bearerMatch[1].trim() : customToken;
  }

  const authHeader =
    req.header('x-campus-authorization') ?? req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match && match[1] ? match[1].trim() : null;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawToken = extractRequestToken(req);
    if (!rawToken) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to access this resource.');
    }

    if (isDemoToken(rawToken)) {
      const demoUser = verifyDemoToken(rawToken);
      if (!demoUser) {
        throw new ApiError(
          401,
          'INVALID_SESSION',
          'Your demo session has expired. Please sign in again.'
        );
      }
      req.auth = {
        uid: demoUser.id,
        email: demoUser.email,
        emailVerified: true,
        idToken: rawToken,
        user: demoUser,
        isDemo: true,
      };
      next();
      return;
    }

    let idToken = rawToken;
    let uid: string;
    let email: string;
    let decodedName: string | undefined;

    if (isGoogleSessionToken(rawToken)) {
      const session = resolveGoogleSession(rawToken);
      if (!session) {
        throw new ApiError(
          401,
          'INVALID_SESSION',
          'Your session has expired. Please sign in again.'
        );
      }
      idToken = session.idToken;
      uid = session.uid;
      email = session.email;
    } else {
      let decoded;
      try {
        decoded = await adminAuth.verifyIdToken(idToken);
      } catch (verifyErr) {
        const code = (verifyErr as { code?: string })?.code ?? 'unknown';
        console.warn(`[AUTH] verifyIdToken failed: code=${code}`);
        throw new ApiError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
      }

      if (!decoded.email || decoded.email_verified !== true) {
        throw new ApiError(
          403,
          'EMAIL_NOT_VERIFIED',
          'A verified Google account email is required to use Campus Support.'
        );
      }

      uid = decoded.uid;
      email = decoded.email;
      decodedName = typeof decoded.name === 'string' ? decoded.name : undefined;
    }

    let userProfile = await getDocRest<User & { created_at?: string; updated_at?: string }>(
      idToken,
      `users/${uid}`
    );

    if (!userProfile) {
      const nowIso = new Date().toISOString();
      const defaultRoles = { staff: false, faq_admin: false };

      const displayName =
        (decodedName && decodedName.trim()) ||
        email.split('@')[0] ||
        'Campus User';

      const newProfile = {
        id: uid,
        display_name: displayName.slice(0, 120),
        email: email.slice(0, 254),
        role: computeCanonicalRole(defaultRoles),
        roles: defaultRoles,
        roleLabel: computeRoleLabel(defaultRoles),
        created_at: nowIso,
        updated_at: nowIso,
      };

      try {
        userProfile = await createDocRest<User & { created_at: string; updated_at: string }>(
          idToken,
          'users',
          uid,
          newProfile
        );
      } catch (createErr) {
        if (createErr instanceof ApiError && createErr.statusCode === 409) {
          const existing = await getDocRest<User & { created_at?: string; updated_at?: string }>(
            idToken,
            `users/${uid}`
          );
          if (existing) {
            userProfile = existing;
          } else {
            throw createErr;
          }
        } else {
          throw createErr;
        }
      }
    }

    const isStaffRole = Boolean(userProfile.roles?.staff || userProfile.roles?.faq_admin);
    const roles = {
      staff: isStaffRole,
      faq_admin: isStaffRole,
    };

    req.auth = {
      uid,
      email,
      emailVerified: true,
      idToken,
      user: {
        id: userProfile.id,
        display_name: userProfile.display_name,
        email: userProfile.email,
        role: computeCanonicalRole(roles),
        roles,
        roleLabel: computeRoleLabel(roles),
      },
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function requireStaff(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    return;
  }
  if (!req.auth.user.roles.staff) {
    next(new ApiError(403, 'FORBIDDEN', 'You do not have access to this page.'));
    return;
  }
  next();
}

export function requireFaqAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    return;
  }
  if (!req.auth.user.roles.faq_admin && !req.auth.user.roles.staff) {
    next(new ApiError(403, 'FORBIDDEN', 'Help Desk Staff permissions are required.'));
    return;
  }
  next();
}

export function requireStaffOrFaqAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    return;
  }
  if (!req.auth.user.roles.staff && !req.auth.user.roles.faq_admin) {
    next(new ApiError(403, 'FORBIDDEN', 'Staff or FAQ manager permissions are required.'));
    return;
  }
  next();
}

export function requireBootstrappedAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    return;
  }
  if (req.auth.email.toLowerCase() !== SERVER_CONFIG.bootstrappedAdminEmail) {
    next(new ApiError(403, 'FORBIDDEN', 'Administrator privileges required.'));
    return;
  }
  next();
}
