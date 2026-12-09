import {
  AssistiveMode,
  Conversation,
  FAQ,
  LoginRole,
  MatcherConfig,
  Message,
  MessageSource,
  Ticket,
  TicketEvent,
  TicketStatus,
  User,
} from '../types/domain';
import { auth } from './firebase';
import { directFirestoreClient } from './directFirestoreClient';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId: string | null;
  public readonly isProxyBlock: boolean;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null = null,
    isProxyBlock = false
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.isProxyBlock = isProxyBlock;
  }
}

export const DEMO_TOKEN_STORAGE_KEY = 'campus_support_demo_token';
export const GOOGLE_SESSION_STORAGE_KEY = 'campus_support_google_session';
export const DIRECT_FIRESTORE_MODE_KEY = 'campus_support_direct_fs_mode';

export function getStoredDemoToken(): string | null {
  if (typeof window === 'undefined') return null;
  const val = localStorage.getItem(DEMO_TOKEN_STORAGE_KEY);
  return val && val.startsWith('demo.') ? val : null;
}

export function setStoredDemoToken(token: string): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(DEMO_TOKEN_STORAGE_KEY, token);
}

export function clearDemoSession(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(DEMO_TOKEN_STORAGE_KEY);
}

export function getStoredGoogleSession(): string | null {
  if (typeof window === 'undefined') return null;
  const val = sessionStorage.getItem(GOOGLE_SESSION_STORAGE_KEY);
  return val && val.startsWith('gsess.') ? val : null;
}

export function setStoredGoogleSession(token: string): void {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem(GOOGLE_SESSION_STORAGE_KEY, token);
}

export function clearGoogleSession(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(GOOGLE_SESSION_STORAGE_KEY);
  sessionStorage.removeItem(DIRECT_FIRESTORE_MODE_KEY);
}

export function isDirectFirestoreMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    sessionStorage.getItem(DIRECT_FIRESTORE_MODE_KEY) === '1' &&
    !getStoredDemoToken() &&
    Boolean(auth.currentUser)
  );
}

function enableDirectFirestoreMode(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem(DIRECT_FIRESTORE_MODE_KEY, '1');
}

function encodeHexPayload(data: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

const REQUEST_TIMEOUT_MS = 15000;

export interface GoogleSessionResponse {
  token: string;
  user: User;
  is_bootstrapped_admin: boolean;
  config: MatcherConfig;
}

let pendingGoogleExchange: Promise<GoogleSessionResponse> | null = null;

async function runDirectFirestore<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiClientError) throw err;
    const rawMsg = err instanceof Error ? err.message : 'Unable to complete request.';
    const lower = rawMsg.toLowerCase();
    const isPerm = lower.includes('permission') || lower.includes('insufficient permissions');
    throw new ApiClientError(
      isPerm ? 403 : 400,
      isPerm ? 'FORBIDDEN' : 'REQUEST_FAILED',
      isPerm ? 'You do not have permission to perform this action.' : rawMsg
    );
  }
}

async function withDirectFallback<T>(
  expressCall: () => Promise<T>,
  directCall: () => Promise<T>
): Promise<T> {
  if (isDirectFirestoreMode()) {
    return runDirectFirestore(directCall);
  }
  try {
    return await expressCall();
  } catch (err) {
    if (
      err instanceof ApiClientError &&
      err.isProxyBlock &&
      !getStoredDemoToken() &&
      auth.currentUser
    ) {
      enableDirectFirestoreMode();
      return runDirectFirestore(directCall);
    }
    throw err;
  }
}

async function performGoogleExchange(
  role?: LoginRole | null,
  forceRefresh = false
): Promise<GoogleSessionResponse> {
  if (pendingGoogleExchange && !role && !forceRefresh) {
    return pendingGoogleExchange;
  }

  const task = (async () => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new ApiClientError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
    }

    if (isDirectFirestoreMode()) {
      const direct = await runDirectFirestore(() => directFirestoreClient.initGoogleSession(role));
      return {
        token: 'direct_firestore',
        ...direct,
      };
    }

    const idToken = await currentUser.getIdToken(forceRefresh);
    try {
      const encoded = encodeHexPayload({
        t: idToken,
        ...(role ? { r: role } : {}),
      });
      const res = await requestJson<GoogleSessionResponse>('/auth/session-exchange', {
        method: 'POST',
        body: { p: encoded },
        requireAuth: false,
      });
      setStoredGoogleSession(res.token);
      return res;
    } catch (err) {
      if (err instanceof ApiClientError && err.isProxyBlock) {
        enableDirectFirestoreMode();
        const direct = await runDirectFirestore(() => directFirestoreClient.initGoogleSession(role));
        return {
          token: 'direct_firestore',
          ...direct,
        };
      }
      throw err;
    }
  })().finally(() => {
    if (pendingGoogleExchange === task) {
      pendingGoogleExchange = null;
    }
  });

  if (!role && !forceRefresh) {
    pendingGoogleExchange = task;
  }
  return task;
}

