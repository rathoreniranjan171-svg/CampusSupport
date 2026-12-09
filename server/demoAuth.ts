import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CanonicalRole, User } from '../src/types/domain.ts';

export interface DemoAccountRecord {
  uid: string;
  email: string;
  password: string;
  display_name: string;
  role: CanonicalRole;
  roles: {
    staff: boolean;
    faq_admin: boolean;
  };
  roleLabel: string;
}

export const DEMO_ACCOUNTS: DemoAccountRecord[] = [
  {
    uid: 'demo_campus_user',
    email: 'campus.user@campus.demo',
    password: 'CampusUser#2026',
    display_name: 'Alex Rivera (Demo Campus User)',
    role: 'user',
    roles: { staff: false, faq_admin: false },
    roleLabel: 'Campus Users',
  },
  {
    uid: 'demo_helpdesk_staff',
    email: 'helpdesk.staff@campus.demo',
    password: 'StaffDesk#2026',
    display_name: 'Jordan Lee (Demo Staff)',
    role: 'staff',
    roles: { staff: true, faq_admin: true },
    roleLabel: 'Help Desk Staff',
  },
];

export const PUBLIC_DEMO_CREDENTIALS = DEMO_ACCOUNTS.map((acc) => ({
  uid: acc.uid,
  email: acc.email,
  password: acc.password,
  display_name: acc.display_name,
  role: acc.role,
  roleLabel: acc.roleLabel,
}));

const RUNTIME_DIR = path.resolve(process.cwd(), 'server', '.runtime');
const SECRET_FILE = path.join(RUNTIME_DIR, 'demo-secret.key');
const TOKEN_PREFIX = 'demo.';
const TOKEN_TTL_SECONDS = 24 * 60 * 60;

let cachedSecret: string | null = null;

export function getDemoSigningSecret(): string {
  if (process.env.DEMO_SESSION_SECRET && process.env.DEMO_SESSION_SECRET.trim().length >= 16) {
    return process.env.DEMO_SESSION_SECRET.trim();
  }
  if (cachedSecret) return cachedSecret;

  try {
    if (!fs.existsSync(RUNTIME_DIR)) {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    }
    if (fs.existsSync(SECRET_FILE)) {
      const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (existing.length >= 32) {
        cachedSecret = existing;
        return cachedSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
    cachedSecret = generated;
    return cachedSecret;
  } catch {
    cachedSecret = crypto.randomBytes(32).toString('hex');
    return cachedSecret;
  }
}

function timingSafeEqualsText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function authenticateDemoCredentials(
  emailInput: string,
  passwordInput: string
): DemoAccountRecord | null {
  const normalizedEmail = emailInput.trim().toLowerCase();
  const candidatePassword = passwordInput;
  for (const acc of DEMO_ACCOUNTS) {
    if (acc.email.toLowerCase() === normalizedEmail) {
      if (timingSafeEqualsText(candidatePassword, acc.password)) {
        return acc;
      }
      return null;
    }
  }
  return null;
}

export function isDemoToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX);
}

export interface DemoTokenPayload {
  uid: string;
  email: string;
  display_name: string;
  role: CanonicalRole;
  roles: { staff: boolean; faq_admin: boolean };
  roleLabel: string;
  iat: number;
  exp: number;
}

export function signDemoToken(account: DemoAccountRecord): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: DemoTokenPayload = {
    uid: account.uid,
    email: account.email,
    display_name: account.display_name,
    role: account.role,
    roles: account.roles,
    roleLabel: account.roleLabel,
    iat: nowSec,
    exp: nowSec + TOKEN_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDemoSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${TOKEN_PREFIX}${encodedPayload}.${sig}`;
}

export function verifyDemoToken(token: string): User | null {
  if (!isDemoToken(token)) return null;
  const raw = token.slice(TOKEN_PREFIX.length);
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const [encodedPayload, encodedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getDemoSigningSecret())
    .update(encodedPayload)
    .digest('base64url');

  if (!timingSafeEqualsText(encodedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as DemoTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed || typeof parsed.uid !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < nowSec) {
      return null;
    }
    const account = DEMO_ACCOUNTS.find((a) => a.uid === parsed.uid);
    if (!account) return null;

    const isStaffRole = Boolean(parsed.roles?.staff || parsed.roles?.faq_admin);
    return {
      id: account.uid,
      display_name: account.display_name,
      email: account.email,
      role: isStaffRole ? 'staff' : 'user',
      roles: { staff: isStaffRole, faq_admin: isStaffRole },
      roleLabel: isStaffRole ? 'Help Desk Staff' : 'Campus Users',
    };
  } catch {
    return null;
  }
}
