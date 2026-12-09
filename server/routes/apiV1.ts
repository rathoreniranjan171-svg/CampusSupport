import crypto from 'node:crypto';
import { type NextFunction, type Request, type Response, Router } from 'express';
import type {
  AssistiveMode,
  Conversation,
  FAQ,
  MatcherConfig,
  Message,
  Ticket,
  TicketEvent,
  TicketStatus,
  User,
} from '../../src/types/domain.ts';
import { composeGroundedAnswer } from '../aiAdapter.ts';
import {
  computeCanonicalRole,
  computeRoleLabel,
  requireAuth,
  requireBootstrappedAdmin,
  requireFaqAdmin,
  requireStaff,
  requireStaffOrFaqAdmin,
} from '../authMiddleware.ts';
import { SERVER_CONFIG } from '../config.ts';
import {
  authenticateDemoCredentials,
  isDemoToken,
  PUBLIC_DEMO_CREDENTIALS,
  signDemoToken,
} from '../demoAuth.ts';
import { resetDemoStoreToBaseline } from '../demoStore.ts';
import { ApiError } from '../errors.ts';
import { adminAuth } from '../firebaseAdmin.ts';
import { issueGoogleSession } from '../googleSessionStore.ts';
import {
  commitWritesRest,
  createDocRest,
  deleteDocRest,
  type FirestoreBatchWrite,
  fullDocResourceName,
  getDocRest,
  listCollectionRest,
  patchDocRest,
  runQueryRest,
  toFirestoreFields,
} from '../firebaseRest.ts';
import {
  evaluateRetrievalGate,
  FALLBACK_REPLY_BODY,
  RETRIEVAL_ERROR_REPLY_BODY,
} from '../matcher.ts';
import { enforceUserRateLimit } from '../rateLimit.ts';
import { buildSeedFaqs, DEFAULT_APP_CONFIG } from '../seedCatalog.ts';

const CLEAN_SCHEMA_EPOCH = 'v3_stored_faqs_ready';

function isValidId(id: string | undefined): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_\-]{1,128}$/.test(id);
}

function isValidHttpUrl(raw: string): boolean {
  if (raw.length > SERVER_CONFIG.maxUrlLength) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function safeShortHash(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 20);
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function paramStr(req: Request, name: string): string {
  const raw = req.params[name];
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

function parsePagination(req: Request, defaultLimit = 50): { page: number; limit: number } {
  const rawPage = Number(req.query.page ?? 1);
  const rawLimit = Number(req.query.limit ?? defaultLimit);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(200, rawLimit) : defaultLimit;
  return { page, limit };
}

function paginateItems<T>(items: T[], page: number, limit: number): {
  items: T[];
  page: number;
  limit: number;
  has_more: boolean;
} {
  const start = (page - 1) * limit;
  const slice = items.slice(start, start + limit);
  return {
    items: slice,
    page,
    limit,
    has_more: start + limit < items.length,
  };
}

function normalizeMessageForApi(msg: Message): Message {
  const isAssistant = msg.role === 'assistant' || msg.role === 'bot';
  const answerStatus =
    msg.answer_status ??
    (isAssistant ? (msg.faq_id ? 'answered' : 'unresolved') : null);
  return {
    ...msg,
    role: msg.role === 'bot' ? 'assistant' : msg.role,
    answer_status: answerStatus,
  };
}

async function getAppConfig(
  idToken: string
): Promise<MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }> {
  const stored = await getDocRest<
    MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }
  >(idToken, 'app_config/default');
  if (!stored) return DEFAULT_APP_CONFIG;
  return {
    ...DEFAULT_APP_CONFIG,
    ...stored,
    simulateSearchFailure: Boolean(stored.simulateSearchFailure),
  };
}

async function getPublishedFaqsFromDb(
  idToken: string,
  allowPreSeedFallback = false
): Promise<FAQ[]> {
  // BE-1 / ANS-01: Filter published == true in the database query itself
  const results = await runQueryRest<FAQ>(idToken, {
    from: [{ collectionId: 'faqs' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'published' },
        op: 'EQUAL',
        value: { booleanValue: true },
      },
    },
    limit: 300,
  });

  if (results.length === 0 && allowPreSeedFallback && !isDemoToken(idToken)) {
    const cfg = await getDocRest<{ schema_epoch?: string }>(idToken, 'app_config/default');
    if (cfg?.schema_epoch !== CLEAN_SCHEMA_EPOCH) {
      return buildSeedFaqs('system').filter((f) => f.published);
    }
  }

  return results;
}

async function commitInChunks(idToken: string, writes: FirestoreBatchWrite[]): Promise<void> {
  const CHUNK_SIZE = 350;
  for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
    await commitWritesRest(idToken, writes.slice(i, i + CHUNK_SIZE));
  }
}

async function deleteCollectionAll(
  idToken: string,
  collectionPath: string,
  getId: (doc: Record<string, unknown>) => string
): Promise<number> {
  let totalDeleted = 0;
  for (let round = 0; round < 20; round++) {
    const docs = await listCollectionRest<Record<string, unknown>>(idToken, collectionPath, 200);
    if (docs.length === 0) break;
    const deletes: FirestoreBatchWrite[] = docs
      .map((doc) => getId(doc))
      .filter((id) => Boolean(id))
      .map((id) => ({ delete: fullDocResourceName(`${collectionPath}/${id}`) }));
    if (deletes.length === 0) break;
    await commitInChunks(idToken, deletes);
    totalDeleted += deletes.length;
    if (docs.length < 200) break;
  }
  return totalDeleted;
}

async function wipeBackendToCleanState(
  idToken: string,
  actorUid: string
): Promise<{
  deleted_faqs: number;
  deleted_conversations: number;
  deleted_tickets: number;
  deleted_tests: number;
}> {
  let deletedConversations = 0;
  for (let round = 0; round < 20; round++) {
    const convs = await listCollectionRest<Conversation>(idToken, 'conversations', 200);
    if (convs.length === 0) break;
    for (const c of convs) {
      await deleteCollectionAll(idToken, `conversations/${c.id}/messages`, (m) =>
        String(m.id ?? '')
      );
    }
    const convDeletes: FirestoreBatchWrite[] = convs.map((c) => ({
      delete: fullDocResourceName(`conversations/${c.id}`),
    }));
    await commitInChunks(idToken, convDeletes);
    deletedConversations += convs.length;
    if (convs.length < 200) break;
  }

  let deletedTickets = 0;
  for (let round = 0; round < 20; round++) {
    const tickets = await listCollectionRest<Ticket>(idToken, 'tickets', 200);
    if (tickets.length === 0) break;
    for (const t of tickets) {
      await deleteCollectionAll(idToken, `tickets/${t.id}/events`, (ev) =>
        String(ev.id ?? '')
      );
    }
    const ticketDeletes: FirestoreBatchWrite[] = tickets.map((t) => ({
      delete: fullDocResourceName(`tickets/${t.id}`),
    }));
    await commitInChunks(idToken, ticketDeletes);
    deletedTickets += tickets.length;
    if (tickets.length < 200) break;
  }

  const [deletedFaqs, , , deletedTests] = await Promise.all([
    deleteCollectionAll(idToken, 'faqs', (d) => String(d.id ?? '')),
    deleteCollectionAll(idToken, 'conversation_active_tickets', (d) =>
      String(d.conversation_id ?? '')
    ),
    deleteCollectionAll(idToken, 'conversation_tickets', (d) =>
      String(d.conversation_id ?? '')
    ),
    deleteCollectionAll(idToken, 'acceptance_tests', (d) => String(d.id ?? '')),
  ]);

  await commitWritesRest(idToken, [
    {
      update: {
        name: fullDocResourceName('app_config/default'),
        fields: toFirestoreFields({
          ...DEFAULT_APP_CONFIG,
          schema_epoch: CLEAN_SCHEMA_EPOCH,
          updated_at: new Date().toISOString(),
          updated_by: actorUid,
        } as unknown as Record<string, unknown>),
      },
    },
  ]);

  return {
    deleted_faqs: deletedFaqs,
    deleted_conversations: deletedConversations,
    deleted_tickets: deletedTickets,
    deleted_tests: deletedTests,
  };
}

async function seedStoredFaqsToDb(idToken: string, actorUid: string): Promise<number> {
  const seedFaqs = buildSeedFaqs(actorUid);
  const writes: FirestoreBatchWrite[] = seedFaqs.map((faq) => ({
    update: {
      name: fullDocResourceName(`faqs/${faq.id}`),
      fields: toFirestoreFields(faq as unknown as Record<string, unknown>),
    },
  }));
  await commitInChunks(idToken, writes);
  return seedFaqs.length;
}

