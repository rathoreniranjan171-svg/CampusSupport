import { SERVER_CONFIG } from './config.ts';
import { isDemoToken } from './demoAuth.ts';
import {
  demoCommitWrites,
  demoCreateDoc,
  demoDeleteDoc,
  demoGetDoc,
  demoListCollection,
  demoPatchDoc,
  demoRunQuery,
} from './demoStore.ts';
import { ApiError } from './errors.ts';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from './firebaseAdmin.ts';

const DOCS_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
const DOC_RESOURCE_PREFIX = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/`;

export type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

export interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values ?? []).map((item) => fromFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields ?? {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function toFirestoreFields(obj: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

export function fromFirestoreDoc<T>(doc: FirestoreDocument): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) {
    out[k] = fromFirestoreValue(v);
  }
  if (!out.id && doc.name) {
    out.id = doc.name.split('/').pop();
  }
  return out as T;
}

export function fullDocResourceName(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  return `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/${clean}`;
}

async function fetchFirestore(
  url: string,
  idToken: string,
  init: RequestInit = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_CONFIG.dbTimeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ApiError(504, 'DB_TIMEOUT', 'Database request timed out. Please try again.');
    }
    throw new ApiError(502, 'DB_UNAVAILABLE', 'Database temporarily unavailable. Please try again.');
  } finally {
    clearTimeout(timer);
  }
}

async function parseFirestoreError(resp: Response, context = 'firestore'): Promise<never> {
  let code = 'DB_ERROR';
  let status = resp.status >= 400 && resp.status < 600 ? resp.status : 500;
  let fsStatus = '';
  let fsMessage = '';
  try {
    const body = (await resp.json()) as { error?: { status?: string; message?: string } };
    fsStatus = body?.error?.status ?? '';
    fsMessage = body?.error?.message ?? '';
    if (fsStatus === 'PERMISSION_DENIED') {
      status = 403;
      code = 'FORBIDDEN';
    } else if (fsStatus === 'NOT_FOUND') {
      status = 404;
      code = 'NOT_FOUND';
    } else if (fsStatus === 'ALREADY_EXISTS') {
      status = 409;
      code = 'ALREADY_EXISTS';
    } else if (fsStatus === 'FAILED_PRECONDITION' || fsStatus === 'ABORTED') {
      status = 409;
      code = 'CONFLICT';
    } else if (fsStatus === 'RESOURCE_EXHAUSTED') {
      status = 429;
      code = 'QUOTA_EXCEEDED';
    }
  } catch {
    // ignore JSON parse failure
  }
  console.error(`[FirestoreREST] op=${context} http=${resp.status} status=${fsStatus} msg=${fsMessage}`);
  throw new ApiError(
    status,
    code,
    status === 403
      ? 'You do not have permission to perform this action.'
      : status === 404
      ? 'Requested record was not found.'
      : status === 409
      ? 'This record conflicted with a concurrent update.'
      : status === 429
      ? 'Daily database quota exceeded. Please try again later.'
      : 'Database operation failed. Please try again.'
  );
}

export async function getDocRest<T>(idToken: string, docPath: string): Promise<T | null> {
  if (isDemoToken(idToken)) {
    return demoGetDoc<T>(docPath);
  }
  const clean = docPath.replace(/^\/+/, '');
  const resp = await fetchFirestore(`${DOCS_BASE}/${clean}`, idToken, { method: 'GET' });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    await parseFirestoreError(resp, `get:${clean}`);
  }
  const doc = (await resp.json()) as FirestoreDocument;
  return fromFirestoreDoc<T>(doc);
}

export async function listCollectionRest<T>(
  idToken: string,
  collectionPath: string,
  pageSize = 200
): Promise<T[]> {
  if (isDemoToken(idToken)) {
    return demoListCollection<T>(collectionPath, pageSize);
  }
  const clean = collectionPath.replace(/^\/+/, '');
  const resp = await fetchFirestore(`${DOCS_BASE}/${clean}?pageSize=${pageSize}`, idToken, {
    method: 'GET',
  });
  if (resp.status === 404) return [];
  if (!resp.ok) {
    await parseFirestoreError(resp, `list:${clean}`);
  }
  const data = (await resp.json()) as { documents?: FirestoreDocument[] };
  return (data.documents ?? []).map((d) => fromFirestoreDoc<T>(d));
}

export async function runQueryRest<T>(
  idToken: string,
  structuredQuery: Record<string, unknown>,
  parentRelativePath = ''
): Promise<T[]> {
  if (isDemoToken(idToken)) {
    return demoRunQuery<T>(structuredQuery, parentRelativePath);
  }
  const cleanParent = parentRelativePath.replace(/^\/+/, '');
  const url = cleanParent ? `${DOCS_BASE}/${cleanParent}:runQuery` : `${DOCS_BASE}:runQuery`;
  const resp = await fetchFirestore(url, idToken, {
    method: 'POST',
    body: JSON.stringify({ structuredQuery }),
  });
  if (!resp.ok) {
    await parseFirestoreError(resp, `query:${cleanParent || 'root'}`);
  }
  const rows = (await resp.json()) as Array<{ document?: FirestoreDocument }>;
  const results: T[] = [];
  for (const row of rows) {
    if (row.document) {
      results.push(fromFirestoreDoc<T>(row.document));
    }
  }
  return results;
}

export async function createDocRest<T>(
  idToken: string,
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>
): Promise<T> {
  if (isDemoToken(idToken)) {
    return demoCreateDoc<T>(collectionPath, docId, data);
  }
  const clean = collectionPath.replace(/^\/+/, '');
  const resp = await fetchFirestore(
    `${DOCS_BASE}/${clean}?documentId=${encodeURIComponent(docId)}`,
    idToken,
    {
      method: 'POST',
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    }
  );
  if (!resp.ok) {
    await parseFirestoreError(resp, `create:${clean}/${docId}`);
  }
  const doc = (await resp.json()) as FirestoreDocument;
  return fromFirestoreDoc<T>(doc);
}

export async function patchDocRest<T>(
  idToken: string,
  docPath: string,
  data: Record<string, unknown>,
  updateMaskFields: string[],
  existsPrecondition?: boolean
): Promise<T> {
  if (isDemoToken(idToken)) {
    return demoPatchDoc<T>(docPath, data, updateMaskFields, existsPrecondition);
  }
  const clean = docPath.replace(/^\/+/, '');
  const params = new URLSearchParams();
  for (const f of updateMaskFields) {
    params.append('updateMask.fieldPaths', f);
  }
  if (existsPrecondition !== undefined) {
    params.set('currentDocument.exists', String(existsPrecondition));
  }
  const resp = await fetchFirestore(`${DOCS_BASE}/${clean}?${params.toString()}`, idToken, {
    method: 'PATCH',
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
  if (!resp.ok) {
    await parseFirestoreError(resp, `patch:${clean}`);
  }
  const doc = (await resp.json()) as FirestoreDocument;
  return fromFirestoreDoc<T>(doc);
}

export async function deleteDocRest(idToken: string, docPath: string): Promise<void> {
  if (isDemoToken(idToken)) {
    demoDeleteDoc(docPath);
    return;
  }
  const clean = docPath.replace(/^\/+/, '');
  const resp = await fetchFirestore(`${DOCS_BASE}/${clean}`, idToken, {
    method: 'DELETE',
  });
  if (resp.status === 404) return;
  if (!resp.ok) {
    await parseFirestoreError(resp, `delete:${clean}`);
  }
}

export type FirestoreBatchWrite =
  | {
      update: {
        name: string;
        fields: Record<string, FirestoreValue>;
      };
      updateMask?: { fieldPaths: string[] };
      currentDocument?: { exists?: boolean };
    }
  | {
      delete: string;
      currentDocument?: { exists?: boolean };
    };

export async function commitWritesRest(
  idToken: string,
  writes: FirestoreBatchWrite[]
): Promise<void> {
  if (isDemoToken(idToken)) {
    demoCommitWrites(
      writes.map((w) => {
        if ('delete' in w) {
          return {
            docRelativePath: w.delete.startsWith(DOC_RESOURCE_PREFIX)
              ? w.delete.slice(DOC_RESOURCE_PREFIX.length)
              : w.delete,
            op: 'delete',
            existsPrecondition: w.currentDocument?.exists,
          };
        }
        const rawPath = w.update.name.startsWith(DOC_RESOURCE_PREFIX)
          ? w.update.name.slice(DOC_RESOURCE_PREFIX.length)
          : w.update.name;
        const plainObj = fromFirestoreDoc<Record<string, unknown>>({ fields: w.update.fields });
        return {
          docRelativePath: rawPath,
          op: 'update',
          data: plainObj,
          updateMaskFields: w.updateMask?.fieldPaths ?? [],
          existsPrecondition: w.currentDocument?.exists,
        };
      })
    );
    return;
  }
  const resp = await fetchFirestore(`${DOCS_BASE}:commit`, idToken, {
    method: 'POST',
    body: JSON.stringify({ writes }),
  });
  if (!resp.ok) {
    await parseFirestoreError(resp, `commit:${writes.length}`);
  }
}
