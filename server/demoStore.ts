import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, FAQ, MatcherConfig, Message, Ticket, TicketEvent } from '../src/types/domain.ts';
import { DEMO_ACCOUNTS } from './demoAuth.ts';
import { ApiError } from './errors.ts';
import { buildSeedFaqs, DEFAULT_APP_CONFIG } from './seedCatalog.ts';

interface DemoDatabaseState {
  users: Record<string, Record<string, unknown>>;
  faqs: Record<string, FAQ>;
  conversations: Record<string, Conversation>;
  conversation_messages: Record<string, Record<string, Message>>;
  tickets: Record<string, Ticket>;
  ticket_events: Record<string, Record<string, TicketEvent>>;
  conversation_active_tickets: Record<string, Record<string, unknown>>;
  conversation_tickets: Record<string, Record<string, unknown>>;
  app_config: Record<string, MatcherConfig & { id: string; updated_at: string; schema_epoch?: string }>;
  acceptance_tests: Record<string, Record<string, unknown>>;
}

const RUNTIME_DIR = path.resolve(process.cwd(), 'server', '.runtime');
const STORE_FILE = path.join(RUNTIME_DIR, 'demo-store.json');
const DEMO_SCHEMA_EPOCH = 'v3_stored_faqs_ready';

function buildInitialDemoStore(): DemoDatabaseState {
  const nowIso = new Date().toISOString();
  const users: Record<string, Record<string, unknown>> = {};
  for (const acc of DEMO_ACCOUNTS) {
    users[acc.uid] = {
      id: acc.uid,
      display_name: acc.display_name,
      email: acc.email,
      role: acc.role,
      roles: acc.roles,
      roleLabel: acc.roleLabel,
      created_at: nowIso,
      updated_at: nowIso,
    };
  }

  const faqs: Record<string, FAQ> = {};
  for (const faq of buildSeedFaqs('demo_helpdesk_staff')) {
    faqs[faq.id] = faq;
  }

  return {
    users,
    faqs,
    conversations: {},
    conversation_messages: {},
    tickets: {},
    ticket_events: {},
    conversation_active_tickets: {},
    conversation_tickets: {},
    app_config: {
      default: {
        ...DEFAULT_APP_CONFIG,
        schema_epoch: DEMO_SCHEMA_EPOCH,
      },
    },
    acceptance_tests: {},
  };
}

let memoryStore: DemoDatabaseState | null = null;

function ensureStoreLoaded(): DemoDatabaseState {
  if (memoryStore) return memoryStore;
  try {
    if (!fs.existsSync(RUNTIME_DIR)) {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    }
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as DemoDatabaseState;
      if (parsed && parsed.app_config?.default?.schema_epoch === DEMO_SCHEMA_EPOCH && parsed.faqs) {
        memoryStore = parsed;
        return memoryStore;
      }
    }
  } catch {
    // Re-initialize clean demo store with stored FAQs below
  }

  memoryStore = buildInitialDemoStore();
  persistStore();
  return memoryStore;
}

function persistStore(): void {
  if (!memoryStore) return;
  try {
    if (!fs.existsSync(RUNTIME_DIR)) {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(memoryStore, null, 2), 'utf8');
  } catch (err) {
    console.warn('[DemoStore] Could not persist store to disk:', err instanceof Error ? err.message : err);
  }
}

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function resolveDocRef(docPath: string): {
  bucket: Record<string, Record<string, unknown>>;
  docId: string;
} | null {
  const store = ensureStoreLoaded();
  const clean = docPath.replace(/^\/+/, '');
  const parts = clean.split('/');

  if (parts.length === 2) {
    const [col, docId] = parts;
    const map = (store as unknown as Record<string, Record<string, Record<string, unknown>>>)[col];
    if (!map) return null;
    return { bucket: map, docId };
  }

  if (parts.length === 4) {
    const [parentCol, parentId, subCol, docId] = parts;
    if (parentCol === 'conversations' && subCol === 'messages') {
      if (!store.conversation_messages[parentId]) {
        store.conversation_messages[parentId] = {};
      }
      return {
        bucket: store.conversation_messages[parentId] as unknown as Record<string, Record<string, unknown>>,
        docId,
      };
    }
    if (parentCol === 'tickets' && subCol === 'events') {
      if (!store.ticket_events[parentId]) {
        store.ticket_events[parentId] = {};
      }
      return {
        bucket: store.ticket_events[parentId] as unknown as Record<string, Record<string, unknown>>,
        docId,
      };
    }
  }

  return null;
}

function resolveCollectionBucket(collectionPath: string): Record<string, Record<string, unknown>> | null {
  const store = ensureStoreLoaded();
  const clean = collectionPath.replace(/^\/+/, '');
  const parts = clean.split('/');

  if (parts.length === 1) {
    const [col] = parts;
    return (store as unknown as Record<string, Record<string, Record<string, unknown>>>)[col] ?? null;
  }

  if (parts.length === 3) {
    const [parentCol, parentId, subCol] = parts;
    if (parentCol === 'conversations' && subCol === 'messages') {
      return (store.conversation_messages[parentId] ?? {}) as unknown as Record<
        string,
        Record<string, unknown>
      >;
    }
    if (parentCol === 'tickets' && subCol === 'events') {
      return (store.ticket_events[parentId] ?? {}) as unknown as Record<
        string,
        Record<string, unknown>
      >;
    }
  }

  return null;
}