const inFlightEpochSync = new Map<
  string,
  Promise<MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }>
>();

async function runCleanBackendEpochSync(
  idToken: string,
  uid: string,
  email: string,
  canSeedFaqs = false
): Promise<MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }> {
  const stored = await getDocRest<
    MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }
  >(idToken, 'app_config/default');
  const isBootstrappedAdmin = email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail;

  if (stored?.schema_epoch !== CLEAN_SCHEMA_EPOCH) {
    if (isBootstrappedAdmin) {
      await wipeBackendToCleanState(idToken, uid);
      await seedStoredFaqsToDb(idToken, uid);
      return getAppConfig(idToken);
    }
    if (canSeedFaqs) {
      const existingFaqs = await listCollectionRest<FAQ>(idToken, 'faqs', 20);
      if (existingFaqs.length === 0) {
        await seedStoredFaqsToDb(idToken, uid);
      }
      await commitWritesRest(idToken, [
        {
          update: {
            name: fullDocResourceName('app_config/default'),
            fields: toFirestoreFields({
              ...DEFAULT_APP_CONFIG,
              schema_epoch: CLEAN_SCHEMA_EPOCH,
              updated_at: new Date().toISOString(),
              updated_by: uid,
            } as unknown as Record<string, unknown>),
          },
        },
      ]);
      return getAppConfig(idToken);
    }
  }

  return stored
    ? {
        ...DEFAULT_APP_CONFIG,
        ...stored,
        simulateSearchFailure: Boolean(stored.simulateSearchFailure),
      }
    : DEFAULT_APP_CONFIG;
}

async function ensureCleanBackendEpoch(
  idToken: string,
  uid: string,
  email: string,
  canSeedFaqs = false
): Promise<MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }> {
  if (isDemoToken(idToken)) {
    return getAppConfig(idToken);
  }

  const syncKey = email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail ? 'admin_epoch' : `user:${uid}`;
  const existing = inFlightEpochSync.get(syncKey);
  if (existing) {
    return existing;
  }

  const task = runCleanBackendEpochSync(idToken, uid, email, canSeedFaqs).finally(() => {
    if (inFlightEpochSync.get(syncKey) === task) {
      inFlightEpochSync.delete(syncKey);
    }
  });
  inFlightEpochSync.set(syncKey, task);
  return task;
}

export const apiV1Router = Router();

// --- Public Health Check ---
apiV1Router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    assistive_mode_default: SERVER_CONFIG.assistiveMode,
    threshold_t_default: SERVER_CONFIG.thresholdT,
    margin_m_default: SERVER_CONFIG.marginM,
    timestamp: new Date().toISOString(),
  });
});

// --- Public Demo Credentials & Login ---
apiV1Router.get('/auth/demo-credentials', (_req: Request, res: Response) => {
  res.json({ credentials: PUBLIC_DEMO_CREDENTIALS });
});

apiV1Router.post('/auth/demo-login', (req: Request, res: Response, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      throw new ApiError(400, 'MISSING_CREDENTIALS', 'Please enter both email and password.');
    }

    const account = authenticateDemoCredentials(email, password);
    if (!account) {
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid demo email or password. Use one of the demo accounts shown on the sign-in page.'
      );
    }

    const token = signDemoToken(account);
    res.json({
      token,
      user: {
        id: account.uid,
        display_name: account.display_name,
        email: account.email,
        role: account.role,
        roles: account.roles,
        roleLabel: account.roleLabel,
      },
    });
  } catch (err) {
    next(err);
  }
});

// --- Google Sign-In Opaque Session Exchange (supports WAF-safe hex payload and raw JSON) ---
function decodeSessionExchangeBody(body: unknown): { idToken: string; requestedRole: string } {
  if (body && typeof body === 'object' && typeof (body as { p?: unknown }).p === 'string') {
    const hex = (body as { p: string }).p.trim();
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0 || hex.length > 32768) {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Invalid session exchange payload.');
    }
    try {
      const parsed = JSON.parse(Buffer.from(hex, 'hex').toString('utf8')) as {
        t?: unknown;
        r?: unknown;
      };
      return {
        idToken: typeof parsed?.t === 'string' ? parsed.t.trim() : '',
        requestedRole: typeof parsed?.r === 'string' ? parsed.r.trim() : '',
      };
    } catch {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Malformed session exchange payload.');
    }
  }

  const obj = (body && typeof body === 'object' ? body : {}) as {
    idToken?: unknown;
    role?: unknown;
  };
  return {
    idToken: typeof obj.idToken === 'string' ? obj.idToken.trim() : '',
    requestedRole: typeof obj.role === 'string' ? obj.role.trim() : '',
  };
}

async function handleGoogleSessionExchange(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { idToken, requestedRole } = decodeSessionExchangeBody(req.body);

    if (!idToken) {
      throw new ApiError(400, 'MISSING_TOKEN', 'Google sign-in token is missing.');
    }

    let decoded;
    try {
      decoded = await adminAuth.verifyIdToken(idToken);
    } catch (verifyErr) {
      const code = (verifyErr as { code?: string })?.code ?? 'unknown';
      console.warn(`[AUTH] google-session verifyIdToken failed: code=${code}`);
      throw new ApiError(401, 'INVALID_SESSION', 'Your Google session expired. Please sign in again.');
    }

    if (!decoded.email || decoded.email_verified !== true) {
      throw new ApiError(
        403,
        'EMAIL_NOT_VERIFIED',
        'A verified Google account email is required to use Campus Support.'
      );
    }

    const uid = decoded.uid;
    const email = decoded.email;
    const nowIso = new Date().toISOString();
    const displayName =
      (typeof decoded.name === 'string' && decoded.name.trim()) ||
      email.split('@')[0] ||
      'Campus User';

    let userProfile = await getDocRest<User & { created_at?: string; updated_at?: string }>(
      idToken,
      `users/${uid}`
    );

    let nextRoles: { staff: boolean; faq_admin: boolean };
    if (requestedRole === 'staff') {
      nextRoles = { staff: true, faq_admin: true };
    } else if (requestedRole === 'user') {
      nextRoles = { staff: false, faq_admin: false };
    } else if (userProfile) {
      const isStaffExisting = Boolean(userProfile.roles?.staff || userProfile.roles?.faq_admin);
      nextRoles = { staff: isStaffExisting, faq_admin: isStaffExisting };
    } else {
      nextRoles = { staff: false, faq_admin: false };
    }

    const role = computeCanonicalRole(nextRoles);
    const roleLabel = computeRoleLabel(nextRoles);

    if (!userProfile) {
      const newProfile = {
        id: uid,
        display_name: displayName.slice(0, 120),
        email: email.slice(0, 254),
        role,
        roles: nextRoles,
        roleLabel,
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
          userProfile = await getDocRest<User & { created_at?: string; updated_at?: string }>(
            idToken,
            `users/${uid}`
          );
        } else {
          throw createErr;
        }
      }
    }

    if (userProfile && (requestedRole === 'user' || requestedRole === 'staff' || !userProfile.created_at)) {
      const updatePayload: Record<string, unknown> = {
        role,
        roles: nextRoles,
        roleLabel,
        updated_at: nowIso,
      };
      const updateMask = ['role', 'roles', 'roleLabel', 'updated_at'];
      if (!userProfile.created_at) {
        updatePayload.created_at = nowIso;
        updateMask.push('created_at');
      }
      if (!userProfile.display_name || !userProfile.display_name.trim()) {
        updatePayload.display_name = displayName.slice(0, 120);
        updateMask.push('display_name');
      }
      userProfile = await patchDocRest<User & { created_at?: string; updated_at?: string }>(
        idToken,
        `users/${uid}`,
        updatePayload,
        updateMask,
        true
      );
    }

    const config = await ensureCleanBackendEpoch(
      idToken,
      uid,
      email,
      Boolean(nextRoles.staff || nextRoles.faq_admin)
    );

    const expMs =
      typeof decoded.exp === 'number' && decoded.exp > 0
        ? decoded.exp * 1000
        : Date.now() + 55 * 60 * 1000;
    const sessionToken = issueGoogleSession(uid, email, idToken, expMs);
    const isBootstrappedAdmin = email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail;

    res.json({
      token: sessionToken,
      user: {
        id: userProfile?.id ?? uid,
        display_name: userProfile?.display_name ?? displayName,
        email: userProfile?.email ?? email,
        role,
        roles: nextRoles,
        roleLabel,
      },
      is_bootstrapped_admin: isBootstrappedAdmin,
      config: {
        thresholdT: config.thresholdT,
        marginM: config.marginM,
        mode: config.mode,
        simulateApiOutage: config.simulateApiOutage,
        simulateSearchFailure: Boolean(config.simulateSearchFailure),
        simulateTicketError: config.simulateTicketError,
        simulateOffline: config.simulateOffline,
      },
    });
  } catch (err) {
    next(err);
  }
}