async function getAuthHeader(): Promise<Record<string, string>> {
  const demoToken = getStoredDemoToken();
  if (demoToken) {
    return {
      'X-Campus-Token': demoToken,
    };
  }
  const gSession = getStoredGoogleSession();
  if (gSession) {
    return {
      'X-Campus-Token': gSession,
    };
  }
  if (auth.currentUser) {
    const exchanged = await performGoogleExchange(null, false);
    return {
      'X-Campus-Token': exchanged.token,
    };
  }
  throw new ApiClientError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
}

async function requestJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    requireAuth?: boolean;
    retriedAuth?: boolean;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const needAuth = options.requireAuth ?? true;
  const authHeaders = needAuth ? await getAuthHeader() : {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let resp: Response;
  try {
    resp = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ApiClientError(
        504,
        'REQUEST_TIMEOUT',
        'The request timed out. Please try again.',
        null,
        true
      );
    }
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the server. Check your connection.',
      null,
      true
    );
  }

  clearTimeout(timer);

  if (
    resp.status === 401 &&
    needAuth &&
    !options.retriedAuth &&
    !getStoredDemoToken() &&
    auth.currentUser
  ) {
    clearGoogleSession();
    await performGoogleExchange(null, true);
    return requestJson<T>(path, { ...options, retriedAuth: true });
  }

  let rawText = '';
  let payload: unknown = null;
  try {
    rawText = await resp.text();
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    payload = null;
  }

  if (!resp.ok) {
    const errObj =
      payload && typeof payload === 'object' && 'error' in payload
        ? (payload as { error?: { code?: string; message?: string; request_id?: string } }).error
        : undefined;
    const isProxyBlock = !errObj && (resp.status === 403 || resp.status >= 502 || resp.status === 0);
    const fallbackCode = `HTTP_${resp.status || 'ERROR'}`;
    const snippet = rawText
      ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
      : '';
    const fallbackMsg =
      resp.status >= 500
        ? `The server encountered an unexpected error on ${path}. Please try again in a moment.`
        : snippet
        ? `Request to ${path} could not be completed (${snippet}).`
        : `Request to ${path} could not be completed. Please try again.`;
    throw new ApiClientError(
      resp.status,
      errObj?.code ?? fallbackCode,
      errObj?.message ?? fallbackMsg,
      errObj?.request_id ?? null,
      isProxyBlock
    );
  }

  if (!payload || typeof payload !== 'object') {
    throw new ApiClientError(
      502,
      'INVALID_PROXY_RESPONSE',
      'Received an unexpected non-JSON response from proxy.',
      null,
      true
    );
  }

  return payload as T;
}

export interface PaginatedResponse<T> {
  items: T[];
  page: number;
  limit: number;
  has_more: boolean;
}

export interface MeResponse {
  user: User;
  is_bootstrapped_admin: boolean;
  config: MatcherConfig;
}

export interface SendMessageResponse {
  answer_status: 'answered' | 'unresolved';
  conversation?: Conversation;
  user_message: Message;
  message: Message;
  sources: MessageSource[];
  ticket_offer?: boolean;
  existing_ticket_id?: string | null;
  assistive_mode: AssistiveMode;
  phrasing_fallback_notice?: boolean;
  model_called: boolean;
}

export interface BulkFaqUploadItem {
  question: string;
  answer: string;
  source_url?: string | null;
  category?: string;
  published?: boolean;
}

export interface DemoCredentialInfo {
  uid: string;
  email: string;
  password: string;
  display_name: string;
  role: LoginRole;
  roleLabel: string;
}