function unwrapQueryValue(val: Record<string, unknown> | undefined): unknown {
  if (!val) return undefined;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  return undefined;
}

export function demoGetDoc<T>(docPath: string): T | null {
  const ref = resolveDocRef(docPath);
  if (!ref) return null;
  const found = ref.bucket[ref.docId];
  return found ? clone(found as unknown as T) : null;
}

export function demoListCollection<T>(collectionPath: string, pageSize = 200): T[] {
  const bucket = resolveCollectionBucket(collectionPath);
  if (!bucket) return [];
  return Object.values(bucket)
    .slice(0, pageSize)
    .map((item) => clone(item as unknown as T));
}

export function demoRunQuery<T>(
  structuredQuery: Record<string, unknown>,
  parentRelativePath = ''
): T[] {
  const fromArr = structuredQuery.from as Array<{ collectionId?: string }> | undefined;
  const colId = fromArr?.[0]?.collectionId;
  if (!colId) return [];

  const fullColPath = parentRelativePath ? `${parentRelativePath}/${colId}` : colId;
  let items = demoListCollection<Record<string, unknown>>(fullColPath, 500);

  const where = structuredQuery.where as
    | {
        fieldFilter?: {
          field?: { fieldPath?: string };
          op?: string;
          value?: Record<string, unknown>;
        };
      }
    | undefined;

  if (where?.fieldFilter?.field?.fieldPath && where.fieldFilter.op === 'EQUAL') {
    const fieldName = where.fieldFilter.field.fieldPath;
    const targetVal = unwrapQueryValue(where.fieldFilter.value);
    items = items.filter((doc) => doc[fieldName] === targetVal);
  }

  const limit = typeof structuredQuery.limit === 'number' ? structuredQuery.limit : 200;
  return items.slice(0, limit).map((item) => clone(item as unknown as T));
}

export function demoCreateDoc<T>(
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>
): T {
  const ref = resolveDocRef(`${collectionPath.replace(/^\/+/, '')}/${docId}`);
  if (!ref) {
    throw new ApiError(400, 'INVALID_COLLECTION', 'Invalid collection path.');
  }
  if (ref.bucket[ref.docId]) {
    throw new ApiError(409, 'ALREADY_EXISTS', 'This record already exists.');
  }
  ref.bucket[ref.docId] = clone(data);
  persistStore();
  return clone(ref.bucket[ref.docId] as unknown as T);
}

export function demoPatchDoc<T>(
  docPath: string,
  data: Record<string, unknown>,
  updateMaskFields: string[],
  existsPrecondition?: boolean
): T {
  const ref = resolveDocRef(docPath);
  if (!ref) {
    throw new ApiError(400, 'INVALID_PATH', 'Invalid document path.');
  }
  const existing = ref.bucket[ref.docId];
  if (existsPrecondition === true && !existing) {
    throw new ApiError(404, 'NOT_FOUND', 'Requested record was not found.');
  }
  if (existsPrecondition === false && existing) {
    throw new ApiError(409, 'ALREADY_EXISTS', 'This record already exists.');
  }

  const base = existing ? clone(existing) : {};
  if (updateMaskFields.length > 0) {
    for (const key of updateMaskFields) {
      if (key in data) {
        base[key] = clone(data[key]);
      }
    }
  } else {
    Object.assign(base, clone(data));
  }
  ref.bucket[ref.docId] = base;
  persistStore();
  return clone(base as unknown as T);
}

export function demoDeleteDoc(docPath: string): void {
  const ref = resolveDocRef(docPath);
  if (!ref) return;
  if (ref.bucket[ref.docId]) {
    delete ref.bucket[ref.docId];
    persistStore();
  }
}

export function demoCommitWrites(
  writes: Array<{
    docRelativePath: string;
    op: 'update' | 'delete';
    data?: Record<string, unknown>;
    updateMaskFields?: string[];
    existsPrecondition?: boolean;
  }>
): void {
  // Validate preconditions atomically before mutating
  for (const w of writes) {
    const ref = resolveDocRef(w.docRelativePath);
    if (!ref) {
      throw new ApiError(400, 'INVALID_PATH', 'Invalid batch write path.');
    }
    const exists = Boolean(ref.bucket[ref.docId]);
    if (w.existsPrecondition === false && exists) {
      throw new ApiError(409, 'ALREADY_EXISTS', 'This record conflicted with an existing record.');
    }
    if (w.existsPrecondition === true && !exists) {
      throw new ApiError(404, 'NOT_FOUND', 'Requested record was not found.');
    }
  }

  for (const w of writes) {
    if (w.op === 'delete') {
      demoDeleteDoc(w.docRelativePath);
    } else if (w.op === 'update' && w.data) {
      demoPatchDoc(w.docRelativePath, w.data, w.updateMaskFields ?? [], undefined);
    }
  }
}

export function resetDemoStoreToBaseline(): {
  deleted_faqs: number;
  deleted_conversations: number;
  deleted_tickets: number;
  deleted_tests: number;
} {
  const current = ensureStoreLoaded();
  const stats = {
    deleted_faqs: Object.keys(current.faqs).length,
    deleted_conversations: Object.keys(current.conversations).length,
    deleted_tickets: Object.keys(current.tickets).length,
    deleted_tests: Object.keys(current.acceptance_tests).length,
  };
  memoryStore = buildInitialDemoStore();
  persistStore();
  return stats;
}