apiV1Router.post('/auth/google-session', handleGoogleSessionExchange);
apiV1Router.post('/auth/session-exchange', handleGoogleSessionExchange);

// --- Authenticated Session & Bootstrap ---
apiV1Router.get('/me', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const config = await ensureCleanBackendEpoch(
      auth.idToken,
      auth.uid,
      auth.email,
      Boolean(auth.user.roles.staff || auth.user.roles.faq_admin)
    );
    const isBootstrappedAdmin =
      !auth.isDemo && auth.email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail;

    res.json({
      user: auth.user,
      is_bootstrapped_admin: isBootstrappedAdmin,
      config: {
        thresholdT: config.thresholdT,
        marginM: config.marginM,
        mode: config.mode,
        simulateApiOutage: config.simulateApiOutage,
        simulateSearchFailure: Boolean(config.simulateSearchFailure),
        simulateTicketError: config.simulateTicketError,
        simulateOffline: config.simulateOffline,
      },
    });
  } catch (err) {
    next(err);
  }
});

// --- Two-Role Login Selection (Campus Users vs Help Desk Staff) ---
apiV1Router.post('/me/role', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    if (auth.isDemo) {
      res.json({ user: auth.user });
      return;
    }

    const selected = typeof req.body?.role === 'string' ? req.body.role.trim() : '';

    let nextRoles: { staff: boolean; faq_admin: boolean };
    if (selected === 'user') {
      nextRoles = { staff: false, faq_admin: false };
    } else if (selected === 'staff') {
      nextRoles = { staff: true, faq_admin: true };
    } else {
      throw new ApiError(
        400,
        'INVALID_ROLE',
        'Please choose either Campus Users or Help Desk Staff.'
      );
    }

    const nowIso = new Date().toISOString();
    const role = computeCanonicalRole(nextRoles);
    const roleLabel = computeRoleLabel(nextRoles);

    const existingUserDoc = await getDocRest<Record<string, unknown>>(
      auth.idToken,
      `users/${auth.uid}`
    );

    const updatePayload: Record<string, unknown> = {
      role,
      roles: nextRoles,
      roleLabel,
      updated_at: nowIso,
    };
    const updateMask = ['role', 'roles', 'roleLabel', 'updated_at'];

    if (!existingUserDoc || typeof existingUserDoc.created_at !== 'string' || !existingUserDoc.created_at) {
      updatePayload.created_at = nowIso;
      updateMask.push('created_at');
    }
    if (!existingUserDoc || typeof existingUserDoc.display_name !== 'string' || !existingUserDoc.display_name.trim()) {
      updatePayload.display_name = (auth.user.display_name || auth.email.split('@')[0] || 'Campus User').slice(0, 120);
      updateMask.push('display_name');
    }

    const updated = await patchDocRest<User>(
      auth.idToken,
      `users/${auth.uid}`,
      updatePayload,
      updateMask,
      true
    );

    await ensureCleanBackendEpoch(
      auth.idToken,
      auth.uid,
      auth.email,
      Boolean(nextRoles.staff || nextRoles.faq_admin)
    );

    res.json({
      user: {
        id: updated.id,
        display_name: updated.display_name,
        email: updated.email,
        role,
        roles: nextRoles,
        roleLabel,
      },
    });
  } catch (err) {
    next(err);
  }
});

// --- Users Directory (Staff / FAQ Manager only for assignee pickers and audit labels) ---
apiV1Router.get(
  '/users',
  requireAuth,
  requireStaffOrFaqAdmin,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const users = await listCollectionRest<User>(auth.idToken, 'users', 100);
      const safeUsers = users.map((u) => {
        const roles = {
          staff: Boolean(u.roles?.staff),
          faq_admin: Boolean(u.roles?.faq_admin),
        };
        return {
          id: u.id,
          display_name: u.display_name,
          email: auth.email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail ? u.email : '',
          role: u.role ?? computeCanonicalRole(roles),
          roles,
          roleLabel: computeRoleLabel(roles),
        };
      });
      res.json({ items: safeUsers });
    } catch (err) {
      next(err);
    }
  }
);

// --- Clean Backend Reset (restores baseline stored FAQs and clears conversations/tickets/tests) ---
apiV1Router.post(
  '/me/seed',
  requireAuth,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      if (auth.isDemo) {
        const existing = await listCollectionRest<FAQ>(auth.idToken, 'faqs', 20);
        res.json({
          ok: true,
          seeded_faqs: existing.length,
          seeded_conversations: 0,
        });
        return;
      }
      let seededFaqs = 0;
      if (
        auth.user.roles.staff ||
        auth.user.roles.faq_admin ||
        auth.email.toLowerCase() === SERVER_CONFIG.bootstrappedAdminEmail
      ) {
        const existing = await listCollectionRest<FAQ>(auth.idToken, 'faqs', 20);
        if (existing.length === 0) {
          seededFaqs = await seedStoredFaqsToDb(auth.idToken, auth.uid);
        }
      }
      res.json({
        ok: true,
        seeded_faqs: seededFaqs,
        seeded_conversations: 0,
      });
    } catch (err) {
      next(err);
    }
  }
);

apiV1Router.post(
  '/me/demo-reset',
  requireAuth,
  requireBootstrappedAdmin,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      if (auth.isDemo) {
        const result = resetDemoStoreToBaseline();
        res.json({ ok: true, ...result });
        return;
      }
      const result = await wipeBackendToCleanState(auth.idToken, auth.uid);
      const seededFaqs = await seedStoredFaqsToDb(auth.idToken, auth.uid);
      res.json({
        ok: true,
        ...result,
        seeded_faqs: seededFaqs,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- FAQs (Public to signed-in users: published==true ALWAYS, no drafts parameter per Section 6) ---
apiV1Router.get('/faqs', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const { page, limit } = parsePagination(req, 50);

    let faqs = await getPublishedFaqsFromDb(auth.idToken, true);

    if (search) {
      faqs = faqs.filter(
        (f) =>
          f.question.toLowerCase().includes(search) ||
          f.answer.toLowerCase().includes(search) ||
          f.id.toLowerCase().includes(search) ||
          f.category.toLowerCase().includes(search)
      );
    }

    faqs.sort((a, b) => a.id.localeCompare(b.id));

    res.json(paginateItems(faqs, page, limit));
  } catch (err) {
    next(err);
  }
});

// --- Manager FAQ Handlers (/manager/faqs + /staff/faqs compatibility aliases) ---
async function handleListManagerFaqs(req: Request, res: Response, next: (e?: unknown) => void) {
  try {
    const auth = req.auth!;
    const publishedParam = req.query.published;
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const { page, limit } = parsePagination(req, 50);

    let faqs: FAQ[];
    if (publishedParam === 'true' || publishedParam === 'false') {
      faqs = await runQueryRest<FAQ>(auth.idToken, {
        from: [{ collectionId: 'faqs' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'published' },
            op: 'EQUAL',
            value: { booleanValue: publishedParam === 'true' },
          },
        },
        limit: 300,
      });
    } else {
      faqs = await listCollectionRest<FAQ>(auth.idToken, 'faqs', 300);
    }

    if (search) {
      faqs = faqs.filter(
        (f) =>
          f.question.toLowerCase().includes(search) ||
          f.answer.toLowerCase().includes(search) ||
          f.id.toLowerCase().includes(search) ||
          f.category.toLowerCase().includes(search)
      );
    }

    faqs.sort((a, b) => a.id.localeCompare(b.id));
    res.json(paginateItems(faqs, page, limit));
  } catch (err) {
    next(err);
  }
}