export const apiClient = {
  getHealth: () =>
    requestJson<{ status: string; assistive_mode_default: string }>('/health', {
      requireAuth: false,
    }),

  getDemoCredentials: () =>
    requestJson<{ credentials: DemoCredentialInfo[] }>('/auth/demo-credentials', {
      requireAuth: false,
    }),

  demoLogin: async (email: string, password: string) => {
    const res = await requestJson<{ token: string; user: User }>('/auth/demo-login', {
      method: 'POST',
      body: { email, password },
      requireAuth: false,
    });
    clearGoogleSession();
    setStoredDemoToken(res.token);
    return res;
  },

  exchangeGoogleSession: (role?: LoginRole | null, forceRefresh = false) =>
    performGoogleExchange(role, forceRefresh),

  getMe: () =>
    withDirectFallback(
      () => requestJson<MeResponse>('/me'),
      () => directFirestoreClient.initGoogleSession(null)
    ),

  setLoginRole: (role: LoginRole) =>
    withDirectFallback(
      () =>
        requestJson<{ user: User }>('/me/role', {
          method: 'POST',
          body: { role },
        }),
      async () => {
        const res = await directFirestoreClient.initGoogleSession(role);
        return { user: res.user };
      }
    ),

  resetBackend: () =>
    withDirectFallback(
      () =>
        requestJson<{
          ok: boolean;
          deleted_faqs: number;
          deleted_conversations: number;
          deleted_tickets: number;
          deleted_tests: number;
        }>('/me/demo-reset', { method: 'POST' }),
      () => directFirestoreClient.resetBackend()
    ),

  listUsers: () =>
    withDirectFallback(
      () => requestJson<{ items: User[] }>('/users'),
      () => directFirestoreClient.listUsers()
    ),

  listPublishedFaqs: (page = 1, limit = 100) =>
    withDirectFallback(
      () => requestJson<PaginatedResponse<FAQ>>(`/faqs?page=${page}&limit=${limit}`),
      () => directFirestoreClient.listPublishedFaqs()
    ),

  listManagerFaqs: (page = 1, limit = 100) =>
    withDirectFallback(
      () => requestJson<PaginatedResponse<FAQ>>(`/manager/faqs?page=${page}&limit=${limit}`),
      () => directFirestoreClient.listManagerFaqs()
    ),

  createFaq: (input: {
    question: string;
    answer: string;
    source_url: string | null;
    category: string;
    published?: boolean;
  }) =>
    withDirectFallback(
      () =>
        requestJson<{ faq: FAQ }>('/manager/faqs', {
          method: 'POST',
          body: input,
        }),
      () => directFirestoreClient.createFaq(input)
    ),

  bulkUploadFaqs: (items: BulkFaqUploadItem[], publish: boolean) =>
    withDirectFallback(
      () =>
        requestJson<{ items: FAQ[]; count: number }>('/manager/faqs/bulk', {
          method: 'POST',
          body: { items, publish },
        }),
      () => directFirestoreClient.bulkUploadFaqs(items, publish)
    ),

  updateFaq: (
    faqId: string,
    input: {
      question: string;
      answer: string;
      source_url: string | null;
      category: string;
    }
  ) =>
    withDirectFallback(
      () =>
        requestJson<{ faq: FAQ }>(`/manager/faqs/${encodeURIComponent(faqId)}`, {
          method: 'PATCH',
          body: input,
        }),
      () => directFirestoreClient.updateFaq(faqId, input)
    ),

  togglePublishFaq: (faqId: string, published: boolean) =>
    withDirectFallback(
      () =>
        requestJson<{ faq: FAQ }>(`/manager/faqs/${encodeURIComponent(faqId)}`, {
          method: 'PATCH',
          body: { published },
        }),
      () => directFirestoreClient.togglePublishFaq(faqId, published)
    ),

  deleteFaq: (faqId: string) =>
    withDirectFallback(
      () =>
        requestJson<{ ok: boolean; deleted_id: string }>(
          `/manager/faqs/${encodeURIComponent(faqId)}`,
          { method: 'DELETE' }
        ),
      () => directFirestoreClient.deleteFaq(faqId)
    ),

  listConversations: (page = 1, limit = 50) =>
    withDirectFallback(
      () => requestJson<PaginatedResponse<Conversation>>(`/conversations?page=${page}&limit=${limit}`),
      () => directFirestoreClient.listConversations()
    ),

  createConversation: (title?: string) =>
    withDirectFallback(
      () =>
        requestJson<{ conversation: Conversation }>('/conversations', {
          method: 'POST',
          body: { title },
        }),
      () => directFirestoreClient.createConversation(title)
    ),

  getConversation: (convId: string) =>
    withDirectFallback(
      () =>
        requestJson<{
          conversation: Conversation;
          messages: Message[];
          existing_ticket_id?: string | null;
        }>(`/conversations/${encodeURIComponent(convId)}`),
      () => directFirestoreClient.getConversation(convId)
    ),

  sendMessage: (convId: string, message: string, requestId: string) =>
    withDirectFallback(
      () =>
        requestJson<SendMessageResponse>(`/conversations/${encodeURIComponent(convId)}/messages`, {
          method: 'POST',
          body: { message, request_id: requestId },
        }),
      () => directFirestoreClient.sendMessage(convId, message, requestId)
    ),

  createTicket: (convId: string, triggerMessageId?: string, note?: string) =>
    withDirectFallback(
      () =>
        requestJson<{ ticket: Ticket; event?: TicketEvent; already_existed: boolean }>(
          `/conversations/${encodeURIComponent(convId)}/tickets`,
          {
            method: 'POST',
            body: {
              ...(triggerMessageId ? { trigger_message_id: triggerMessageId } : {}),
              ...(note ? { note } : {}),
            },
          }
        ),
      () => directFirestoreClient.createTicket(convId, triggerMessageId, note)
    ),

  listMyTickets: (page = 1, limit = 50) =>
    withDirectFallback(
      () =>
        requestJson<PaginatedResponse<Ticket> & { messages: Message[]; events: TicketEvent[] }>(
          `/me/tickets?page=${page}&limit=${limit}`
        ),
      () => directFirestoreClient.listMyTickets()
    ),

  getMyTicket: (ticketId: string) =>
    withDirectFallback(
      () =>
        requestJson<{
          ticket: Ticket;
          conversation?: Conversation | null;
          messages: Message[];
          events: TicketEvent[];
        }>(`/me/tickets/${encodeURIComponent(ticketId)}`),
      () => directFirestoreClient.getMyTicket(ticketId)
    ),

  listStaffTickets: (
    status: 'open' | 'assigned' | 'resolved' | 'all' = 'open',
    assignee: 'all' | 'unassigned' | 'me' = 'all',
    page = 1,
    limit = 50
  ) =>
    withDirectFallback(
      () =>
        requestJson<PaginatedResponse<Ticket> & { messages: Message[]; events: TicketEvent[] }>(
          `/staff/tickets?status=${encodeURIComponent(status)}&assignee=${encodeURIComponent(assignee)}&page=${page}&limit=${limit}`
        ),
      () => directFirestoreClient.listStaffTickets()
    ),

  getStaffTicket: (ticketId: string) =>
    withDirectFallback(
      () =>
        requestJson<{
          ticket: Ticket;
          conversation?: Conversation | null;
          messages: Message[];
          events: TicketEvent[];
        }>(`/staff/tickets/${encodeURIComponent(ticketId)}`),
      () => directFirestoreClient.getStaffTicket(ticketId)
    ),

  assignStaffTicket: (ticketId: string, assignedTo: string, expectedVersion?: number) =>
    withDirectFallback(
      () =>
        requestJson<{ ticket: Ticket; events: TicketEvent[] }>(
          `/staff/tickets/${encodeURIComponent(ticketId)}`,
          {
            method: 'PATCH',
            body: {
              assigned_to: assignedTo,
              status: 'assigned',
              ...(typeof expectedVersion === 'number' ? { expected_version: expectedVersion } : {}),
            },
          }
        ),
      () => directFirestoreClient.assignStaffTicket(ticketId, assignedTo)
    ),

  updateStaffTicketStatus: (
    ticketId: string,
    status: TicketStatus,
    note: string,
    expectedVersion?: number
  ) =>
    withDirectFallback(
      () =>
        requestJson<{ ticket: Ticket; events: TicketEvent[] }>(
          `/staff/tickets/${encodeURIComponent(ticketId)}`,
          {
            method: 'PATCH',
            body: {
              status,
              ...(status === 'open' ? { assigned_to: null } : {}),
              ...(note ? { note } : {}),
              ...(typeof expectedVersion === 'number' ? { expected_version: expectedVersion } : {}),
            },
          }
        ),
      () => directFirestoreClient.updateStaffTicketStatus(ticketId, status, note)
    ),

  updateConfig: (patch: Partial<MatcherConfig>) =>
    withDirectFallback(
      () =>
        requestJson<{ config: MatcherConfig }>('/config', {
          method: 'PATCH',
          body: patch,
        }),
      () => directFirestoreClient.updateConfig(patch)
    ),
};
