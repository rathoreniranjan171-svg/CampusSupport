import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDemoSigningSecret } from './demoAuth.ts';

export interface GoogleSessionRecord {
  sessionId: string;
  uid: string;
  email: string;
  idToken: string;
  expMs: number;
}

const RUNTIME_DIR = path.resolve(process.cwd(), 'server', '.runtime');
const SESSIONS_FILE = path.join(RUNTIME_DIR, 'google-sessions.json');
const TOKEN_PREFIX = 'gsess.';

let sessionCache: Map<string, GoogleSessionRecord> | null = null;

function timingSafeEqualsText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function ensureLoaded(): Map<string, GoogleSessionRecord> {
  if (sessionCache) return sessionCache;
  const map = new Map<string, GoogleSessionRecord>();
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')) as GoogleSessionRecord[];
      const now = Date.now();
      if (Array.isArray(parsed)) {
        for (const rec of parsed) {
          if (rec && rec.sessionId && rec.idToken && typeof rec.expMs === 'number' && rec.expMs > now) {
            map.set(rec.sessionId, rec);
          }
        }
      }
    }
  } catch {
    // Start fresh if corrupt
  }
  sessionCache = map;
  return sessionCache;
}

function persistSessions(): void {
  if (!sessionCache) return;
  try {
    if (!fs.existsSync(RUNTIME_DIR)) {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    }
    const now = Date.now();
    const active: GoogleSessionRecord[] = [];
    for (const [id, rec] of sessionCache.entries()) {
      if (rec.expMs <= now) {
        sessionCache.delete(id);
      } else {
        active.push(rec);
      }
    }
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(active), { mode: 0o600 });
  } catch {
    // Non-fatal; in-memory sessionCache remains authoritative
  }
}

export function isGoogleSessionToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX);
}

export function issueGoogleSession(
  uid: string,
  email: string,
  idToken: string,
  expMs: number
): string {
  const map = ensureLoaded();
  const sessionId = crypto.randomUUID().replace(/-/g, '');
  map.set(sessionId, {
    sessionId,
    uid,
    email,
    idToken,
    expMs,
  });
  persistSessions();

  const sig = crypto
    .createHmac('sha256', getDemoSigningSecret())
    .update(sessionId)
    .digest('base64url');
  return `${TOKEN_PREFIX}${sessionId}.${sig}`;
}

export function resolveGoogleSession(token: string): GoogleSessionRecord | null {
  if (!isGoogleSessionToken(token)) return null;
  const raw = token.slice(TOKEN_PREFIX.length);
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const [sessionId, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getDemoSigningSecret())
    .update(sessionId)
    .digest('base64url');

  if (!timingSafeEqualsText(sig, expectedSig)) {
    return null;
  }

  const map = ensureLoaded();
  const rec = map.get(sessionId);
  if (!rec) return null;
  if (rec.expMs <= Date.now()) {
    map.delete(sessionId);
    persistSessions();
    return null;
  }
  return rec;
}