async function handleCreateManagerFaq(req: Request, res: Response, next: (e?: unknown) => void) {
  try {
    const auth = req.auth!;
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    const answer = typeof req.body?.answer === 'string' ? req.body.answer.trim() : '';
    const rawUrl = typeof req.body?.source_url === 'string' ? req.body.source_url.trim() : '';
    const category =
      typeof req.body?.category === 'string' && req.body.category.trim()
        ? req.body.category.trim().slice(0, 80)
        : 'General & Facilities';
    const wantPublish = req.body?.published === true;

    if (
      question.length < SERVER_CONFIG.minFaqQuestionLength ||
      question.length > SERVER_CONFIG.maxFaqQuestionLength
    ) {
      throw new ApiError(
        400,
        'INVALID_FAQ_QUESTION',
        `Question must be between ${SERVER_CONFIG.minFaqQuestionLength} and ${SERVER_CONFIG.maxFaqQuestionLength} characters.`
      );
    }
    if (answer.length < 1 || answer.length > SERVER_CONFIG.maxFaqAnswerLength) {
      throw new ApiError(
        400,
        'INVALID_FAQ_ANSWER',
        `Answer must be between 1 and ${SERVER_CONFIG.maxFaqAnswerLength} characters.`
      );
    }
    if (rawUrl && !isValidHttpUrl(rawUrl)) {
      throw new ApiError(
        400,
        'INVALID_SOURCE_URL',
        'Source URL must start with http:// or https:// and be 2048 characters or fewer.'
      );
    }
    if (wantPublish && (!rawUrl || !isValidHttpUrl(rawUrl))) {
      throw new ApiError(
        400,
        'SOURCE_URL_REQUIRED',
        'A valid http:// or https:// source URL is required to publish an FAQ.'
      );
    }

    const nowIso = new Date().toISOString();
    const faqId = `FAQ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const createdFaq: FAQ = {
      id: faqId,
      question,
      answer,
      source_url: rawUrl || null,
      published: wantPublish,
      created_at: nowIso,
      created_by: auth.uid,
      updated_at: nowIso,
      updated_by: auth.uid,
      published_at: wantPublish ? nowIso : null,
      published_by: wantPublish ? auth.uid : null,
      last_reviewed_at: nowIso,
      category,
    };

    const saved = await createDocRest<FAQ>(
      auth.idToken,
      'faqs',
      faqId,
      createdFaq as unknown as Record<string, unknown>
    );

    res.status(201).json({ faq: saved });
  } catch (err) {
    next(err);
  }
}

async function handleBulkUploadFaqs(req: Request, res: Response, next: (e?: unknown) => void) {
  try {
    const auth = req.auth!;
    const rawItems = req.body?.items;
    const defaultPublish = req.body?.publish === true;

    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new ApiError(
        400,
        'INVALID_BULK_PAYLOAD',
        'Please provide at least one FAQ item to upload.'
      );
    }
    if (rawItems.length > 100) {
      throw new ApiError(
        400,
        'BULK_LIMIT_EXCEEDED',
        'You can upload at most 100 FAQs per batch.'
      );
    }

    const nowIso = new Date().toISOString();
    const prepared: FAQ[] = [];

    for (let i = 0; i < rawItems.length; i++) {
      const row = rawItems[i] as Record<string, unknown>;
      const rowLabel = `Row ${i + 1}`;
      const question = typeof row?.question === 'string' ? row.question.trim() : '';
      const answer = typeof row?.answer === 'string' ? row.answer.trim() : '';
      const rawUrl = typeof row?.source_url === 'string' ? row.source_url.trim() : '';
      const category =
        typeof row?.category === 'string' && row.category.trim()
          ? row.category.trim().slice(0, 80)
          : 'General & Facilities';
      const wantPublish =
        typeof row?.published === 'boolean' ? row.published : defaultPublish;

      if (
        question.length < SERVER_CONFIG.minFaqQuestionLength ||
        question.length > SERVER_CONFIG.maxFaqQuestionLength
      ) {
        throw new ApiError(
          400,
          'INVALID_FAQ_QUESTION',
          `${rowLabel}: Question must be between ${SERVER_CONFIG.minFaqQuestionLength} and ${SERVER_CONFIG.maxFaqQuestionLength} characters.`
        );
      }
      if (answer.length < 1 || answer.length > SERVER_CONFIG.maxFaqAnswerLength) {
        throw new ApiError(
          400,
          'INVALID_FAQ_ANSWER',
          `${rowLabel}: Answer must be between 1 and ${SERVER_CONFIG.maxFaqAnswerLength} characters.`
        );
      }
      if (rawUrl && !isValidHttpUrl(rawUrl)) {
        throw new ApiError(
          400,
          'INVALID_SOURCE_URL',
          `${rowLabel}: Source URL must start with http:// or https://.`
        );
      }
      if (wantPublish && (!rawUrl || !isValidHttpUrl(rawUrl))) {
        throw new ApiError(
          400,
          'SOURCE_URL_REQUIRED',
          `${rowLabel}: Publishing requires a valid http:// or https:// source URL.`
        );
      }

      const faqId = `FAQ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      prepared.push({
        id: faqId,
        question,
        answer,
        source_url: rawUrl || null,
        published: wantPublish,
        created_at: nowIso,
        created_by: auth.uid,
        updated_at: nowIso,
        updated_by: auth.uid,
        published_at: wantPublish ? nowIso : null,
        published_by: wantPublish ? auth.uid : null,
        last_reviewed_at: nowIso,
        category,
      });
    }

    const writes: FirestoreBatchWrite[] = prepared.map((faq) => ({
      update: {
        name: fullDocResourceName(`faqs/${faq.id}`),
        fields: toFirestoreFields(faq as unknown as Record<string, unknown>),
      },
      currentDocument: { exists: false },
    }));

    await commitInChunks(auth.idToken, writes);

    res.status(201).json({
      items: prepared,
      count: prepared.length,
    });
  } catch (err) {
    next(err);
  }
}

async function handlePatchManagerFaq(req: Request, res: Response, next: (e?: unknown) => void) {
  try {
    const auth = req.auth!;
    const faqId = paramStr(req, 'id');
    if (!isValidId(faqId)) {
      throw new ApiError(400, 'INVALID_ID', 'Invalid FAQ ID.');
    }

    const existing = await getDocRest<FAQ>(auth.idToken, `faqs/${faqId}`);
    if (!existing) {
      throw new ApiError(404, 'NOT_FOUND', 'FAQ record not found.');
    }

    const nowIso = new Date().toISOString();
    const question =
      typeof req.body?.question === 'string' ? req.body.question.trim() : existing.question;
    const answer =
      typeof req.body?.answer === 'string' ? req.body.answer.trim() : existing.answer;
    const rawUrl =
      req.body?.source_url === null
        ? ''
        : typeof req.body?.source_url === 'string'
        ? req.body.source_url.trim()
        : existing.source_url ?? '';
    const category =
      typeof req.body?.category === 'string' && req.body.category.trim()
        ? req.body.category.trim().slice(0, 80)
        : existing.category;
    const nextPublished =
      typeof req.body?.published === 'boolean' ? req.body.published : existing.published;

    if (
      question.length < SERVER_CONFIG.minFaqQuestionLength ||
      question.length > SERVER_CONFIG.maxFaqQuestionLength
    ) {
      throw new ApiError(
        400,
        'INVALID_FAQ_QUESTION',
        `Question must be between ${SERVER_CONFIG.minFaqQuestionLength} and ${SERVER_CONFIG.maxFaqQuestionLength} characters.`
      );
    }
    if (answer.length < 1 || answer.length > SERVER_CONFIG.maxFaqAnswerLength) {
      throw new ApiError(
        400,
        'INVALID_FAQ_ANSWER',
        `Answer must be between 1 and ${SERVER_CONFIG.maxFaqAnswerLength} characters.`
      );
    }
    if (rawUrl && !isValidHttpUrl(rawUrl)) {
      throw new ApiError(
        400,
        'INVALID_SOURCE_URL',
        'Source URL must start with http:// or https:// and be 2048 characters or fewer.'
      );
    }

    // DB-2 / BE-10: Publishing requires non-blank answer AND valid http(s) source_url (400 otherwise)
    if (nextPublished && (!rawUrl || !isValidHttpUrl(rawUrl))) {
      throw new ApiError(
        400,
        'SOURCE_URL_REQUIRED',
        'A valid http:// or https:// source URL is required before publishing an FAQ.'
      );
    }

    const updated = await patchDocRest<FAQ>(
      auth.idToken,
      `faqs/${faqId}`,
      {
        question,
        answer,
        source_url: rawUrl || null,
        category,
        published: nextPublished,
        published_at:
          nextPublished && !existing.published
            ? nowIso
            : nextPublished
            ? existing.published_at ?? nowIso
            : existing.published_at,
        published_by:
          nextPublished && !existing.published
            ? auth.uid
            : nextPublished
            ? existing.published_by ?? auth.uid
            : existing.published_by,
        updated_at: nowIso,
        updated_by: auth.uid,
        last_reviewed_at: nowIso,
      },
      [
        'question',
        'answer',
        'source_url',
        'category',
        'published',
        'published_at',
        'published_by',
        'updated_at',
        'updated_by',
        'last_reviewed_at',
      ],
      true
    );

    res.json({ faq: updated });
  } catch (err) {
    next(err);
  }
}

async function handleDeleteManagerFaq(req: Request, res: Response, next: (e?: unknown) => void) {
  try {
    const auth = req.auth!;
    const faqId = paramStr(req, 'id');
    if (!isValidId(faqId)) {
      throw new ApiError(400, 'INVALID_ID', 'Invalid FAQ ID.');
    }

    const existing = await getDocRest<FAQ>(auth.idToken, `faqs/${faqId}`);
    if (!existing) {
      throw new ApiError(404, 'NOT_FOUND', 'FAQ record not found.');
    }

    if (existing.published || existing.published_at !== null) {
      throw new ApiError(
        409,
        'FAQ_REFERENCED_OR_PUBLISHED',
        'FAQs that are published or were previously published cannot be hard-deleted. Unpublish it instead.'
      );
    }

    await deleteDocRest(auth.idToken, `faqs/${faqId}`);
    res.json({ ok: true, deleted_id: faqId });
  } catch (err) {
    next(err);
  }
}

apiV1Router.get('/manager/faqs', requireAuth, requireFaqAdmin, handleListManagerFaqs);
apiV1Router.post('/manager/faqs', requireAuth, requireFaqAdmin, handleCreateManagerFaq);
apiV1Router.post('/manager/faqs/bulk', requireAuth, requireFaqAdmin, handleBulkUploadFaqs);
apiV1Router.patch('/manager/faqs/:id', requireAuth, requireFaqAdmin, handlePatchManagerFaq);
apiV1Router.delete('/manager/faqs/:id', requireAuth, requireFaqAdmin, handleDeleteManagerFaq);

// Legacy aliases forwarding to canonical handlers
apiV1Router.get('/staff/faqs', requireAuth, requireFaqAdmin, handleListManagerFaqs);
apiV1Router.post('/staff/faqs', requireAuth, requireFaqAdmin, handleCreateManagerFaq);
apiV1Router.post('/staff/faqs/bulk', requireAuth, requireFaqAdmin, handleBulkUploadFaqs);
apiV1Router.patch('/staff/faqs/:id', requireAuth, requireFaqAdmin, handlePatchManagerFaq);
apiV1Router.delete('/staff/faqs/:id', requireAuth, requireFaqAdmin, handleDeleteManagerFaq);

// --- Conversations & Chat ---
apiV1Router.get('/conversations', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const { page, limit } = parsePagination(req, 50);

    // AUTH-03: Ownership filter in database query itself
    const convs = await runQueryRest<Conversation>(auth.idToken, {
      from: [{ collectionId: 'conversations' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'user_id' },
          op: 'EQUAL',
          value: { stringValue: auth.uid },
        },
      },
      limit: 100,
    });

    convs.sort((a, b) => {
      const tDiff = new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
      return tDiff !== 0 ? tDiff : b.id.localeCompare(a.id);
    });

    res.json(paginateItems(convs, page, limit));
  } catch (err) {
    next(err);
  }
});

apiV1Router.post('/conversations', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = rawTitle ? truncateText(rawTitle, 120) : 'New conversation';
    const nowIso = new Date().toISOString();
    const convId = `conv_${crypto.randomUUID().slice(0, 12)}`;

    const conv: Conversation = {
      id: convId,
      user_id: auth.uid, // DB-3: Derived strictly from verified token, never request body
      title,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const created = await createDocRest<Conversation>(
      auth.idToken,
      'conversations',
      convId,
      conv as unknown as Record<string, unknown>
    );
    res.status(201).json({ conversation: created });
  } catch (err) {
    next(err);
  }
});

apiV1Router.get('/conversations/:id', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const convId = paramStr(req, 'id');
    if (!isValidId(convId)) {
      throw new ApiError(400, 'INVALID_ID', 'Invalid conversation ID.');
    }

    const conv = await getDocRest<Conversation>(auth.idToken, `conversations/${convId}`);
    // BE-5 / BE-6: Strictly owner-only; staff must access conversations ONLY via GET /staff/tickets/:id
    if (!conv || conv.user_id !== auth.uid) {
      throw new ApiError(404, 'NOT_FOUND', 'Conversation not found.');
    }

    const [messages, activeLock, ticketLink] = await Promise.all([
      listCollectionRest<Message>(auth.idToken, `conversations/${convId}/messages`, 200),
      getDocRest<{ ticket_id: string }>(auth.idToken, `conversation_active_tickets/${convId}`),
      getDocRest<{ ticket_id: string }>(auth.idToken, `conversation_tickets/${convId}`),
    ]);

    const normalizedMessages = messages
      .map(normalizeMessageForApi)
      .sort((a, b) => {
        const tDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return tDiff !== 0 ? tDiff : a.id.localeCompare(b.id);
      });

    const existingTicketId = activeLock?.ticket_id ?? ticketLink?.ticket_id ?? null;

    res.json({
      conversation: conv,
      messages: normalizedMessages,
      existing_ticket_id: existingTicketId,
    });
  } catch (err) {
    next(err);
  }
});

apiV1Router.post(
  '/conversations/:id/messages',
  requireAuth,
  enforceUserRateLimit,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const convId = paramStr(req, 'id');
      if (!isValidId(convId)) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid conversation ID.');
      }

      const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const requestId =
        typeof req.body?.request_id === 'string' && req.body.request_id.trim()
          ? req.body.request_id.trim().slice(0, 128)
          : null;

      if (!rawMessage) {
        throw new ApiError(400, 'EMPTY_MESSAGE', 'Please type a question (up to 500 characters).');
      }
      if (rawMessage.length > SERVER_CONFIG.maxMessageLength) {
        throw new ApiError(
          400,
          'MESSAGE_TOO_LONG',
          `Questions must be ${SERVER_CONFIG.maxMessageLength} characters or fewer.`
        );
      }

      const conv = await getDocRest<Conversation>(auth.idToken, `conversations/${convId}`);
      if (!conv || conv.user_id !== auth.uid) {
        throw new ApiError(404, 'NOT_FOUND', 'Conversation not found.');
      }

      const existingLock = await getDocRest<{ ticket_id: string }>(
        auth.idToken,
        `conversation_active_tickets/${convId}`
      );
      const existingTicketId = existingLock?.ticket_id ?? null;

      const userMsgId = requestId
        ? `msg_u_${safeShortHash(requestId)}`
        : `msg_${crypto.randomUUID().slice(0, 12)}`;
      const botMsgId = requestId
        ? `msg_b_${safeShortHash(requestId)}`
        : `msg_${crypto.randomUUID().slice(0, 12)}`;

      // Safe idempotent retry if same request_id already processed
      if (requestId) {
        const [existingUserMsg, existingBotMsg] = await Promise.all([
          getDocRest<Message>(auth.idToken, `conversations/${convId}/messages/${userMsgId}`),
          getDocRest<Message>(auth.idToken, `conversations/${convId}/messages/${botMsgId}`),
        ]);
        if (existingUserMsg && existingBotMsg) {
          const normBot = normalizeMessageForApi(existingBotMsg);
          const isAnswered = normBot.answer_status === 'answered' && Boolean(normBot.faq_id);
          res.json({
            answer_status: isAnswered ? 'answered' : 'unresolved',
            user_message: normalizeMessageForApi(existingUserMsg),
            message: normBot,
            sources:
              isAnswered && normBot.faq_id
                ? [
                    {
                      faq_id: normBot.faq_id,
                      question: normBot.faq_question_snapshot ?? '',
                      source_url: normBot.faq_source_url_snapshot ?? null,
                    },
                  ]
                : [],
            ticket_offer: !isAnswered,
            existing_ticket_id: existingTicketId,
            assistive_mode: normBot.mode ?? 'mock',
            model_called: false,
          });
          return;
        }
      }

      const appConfig = await getAppConfig(auth.idToken);
      const userTime = new Date().toISOString();

      // BE-3: Save user message BEFORE retrieval/answering
      const userMessage: Message = {
        id: userMsgId,
        conversation_id: convId,
        role: 'user',
        body: rawMessage,
        created_at: userTime,
        faq_id: null,
        answer_status: null,
        faq_updated_at: null,
        kind: 'text',
        match_score: null,
        mode: appConfig.mode,
        ...(requestId ? { request_id: requestId } : {}),
      };

      const savedUserMessage = await createDocRest<Message>(
        auth.idToken,
        `conversations/${convId}/messages`,
        userMsgId,
        userMessage as unknown as Record<string, unknown>
      );

      const nextTitle =
        conv.title === 'New conversation' ? truncateText(rawMessage, 48) : conv.title;

      // BE-1 / BE-9 / X2: Query published == true FAQs directly from Firestore (or trigger search failure hook)
      let publishedFaqs: FAQ[];
      try {
        if (appConfig.simulateSearchFailure) {
          throw new Error('SIMULATED_SEARCH_FAILURE');
        }
        publishedFaqs = await getPublishedFaqsFromDb(auth.idToken);
      } catch {
        // Section 7 & BE-9: On retrieval error, save unresolved assistant message with exact wording & ticket offer
        const errTime = new Date(Date.now() + 5).toISOString();
        const retrievalErrMsg: Message = {
          id: botMsgId,
          conversation_id: convId,
          role: 'assistant',
          body: RETRIEVAL_ERROR_REPLY_BODY,
          created_at: errTime,
          faq_id: null,
          answer_status: 'unresolved',
          faq_updated_at: null,
          kind: 'fallback',
          match_score: 0,
          mode: appConfig.mode,
        };
        const savedBot = await createDocRest<Message>(
          auth.idToken,
          `conversations/${convId}/messages`,
          botMsgId,
          retrievalErrMsg as unknown as Record<string, unknown>
        );
        const updatedConv = await patchDocRest<Conversation>(
          auth.idToken,
          `conversations/${convId}`,
          { title: nextTitle, updated_at: errTime },
          ['title', 'updated_at'],
          true
        );
        res.json({
          answer_status: 'unresolved',
          conversation: updatedConv,
          user_message: savedUserMessage,
          message: savedBot,
          sources: [],
          ticket_offer: true,
          existing_ticket_id: existingTicketId,
          assistive_mode: appConfig.mode,
          model_called: false,
        });
        return;
      }

      // Step 3: Deterministic relevance gate (threshold T & confidence gap G)
      const gate = evaluateRetrievalGate(rawMessage, publishedFaqs, {
        thresholdT: appConfig.thresholdT,
        marginM: appConfig.marginM,
      });

      const botTime = new Date(Date.now() + 10).toISOString();
      let botMessage: Message;
      let modelCalled = false;

      if (gate.kind === 'answer' && gate.selectedFaq) {
        const composed = await composeGroundedAnswer(rawMessage, gate.selectedFaq, {
          mode: appConfig.mode,
          simulateApiOutage: appConfig.simulateApiOutage,
        });
        modelCalled = composed.modelCalled;

        if (composed.citedFaqId !== gate.selectedFaq.id) {
          botMessage = {
            id: botMsgId,
            conversation_id: convId,
            role: 'assistant',
            body: FALLBACK_REPLY_BODY,
            created_at: botTime,
            faq_id: null,
            answer_status: 'unresolved',
            faq_updated_at: null,
            kind: 'fallback',
            match_score: gate.bestScore,
            mode: appConfig.mode,
          };
        } else {
          botMessage = {
            id: botMsgId,
            conversation_id: convId,
            role: 'assistant',
            body: composed.body,
            created_at: botTime,
            faq_id: gate.selectedFaq.id,
            answer_status: 'answered',
            faq_question_snapshot: gate.selectedFaq.question,
            faq_source_url_snapshot: gate.selectedFaq.source_url,
            faq_updated_at: gate.selectedFaq.updated_at,
            kind: 'answer',
            match_score: gate.bestScore,
            mode: appConfig.mode,
            phrasing_fallback_notice: composed.phrasingFallbackNotice,
          };
        }
      } else {
        // Below T or gap < G or prompt injection: always unresolved, zero model calls
        botMessage = {
          id: botMsgId,
          conversation_id: convId,
          role: 'assistant',
          body: FALLBACK_REPLY_BODY,
          created_at: botTime,
          faq_id: null,
          answer_status: 'unresolved',
          faq_updated_at: null,
          kind: 'fallback',
          match_score: gate.bestScore,
          mode: appConfig.mode,
        };
      }

      const savedBotMessage = await createDocRest<Message>(
        auth.idToken,
        `conversations/${convId}/messages`,
        botMsgId,
        botMessage as unknown as Record<string, unknown>
      );

      const updatedConv = await patchDocRest<Conversation>(
        auth.idToken,
        `conversations/${convId}`,
        { title: nextTitle, updated_at: botTime },
        ['title', 'updated_at'],
        true
      );

      const isAnswered =
        savedBotMessage.answer_status === 'answered' && Boolean(savedBotMessage.faq_id);

      if (isAnswered && savedBotMessage.faq_id) {
        res.json({
          answer_status: 'answered',
          conversation: updatedConv,
          user_message: savedUserMessage,
          message: savedBotMessage,
          sources: [
            {
              faq_id: savedBotMessage.faq_id,
              question: savedBotMessage.faq_question_snapshot ?? '',
              source_url: savedBotMessage.faq_source_url_snapshot ?? null,
            },
          ],
          assistive_mode: appConfig.mode,
          phrasing_fallback_notice: Boolean(savedBotMessage.phrasing_fallback_notice),
          model_called: modelCalled,
        });
      } else {
        res.json({
          answer_status: 'unresolved',
          conversation: updatedConv,
          user_message: savedUserMessage,
          message: savedBotMessage,
          sources: [],
          ticket_offer: true,
          existing_ticket_id: existingTicketId,
          assistive_mode: appConfig.mode,
          model_called: modelCalled,
        });
      }
    } catch (err) {
      next(err);
    }
  }
);

// --- Idempotent Atomic Ticket Creation (BE-4, DB-4, T4, X1: UNIQUE(conversation_id)) ---
apiV1Router.post(
  '/conversations/:id/tickets',
  requireAuth,
  enforceUserRateLimit,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const convId = paramStr(req, 'id');
      if (!isValidId(convId)) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid conversation ID.');
      }

      const requestedTriggerId =
        typeof req.body?.trigger_message_id === 'string'
          ? req.body.trigger_message_id.trim()
          : '';
      const rawNote =
        typeof req.body?.note === 'string'
          ? req.body.note.trim()
          : typeof req.body?.user_note === 'string'
          ? req.body.user_note.trim()
          : '';

      if (requestedTriggerId && !isValidId(requestedTriggerId)) {
        throw new ApiError(400, 'INVALID_TRIGGER_MESSAGE', 'Invalid trigger message ID.');
      }
      if (rawNote.length > SERVER_CONFIG.maxNoteLength) {
        throw new ApiError(
          400,
          'NOTE_TOO_LONG',
          `Optional note must be ${SERVER_CONFIG.maxNoteLength} characters or fewer.`
        );
      }

      const conv = await getDocRest<Conversation>(auth.idToken, `conversations/${convId}`);
      if (!conv || conv.user_id !== auth.uid) {
        throw new ApiError(404, 'NOT_FOUND', 'Conversation not found.');
      }

      const appConfig = await getAppConfig(auth.idToken);
      if (appConfig.simulateTicketError) {
        throw new ApiError(
          500,
          'SIMULATED_TICKET_ERROR',
          'Something went wrong on our side. Your message is saved. Please try again.'
        );
      }

      // Check existing ticket for this conversation (UNIQUE(conversation_id) -> 200 on repeat)
      const existingLock =
        (await getDocRest<{ ticket_id: string }>(
          auth.idToken,
          `conversation_active_tickets/${convId}`
        )) ??
        (await getDocRest<{ ticket_id: string }>(
          auth.idToken,
          `conversation_tickets/${convId}`
        ));

      if (existingLock?.ticket_id) {
        const existingTicket = await getDocRest<Ticket>(
          auth.idToken,
          `tickets/${existingLock.ticket_id}`
        );
        if (existingTicket) {
          res.status(200).json({ ticket: existingTicket, already_existed: true });
          return;
        }
      }

      // Determine optional trigger_message_id cleanly if omitted (so curl POST with empty body works!)
      let resolvedTriggerId: string | null = null;
      if (requestedTriggerId) {
        const triggerMsg = await getDocRest<Message>(
          auth.idToken,
          `conversations/${convId}/messages/${requestedTriggerId}`
        );
        if (!triggerMsg) {
          throw new ApiError(
            400,
            'INVALID_TRIGGER_MESSAGE',
            'Trigger message not found in conversation.'
          );
        }
        resolvedTriggerId = triggerMsg.id;
      } else {
        const convMsgs = await listCollectionRest<Message>(
          auth.idToken,
          `conversations/${convId}/messages`,
          200
        );
        convMsgs.sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        const lastUnresolved = convMsgs.find(
          (m) =>
            (m.role === 'assistant' || m.role === 'bot') &&
            (m.answer_status === 'unresolved' || m.kind === 'fallback')
        );
        resolvedTriggerId = lastUnresolved?.id ?? convMsgs[0]?.id ?? null;
      }

      const nowIso = new Date().toISOString();
      const suffix = crypto.randomInt(1000, 9999);
      const ticketId = `tkt_${crypto.randomUUID().slice(0, 12)}`;
      const eventId = `evt_${crypto.randomUUID().slice(0, 12)}`;

      const newTicket: Ticket = {
        id: ticketId,
        reference: `TKT-${suffix}`,
        conversation_id: convId,
        status: 'open',
        assigned_to: null,
        created_by: auth.uid,
        trigger_message_id: resolvedTriggerId,
        user_note: rawNote || null,
        resolution_note: null,
        created_at: nowIso,
        updated_at: nowIso,
        resolved_at: null,
        version: 1,
      };

      const createdEvent: TicketEvent = {
        id: eventId,
        ticket_id: ticketId,
        created_at: nowIso,
        actor_id: auth.uid,
        event_type: 'created',
        old_status: null,
        new_status: 'open',
        note: rawNote || null,
        from_value: null,
        to_value: 'open',
      };

      const linkDoc = {
        conversation_id: convId,
        ticket_id: ticketId,
        created_by: auth.uid,
        created_at: nowIso,
      };

      const writes: FirestoreBatchWrite[] = [
        {
          update: {
            name: fullDocResourceName(`conversation_active_tickets/${convId}`),
            fields: toFirestoreFields(linkDoc),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: fullDocResourceName(`conversation_tickets/${convId}`),
            fields: toFirestoreFields(linkDoc),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: fullDocResourceName(`tickets/${ticketId}`),
            fields: toFirestoreFields(newTicket as unknown as Record<string, unknown>),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: fullDocResourceName(`tickets/${ticketId}/events/${eventId}`),
            fields: toFirestoreFields(createdEvent as unknown as Record<string, unknown>),
          },
          currentDocument: { exists: false },
        },
      ];

      try {
        await commitWritesRest(auth.idToken, writes);
      } catch (err) {
        // Concurrent double-click race protection (X1): return existing ticket with 200
        if (err instanceof ApiError && err.statusCode === 409) {
          const raceLock =
            (await getDocRest<{ ticket_id: string }>(
              auth.idToken,
              `conversation_active_tickets/${convId}`
            )) ??
            (await getDocRest<{ ticket_id: string }>(
              auth.idToken,
              `conversation_tickets/${convId}`
            ));
          if (raceLock?.ticket_id) {
            const raceTicket = await getDocRest<Ticket>(
              auth.idToken,
              `tickets/${raceLock.ticket_id}`
            );
            if (raceTicket) {
              res.status(200).json({ ticket: raceTicket, already_existed: true });
              return;
            }
          }
        }
        throw err;
      }

      res.status(201).json({
        ticket: newTicket,
        event: createdEvent,
        already_existed: false,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- My Tickets (Caller's Own Tickets Only) ---
apiV1Router.get('/me/tickets', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const { page, limit } = parsePagination(req, 50);

    // Ownership filter enforced inside the DB query
    const tickets = await runQueryRest<Ticket>(auth.idToken, {
      from: [{ collectionId: 'tickets' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'created_by' },
          op: 'EQUAL',
          value: { stringValue: auth.uid },
        },
      },
      limit: 200,
    });

    tickets.sort((a, b) => {
      const tDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      return tDiff !== 0 ? tDiff : b.id.localeCompare(a.id);
    });

    const paged = paginateItems(tickets, page, limit);
    const convIds = Array.from(new Set(paged.items.map((t) => t.conversation_id)));
    const messageArrays = await Promise.all(
      convIds.map((cid) =>
        listCollectionRest<Message>(auth.idToken, `conversations/${cid}/messages`, 200)
      )
    );
    const eventArrays = await Promise.all(
      paged.items.map((t) =>
        listCollectionRest<TicketEvent>(auth.idToken, `tickets/${t.id}/events`, 100)
      )
    );

    res.json({
      ...paged,
      messages: messageArrays.flat().map(normalizeMessageForApi),
      events: eventArrays.flat(),
    });
  } catch (err) {
    next(err);
  }
});

apiV1Router.get('/me/tickets/:id', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const auth = req.auth!;
    const ticketId = paramStr(req, 'id');
    if (!isValidId(ticketId)) {
      throw new ApiError(400, 'INVALID_ID', 'Invalid ticket ID.');
    }

    const ticket = await getDocRest<Ticket>(auth.idToken, `tickets/${ticketId}`);
    if (!ticket || ticket.created_by !== auth.uid) {
      // T5 / BE-5: Return 404 with zero data leaked
      throw new ApiError(404, 'NOT_FOUND', 'Ticket not found.');
    }

    const [conversation, messages, events] = await Promise.all([
      getDocRest<Conversation>(auth.idToken, `conversations/${ticket.conversation_id}`),
      listCollectionRest<Message>(
        auth.idToken,
        `conversations/${ticket.conversation_id}/messages`,
        200
      ),
      listCollectionRest<TicketEvent>(auth.idToken, `tickets/${ticket.id}/events`, 100),
    ]);

    const normalizedMessages = messages
      .map(normalizeMessageForApi)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    events.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    res.json({ ticket, conversation, messages: normalizedMessages, events });
  } catch (err) {
    next(err);
  }
});

// --- Staff Inbox & Ticket Handling (Staff Role Strictly Required) ---
apiV1Router.get(
  '/staff/tickets',
  requireAuth,
  requireStaff,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      // Gap Plan Section 6: Default status is 'open', oldest first
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'open';
      const assignee = typeof req.query.assignee === 'string' ? req.query.assignee.trim() : 'all';
      const { page, limit } = parsePagination(req, 50);

      let tickets: Ticket[];
      if (
        status === 'open' ||
        status === 'assigned' ||
        status === 'resolved' ||
        status === 'in_progress'
      ) {
        tickets = await runQueryRest<Ticket>(auth.idToken, {
          from: [{ collectionId: 'tickets' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: status },
            },
          },
          limit: 200,
        });
      } else if (status === 'all') {
        tickets = await listCollectionRest<Ticket>(auth.idToken, 'tickets', 200);
      } else {
        throw new ApiError(
          400,
          'INVALID_STATUS_FILTER',
          'Status filter must be open, assigned, resolved, or all.'
        );
      }

      if (assignee === 'unassigned') {
        tickets = tickets.filter((t) => t.assigned_to === null);
      } else if (assignee === 'me') {
        tickets = tickets.filter((t) => t.assigned_to === auth.uid);
      } else if (assignee && assignee !== 'all') {
        tickets = tickets.filter((t) => t.assigned_to === assignee);
      }

      // Oldest first (+ ID tiebreaker)
      tickets.sort((a, b) => {
        const tDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return tDiff !== 0 ? tDiff : a.id.localeCompare(b.id);
      });

      const paged = paginateItems(tickets, page, limit);
      const convIds = Array.from(new Set(paged.items.map((t) => t.conversation_id)));
      const messageArrays = await Promise.all(
        convIds.map((cid) =>
          listCollectionRest<Message>(auth.idToken, `conversations/${cid}/messages`, 200)
        )
      );
      const eventArrays = await Promise.all(
        paged.items.map((t) =>
          listCollectionRest<TicketEvent>(auth.idToken, `tickets/${t.id}/events`, 100)
        )
      );

      res.json({
        ...paged,
        messages: messageArrays.flat().map(normalizeMessageForApi),
        events: eventArrays.flat(),
      });
    } catch (err) {
      next(err);
    }
  }
);

apiV1Router.get(
  '/staff/tickets/:id',
  requireAuth,
  requireStaff,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const ticketId = paramStr(req, 'id');
      if (!isValidId(ticketId)) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid ticket ID.');
      }

      const ticket = await getDocRest<Ticket>(auth.idToken, `tickets/${ticketId}`);
      if (!ticket) {
        throw new ApiError(404, 'NOT_FOUND', 'Ticket not found.');
      }

      const [conv, messages, events] = await Promise.all([
        getDocRest<Conversation>(auth.idToken, `conversations/${ticket.conversation_id}`),
        listCollectionRest<Message>(
          auth.idToken,
          `conversations/${ticket.conversation_id}/messages`,
          200
        ),
        listCollectionRest<TicketEvent>(auth.idToken, `tickets/${ticket.id}/events`, 100),
      ]);

      const normalizedMessages = messages
        .map(normalizeMessageForApi)
        .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
      events.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

      res.json({ ticket, conversation: conv, messages: normalizedMessages, events });
    } catch (err) {
      next(err);
    }
  }
);

apiV1Router.patch(
  '/staff/tickets/:id',
  requireAuth,
  requireStaff,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const ticketId = paramStr(req, 'id');
      if (!isValidId(ticketId)) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid ticket ID.');
      }

      const existing = await getDocRest<Ticket>(auth.idToken, `tickets/${ticketId}`);
      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Ticket not found.');
      }

      const expectedVersion = req.body?.expected_version;
      if (typeof expectedVersion === 'number' && existing.version !== expectedVersion) {
        throw new ApiError(
          409,
          'VERSION_CONFLICT',
          `Conflict: ticket version changed on the server (v${existing.version}). Refresh latest state first.`
        );
      }

      const nowIso = new Date().toISOString();
      const rawNote =
        typeof req.body?.note === 'string'
          ? req.body.note.trim()
          : typeof req.body?.resolution_note === 'string'
          ? req.body.resolution_note.trim()
          : '';
      if (rawNote.length > 2000) {
        throw new ApiError(400, 'NOTE_TOO_LONG', 'Note must be 2000 characters or fewer.');
      }

      const requestedAssigneeRaw = req.body?.assigned_to;
      const resolvedAssignee: string | null | undefined =
        requestedAssigneeRaw === undefined
          ? undefined
          : requestedAssigneeRaw === null
          ? null
          : requestedAssigneeRaw === 'me'
          ? auth.uid
          : typeof requestedAssigneeRaw === 'string'
          ? requestedAssigneeRaw.trim()
          : undefined;

      if (resolvedAssignee !== undefined && resolvedAssignee !== null && !isValidId(resolvedAssignee)) {
        throw new ApiError(400, 'INVALID_ASSIGNEE', 'Invalid staff assignee ID.');
      }

      const legacyAction = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
      let targetStatus: TicketStatus;
      if (typeof req.body?.status === 'string') {
        targetStatus = req.body.status.trim() as TicketStatus;
      } else if (legacyAction === 'assign' || resolvedAssignee) {
        targetStatus = existing.status === 'open' ? 'assigned' : existing.status;
      } else {
        throw new ApiError(400, 'INVALID_STATUS', 'Target status or assignee is required.');
      }

      if (!['open', 'assigned', 'resolved'].includes(targetStatus)) {
        throw new ApiError(
          400,
          'INVALID_STATUS',
          'Ticket status must be open, assigned, or resolved.'
        );
      }

      const currentStatusNormalized =
        existing.status === 'in_progress' ? 'assigned' : existing.status;

      // Exact Gap Plan Section 6 Transition Table:
      // open -> assigned (requires non-null assigned_to)
      // assigned -> assigned (reassign to another staff member)
      // assigned -> resolved (sets resolved_at)
      // resolved -> open (reopen; clears assigned_to & resolved_at)
      // Anything else -> 409 conflict
      const isAllowedTransition =
        (currentStatusNormalized === 'open' && targetStatus === 'assigned') ||
        (currentStatusNormalized === 'assigned' && targetStatus === 'assigned') ||
        (currentStatusNormalized === 'assigned' && targetStatus === 'resolved') ||
        (currentStatusNormalized === 'resolved' && targetStatus === 'open');

      if (!isAllowedTransition) {
        throw new ApiError(
          409,
          'INVALID_TRANSITION',
          currentStatusNormalized === 'open' && targetStatus === 'resolved'
            ? 'Invalid transition: assign the ticket before marking it resolved.'
            : `Transition from ${existing.status} to ${targetStatus} is not allowed.`
        );
      }

      let nextAssignee: string | null = existing.assigned_to;
      let nextResolvedAt: string | null = existing.resolved_at;
      let nextResolutionNote: string | null = existing.resolution_note ?? null;
      let updateFields: string[];
      let evtType: TicketEvent['event_type'] = 'status_changed';

      if (targetStatus === 'assigned') {
        nextAssignee = resolvedAssignee !== undefined ? resolvedAssignee : existing.assigned_to;
        if (!nextAssignee) {
          throw new ApiError(
            400,
            'ASSIGNEE_REQUIRED',
            'Assigning a ticket requires a staff assignee (e.g. "me").'
          );
        }
        evtType = currentStatusNormalized === 'open' || nextAssignee !== existing.assigned_to
          ? 'assigned'
          : 'status_changed';
        updateFields = ['status', 'assigned_to', 'updated_at', 'version'];
      } else if (targetStatus === 'resolved') {
        nextResolvedAt = nowIso;
        if (rawNote) {
          nextResolutionNote = rawNote;
        }
        evtType = 'status_changed';
        updateFields = ['status', 'resolution_note', 'resolved_at', 'updated_at', 'version'];
      } else {
        // resolved -> open: clear assigned_to and resolved_at
        nextAssignee = null;
        nextResolvedAt = null;
        evtType = 'status_changed';
        updateFields = ['status', 'assigned_to', 'resolved_at', 'updated_at', 'version'];
      }

      const evtId = `evt_${crypto.randomUUID().slice(0, 12)}`;
      const evt: TicketEvent = {
        id: evtId,
        ticket_id: ticketId,
        created_at: nowIso,
        actor_id: auth.uid,
        event_type: evtType,
        old_status: existing.status,
        new_status: targetStatus,
        note: rawNote || null,
        from_value:
          evtType === 'assigned'
            ? existing.assigned_to ?? 'Unassigned'
            : existing.status,
        to_value:
          evtType === 'assigned'
            ? nextAssignee ?? 'Unassigned'
            : targetStatus,
      };

      const updatedTicket: Ticket = {
        ...existing,
        status: targetStatus,
        assigned_to: nextAssignee,
        resolution_note: nextResolutionNote,
        resolved_at: nextResolvedAt,
        updated_at: nowIso,
        version: existing.version + 1,
      };

      await commitWritesRest(auth.idToken, [
        {
          update: {
            name: fullDocResourceName(`tickets/${ticketId}`),
            fields: toFirestoreFields(updatedTicket as unknown as Record<string, unknown>),
          },
          updateMask: { fieldPaths: updateFields },
          currentDocument: { exists: true },
        },
        {
          update: {
            name: fullDocResourceName(`tickets/${ticketId}/events/${evtId}`),
            fields: toFirestoreFields(evt as unknown as Record<string, unknown>),
          },
          currentDocument: { exists: false },
        },
      ]);

      res.json({ ticket: updatedTicket, events: [evt] });
    } catch (err) {
      next(err);
    }
  }
);

// --- Configuration & Acceptance Test Records ---
apiV1Router.get('/config', requireAuth, async (req: Request, res: Response, next) => {
  try {
    const config = await getAppConfig(req.auth!.idToken);
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

apiV1Router.patch(
  '/config',
  requireAuth,
  requireStaffOrFaqAdmin,
  async (req: Request, res: Response, next) => {
    try {
      const auth = req.auth!;
      const current = await getAppConfig(auth.idToken);
      const nextThreshold =
        typeof req.body?.thresholdT === 'number' ? req.body.thresholdT : current.thresholdT;
      const nextMargin =
        typeof req.body?.marginM === 'number' ? req.body.marginM : current.marginM;
      const nextMode: AssistiveMode =
        req.body?.mode === 'api' || req.body?.mode === 'mock' ? req.body.mode : current.mode;

      if (nextThreshold < 0.1 || nextThreshold > 0.95) {
        throw new ApiError(400, 'INVALID_THRESHOLD', 'Threshold T must be between 0.10 and 0.95.');
      }
      if (nextMargin < 0 || nextMargin > 0.5) {
        throw new ApiError(400, 'INVALID_MARGIN', 'Margin M must be between 0.00 and 0.50.');
      }

      const nowIso = new Date().toISOString();
      const nextConfig = {
        id: 'default',
        thresholdT: nextThreshold,
        marginM: nextMargin,
        mode: nextMode,
        simulateApiOutage:
          typeof req.body?.simulateApiOutage === 'boolean'
            ? req.body.simulateApiOutage
            : current.simulateApiOutage,
        simulateSearchFailure:
          typeof req.body?.simulateSearchFailure === 'boolean'
            ? req.body.simulateSearchFailure
            : Boolean(current.simulateSearchFailure),
        simulateTicketError:
          typeof req.body?.simulateTicketError === 'boolean'
            ? req.body.simulateTicketError
            : current.simulateTicketError,
        simulateOffline:
          typeof req.body?.simulateOffline === 'boolean'
            ? req.body.simulateOffline
            : current.simulateOffline,
        updated_at: nowIso,
        updated_by: auth.uid,
      };

      const saved = await patchDocRest<MatcherConfig>(
        auth.idToken,
        'app_config/default',
        nextConfig,
        [
          'id',
          'thresholdT',
          'marginM',
          'mode',
          'simulateApiOutage',
          'simulateSearchFailure',
          'simulateTicketError',
          'simulateOffline',
          'updated_at',
          'updated_by',
        ]
      );
      res.json({ config: saved });
    } catch (err) {
      next(err);
    }
  }
);
