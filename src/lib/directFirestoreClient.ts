import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  AssistiveMode,
  CanonicalRole,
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
import { auth, db } from './firebase';
import {
  CLIENT_FALLBACK_REPLY_BODY,
  CLIENT_RETRIEVAL_ERROR_REPLY_BODY,
  evaluatePublishedFaqMatch,
} from './faqMatcher';

const BOOTSTRAPPED_ADMIN_EMAIL = 'niranjan.rathore_cs26@gla.ac.in';
const CLEAN_SCHEMA_EPOCH = 'v3_stored_faqs_ready';

const DEFAULT_CONFIG: MatcherConfig = {
  thresholdT: 0.42,
  marginM: 0.08,
  mode: 'mock',
  simulateApiOutage: false,
  simulateSearchFailure: false,
  simulateTicketError: false,
  simulateOffline: false,
};

function makeId(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${raw.slice(0, 24)}`;
}

function isValidHttpUrl(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function computeCanonicalRole(roles: { staff: boolean; faq_admin: boolean }): CanonicalRole {
  return roles.staff || roles.faq_admin ? 'staff' : 'user';
}

function computeRoleLabel(roles: { staff: boolean; faq_admin: boolean }): string {
  return roles.staff || roles.faq_admin ? 'Help Desk Staff' : 'Campus Users';
}

function buildSeedFaqs(actorId: string): FAQ[] {
  return [
    {
      id: 'FAQ-001',
      question: 'What are the opening hours?',
      answer:
        'The main Campus Help Desk and Central Library desk are open Monday to Friday from 08:00 to 20:00, and Saturday to Sunday from 10:00 to 16:00 during term time.',
      source_url: 'https://campus.example.edu/sample/help-desk-hours',
      published: true,
      created_at: '2026-09-01T09:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-10-12T11:30:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-01T09:15:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-10-12T11:30:00.000Z',
      category: 'General & Facilities',
    },
    {
      id: 'FAQ-002',
      question: 'What are the IT lab opening hours?',
      answer:
        'Open-access IT Labs in the North Wing are available Monday to Saturday from 07:30 to 22:00 with a valid student card. Staffed IT counter support runs 09:00 to 17:30 on weekdays.',
      source_url: 'https://campus.example.edu/sample/it-lab-hours',
      published: true,
      created_at: '2026-09-02T10:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-10-15T14:20:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-02T10:05:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-10-15T14:20:00.000Z',
      category: 'IT & Labs',
    },
    {
      id: 'FAQ-003',
      question: 'How do I book a quiet study room in the library?',
      answer:
        'Quiet study rooms on Floors 2 and 3 can be booked up to 7 days in advance via the Library Room Booking portal for up to 2 hours per day.',
      source_url: 'https://campus.example.edu/sample/library-study-rooms',
      published: true,
      created_at: '2026-09-04T08:30:00.000Z',
      created_by: actorId,
      updated_at: '2026-09-20T16:00:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-04T09:00:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-09-20T16:00:00.000Z',
      category: 'Library',
    },
    {
      id: 'FAQ-004',
      question: 'How do I reset my campus Wi-Fi password?',
      answer:
        'Sign in to the Student Account Self-Service portal and select Change Network Password. New credentials sync to Eduroam within 10 minutes.',
      source_url: 'https://campus.example.edu/sample/wifi-reset',
      published: true,
      created_at: '2024-06-10T09:00:00.000Z',
      created_by: actorId,
      updated_at: '2025-02-01T10:00:00.000Z',
      updated_by: actorId,
      published_at: '2024-06-10T09:30:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2025-02-01T10:00:00.000Z',
      category: 'IT & Labs',
    },
    {
      id: 'FAQ-005',
      question: 'Where can I get a replacement student ID card?',
      answer:
        'Report a lost or damaged ID card at the Student Registry Reception in Building A between 09:00 and 16:30. A sample replacement fee of 10 units applies unless stolen with a reference.',
      source_url: 'https://campus.example.edu/sample/student-id-card',
      published: true,
      created_at: '2026-08-18T11:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-08-18T11:00:00.000Z',
      updated_by: actorId,
      published_at: '2026-08-18T11:10:00.000Z',
      published_by: actorId,
      last_reviewed_at: null,
      category: 'Student Services',
    },
    {
      id: 'FAQ-006',
      question: 'How do I book a campus sports court or gym slot?',
      answer:
        'Registered students can reserve badminton, squash, and gym sessions up to 48 hours ahead through the Campus Sports Desk or online recreation timetable.',
      source_url: 'https://campus.example.edu/sample/sports-booking',
      published: true,
      created_at: '2026-09-12T12:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-11-02T09:45:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-12T12:15:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-11-02T09:45:00.000Z',
      category: 'Campus Life',
    },
    {
      id: 'FAQ-007',
      question: 'Where is the campus health and counselling centre located?',
      answer:
        'The Campus Health and Wellbeing Centre is on the Ground Floor of Oak Hall. Drop-in triage runs weekdays from 09:30 to 15:30.',
      source_url: 'https://campus.example.edu/sample/health-counselling',
      published: true,
      created_at: '2026-09-15T10:30:00.000Z',
      created_by: actorId,
      updated_at: '2026-10-28T13:00:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-15T10:45:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-10-28T13:00:00.000Z',
      category: 'Wellbeing',
    },
    {
      id: 'FAQ-008',
      question: 'How do I submit an academic extenuating circumstances form?',
      answer:
        'Extenuating circumstances requests must be submitted through the Academic Registry portal within 5 working days of the assessment deadline, accompanied by supporting evidence.',
      source_url: 'https://campus.example.edu/sample/extenuating-circumstances',
      published: true,
      created_at: '2026-09-22T14:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-11-10T15:15:00.000Z',
      updated_by: actorId,
      published_at: '2026-09-22T14:30:00.000Z',
      published_by: actorId,
      last_reviewed_at: '2026-11-10T15:15:00.000Z',
      category: 'Academic Registry',
    },
    {
      id: 'FAQ-009',
      question: 'How do I apply for a student parking permit?',
      answer:
        'Student parking permits for Lot C are allocated each semester via the Campus Transport form. Eligible commuters must upload vehicle registration details before the term cut-off.',
      source_url: 'https://campus.example.edu/sample/parking-permits',
      published: false,
      created_at: '2026-11-18T10:00:00.000Z',
      created_by: actorId,
      updated_at: '2026-11-18T10:00:00.000Z',
      updated_by: actorId,
      published_at: null,
      published_by: null,
      last_reviewed_at: '2026-11-18T10:00:00.000Z',
      category: 'Transport (Draft)',
    },
    {
      id: 'FAQ-010',
      question: 'What is the campus bicycle locker rental fee?',
      answer:
        'Secure covered bicycle lockers near the East Gate cost 15 units per semester with a refundable key deposit of 10 units.',
      source_url: null,
      published: false,
      created_at: '2026-11-20T16:15:00.000Z',
      created_by: actorId,
      updated_at: '2026-11-20T16:15:00.000Z',
      updated_by: actorId,
      published_at: null,
      published_by: null,
      last_reviewed_at: null,
      category: 'Transport (Draft)',
    },
  ];
}

function requireFirebaseUser() {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.email || fbUser.emailVerified !== true) {
    throw new Error('A verified Google account is required.');
  }
  return {
    uid: fbUser.uid,
    email: fbUser.email,
    displayName: fbUser.displayName?.trim() || fbUser.email.split('@')[0] || 'Campus User',
  };
}

async function seedStoredFaqsFirestore(actorUid: string): Promise<void> {
  const faqs = buildSeedFaqs(actorUid);
  const batch = writeBatch(db);
  for (const faq of faqs) {
    batch.set(doc(db, 'faqs', faq.id), faq);
  }
  await batch.commit();
}

async function wipeBackendFirestore(actorUid: string): Promise<{
  deleted_faqs: number;
  deleted_conversations: number;
  deleted_tickets: number;
  deleted_tests: number;
}> {
  let deletedConversations = 0;
  const convSnap = await getDocs(collection(db, 'conversations'));
  for (const convDoc of convSnap.docs) {
    const msgSnap = await getDocs(collection(db, 'conversations', convDoc.id, 'messages'));
    for (const msgDoc of msgSnap.docs) {
      await deleteDoc(msgDoc.ref);
    }
    await deleteDoc(convDoc.ref);
    deletedConversations += 1;
  }

  let deletedTickets = 0;
  const ticketSnap = await getDocs(collection(db, 'tickets'));
  for (const ticketDoc of ticketSnap.docs) {
    const eventSnap = await getDocs(collection(db, 'tickets', ticketDoc.id, 'events'));
    for (const evDoc of eventSnap.docs) {
      await deleteDoc(evDoc.ref);
    }
    await deleteDoc(ticketDoc.ref);
    deletedTickets += 1;
  }

  let deletedFaqs = 0;
  const faqSnap = await getDocs(collection(db, 'faqs'));
  for (const fDoc of faqSnap.docs) {
    await deleteDoc(fDoc.ref);
    deletedFaqs += 1;
  }

  const activeLinks = await getDocs(collection(db, 'conversation_active_tickets'));
  for (const lDoc of activeLinks.docs) {
    await deleteDoc(lDoc.ref);
  }

  const convLinks = await getDocs(collection(db, 'conversation_tickets'));
  for (const lDoc of convLinks.docs) {
    await deleteDoc(lDoc.ref);
  }

  let deletedTests = 0;
  const testSnap = await getDocs(collection(db, 'acceptance_tests'));
  for (const tDoc of testSnap.docs) {
    await deleteDoc(tDoc.ref);
    deletedTests += 1;
  }

  await setDoc(doc(db, 'app_config', 'default'), {
    id: 'default',
    ...DEFAULT_CONFIG,
    schema_epoch: CLEAN_SCHEMA_EPOCH,
    updated_at: new Date().toISOString(),
    updated_by: actorUid,
  });

  return {
    deleted_faqs: deletedFaqs,
    deleted_conversations: deletedConversations,
    deleted_tickets: deletedTickets,
    deleted_tests: deletedTests,
  };
}

async function ensureEpochAndConfig(
  uid: string,
  email: string,
  isStaffOrAdmin: boolean
): Promise<MatcherConfig> {
  const cfgSnap = await getDoc(doc(db, 'app_config', 'default'));
  const cfgData = cfgSnap.exists()
    ? (cfgSnap.data() as Partial<MatcherConfig> & { schema_epoch?: string })
    : null;
  const isBootstrappedAdmin = email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;

  if (cfgData?.schema_epoch !== CLEAN_SCHEMA_EPOCH) {
    if (isBootstrappedAdmin) {
      await wipeBackendFirestore(uid);
      await seedStoredFaqsFirestore(uid);
      return { ...DEFAULT_CONFIG };
    }
    if (isStaffOrAdmin) {
      const existingFaqs = await getDocs(collection(db, 'faqs'));
      if (existingFaqs.empty) {
        await seedStoredFaqsFirestore(uid);
      }
      await setDoc(doc(db, 'app_config', 'default'), {
        id: 'default',
        ...DEFAULT_CONFIG,
        schema_epoch: CLEAN_SCHEMA_EPOCH,
        updated_at: new Date().toISOString(),
        updated_by: uid,
      });
      return { ...DEFAULT_CONFIG };
    }
  }

  return {
    ...DEFAULT_CONFIG,
    ...(cfgData ?? {}),
    simulateSearchFailure: Boolean(cfgData?.simulateSearchFailure),
  };
}

export const directFirestoreClient = {
  async initGoogleSession(role?: LoginRole | null): Promise<{
    user: User;
    is_bootstrapped_admin: boolean;
    config: MatcherConfig;
  }> {
    const fb = requireFirebaseUser();
    const userRef = doc(db, 'users', fb.uid);
    const snap = await getDoc(userRef);
    const nowIso = new Date().toISOString();

    let existing = snap.exists()
      ? (snap.data() as User & { created_at?: string; updated_at?: string })
      : null;

    let nextRoles: { staff: boolean; faq_admin: boolean };
    if (role === 'staff') {
      nextRoles = { staff: true, faq_admin: true };
    } else if (role === 'user') {
      nextRoles = { staff: false, faq_admin: false };
    } else if (existing) {
      const isStaffExisting = Boolean(existing.roles?.staff || existing.roles?.faq_admin);
      nextRoles = { staff: isStaffExisting, faq_admin: isStaffExisting };
    } else {
      nextRoles = { staff: false, faq_admin: false };
    }

    const canonicalRole = computeCanonicalRole(nextRoles);
    const roleLabel = computeRoleLabel(nextRoles);

    if (!existing) {
      const created = {
        id: fb.uid,
        display_name: fb.displayName.slice(0, 120),
        email: fb.email.slice(0, 254),
        role: canonicalRole,
        roles: nextRoles,
        roleLabel,
        created_at: nowIso,
        updated_at: nowIso,
      };
      await setDoc(userRef, created);
      existing = created;
    } else if (role === 'user' || role === 'staff' || !existing.created_at) {
      const patch: Record<string, unknown> = {
        role: canonicalRole,
        roles: nextRoles,
        roleLabel,
        updated_at: nowIso,
      };
      if (!existing.created_at) {
        patch.created_at = nowIso;
      }
      if (!existing.display_name || !existing.display_name.trim()) {
        patch.display_name = fb.displayName.slice(0, 120);
      }
      await updateDoc(userRef, patch);
      existing = {
        ...existing,
        ...patch,
      } as User & { created_at?: string; updated_at?: string };
    }

    const config = await ensureEpochAndConfig(
      fb.uid,
      fb.email,
      Boolean(nextRoles.staff || nextRoles.faq_admin)
    );
    const isBootstrappedAdmin = fb.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;

    return {
      user: {
        id: existing.id || fb.uid,
        display_name: existing.display_name || fb.displayName,
        email: existing.email || fb.email,
        role: canonicalRole,
        roles: nextRoles,
        roleLabel,
      },
      is_bootstrapped_admin: isBootstrappedAdmin,
      config,
    };
  },

  async resetBackend() {
    const fb = requireFirebaseUser();
    const res = await wipeBackendFirestore(fb.uid);
    await seedStoredFaqsFirestore(fb.uid);
    return { ok: true, ...res };
  },

  async listUsers(): Promise<{ items: User[] }> {
    const fb = requireFirebaseUser();
    const isAdmin = fb.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;
    const snap = await getDocs(collection(db, 'users'));
    const items = snap.docs.map((d) => {
      const u = d.data() as User;
      const roles = {
        staff: Boolean(u.roles?.staff),
        faq_admin: Boolean(u.roles?.faq_admin),
      };
      return {
        id: u.id,
        display_name: u.display_name,
        email: isAdmin ? u.email : '',
        role: u.role ?? computeCanonicalRole(roles),
        roles,
        roleLabel: computeRoleLabel(roles),
      };
    });
    return { items };
  },

  async listPublishedFaqs(): Promise<{ items: FAQ[]; page: number; limit: number; has_more: boolean }> {
    const q = query(collection(db, 'faqs'), where('published', '==', true));
    const snap = await getDocs(q);
    let items = snap.docs.map((d) => d.data() as FAQ).filter((f) => f.published === true);
    if (items.length === 0) {
      const cfgSnap = await getDoc(doc(db, 'app_config', 'default'));
      const epoch = cfgSnap.exists() ? (cfgSnap.data() as { schema_epoch?: string }).schema_epoch : null;
      if (epoch !== CLEAN_SCHEMA_EPOCH) {
        items = buildSeedFaqs('system').filter((f) => f.published);
      }
    }
    items.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return { items, page: 1, limit: 100, has_more: false };
  },

  async listManagerFaqs(): Promise<{ items: FAQ[]; page: number; limit: number; has_more: boolean }> {
    const fb = requireFirebaseUser();
    const snap = await getDocs(collection(db, 'faqs'));
    let items = snap.docs.map((d) => d.data() as FAQ);
    if (items.length === 0) {
      const cfgSnap = await getDoc(doc(db, 'app_config', 'default'));
      const epoch = cfgSnap.exists() ? (cfgSnap.data() as { schema_epoch?: string }).schema_epoch : null;
      if (epoch !== CLEAN_SCHEMA_EPOCH) {
        await seedStoredFaqsFirestore(fb.uid);
        items = buildSeedFaqs(fb.uid);
      }
    }
    items.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return { items, page: 1, limit: 100, has_more: false };
  },

  async createFaq(input: {
    question: string;
    answer: string;
    source_url: string | null;
    category: string;
    published?: boolean;
  }): Promise<{ faq: FAQ }> {
    const fb = requireFirebaseUser();
    const question = input.question.trim();
    const answer = input.answer.trim();
    const category = (input.category || 'General').trim().slice(0, 80);
    const sourceUrl = input.source_url ? input.source_url.trim() : null;
    const publish = Boolean(input.published);

    if (question.length < 5 || question.length > 300) {
      throw new Error('Question must be between 5 and 300 characters.');
    }
    if (answer.length < 1 || answer.length > 2000) {
      throw new Error('Answer must be between 1 and 2000 characters.');
    }
    if (sourceUrl && !isValidHttpUrl(sourceUrl)) {
      throw new Error('Source link must start with http:// or https://.');
    }
    if (publish && !sourceUrl) {
      throw new Error('A valid http:// or https:// source_url is required to publish a FAQ.');
    }

    const nowIso = new Date().toISOString();
    const id = makeId('faq');
    const faq: FAQ = {
      id,
      question,
      answer,
      source_url: sourceUrl,
      published: publish,
      created_at: nowIso,
      created_by: fb.uid,
      updated_at: nowIso,
      updated_by: fb.uid,
      published_at: publish ? nowIso : null,
      published_by: publish ? fb.uid : null,
      last_reviewed_at: nowIso,
      category,
    };

    await setDoc(doc(db, 'faqs', id), faq);
    return { faq };
  },

  async bulkUploadFaqs(
    itemsInput: Array<{
      question: string;
      answer: string;
      source_url?: string | null;
      category?: string;
      published?: boolean;
    }>,
    defaultPublish: boolean
  ): Promise<{ items: FAQ[]; count: number }> {
    const fb = requireFirebaseUser();
    if (!Array.isArray(itemsInput) || itemsInput.length === 0 || itemsInput.length > 100) {
      throw new Error('Provide between 1 and 100 FAQs to upload.');
    }

    const nowIso = new Date().toISOString();
    const created: FAQ[] = [];
    const batch = writeBatch(db);

    for (let i = 0; i < itemsInput.length; i++) {
      const raw = itemsInput[i];
      const question = (raw.question ?? '').trim();
      const answer = (raw.answer ?? '').trim();
      const sourceUrl = raw.source_url ? raw.source_url.trim() : null;
      const category = (raw.category || 'General').trim().slice(0, 80) || 'General';
      const wantPublish = raw.published !== undefined ? Boolean(raw.published) : defaultPublish;

      if (question.length < 5 || question.length > 300) {
        throw new Error(`Row ${i + 1}: Question must be between 5 and 300 characters.`);
      }
      if (answer.length < 1 || answer.length > 2000) {
        throw new Error(`Row ${i + 1}: Answer must be between 1 and 2000 characters.`);
      }
      if (sourceUrl && !isValidHttpUrl(sourceUrl)) {
        throw new Error(`Row ${i + 1}: Source URL must start with http:// or https://.`);
      }
      if (wantPublish && !sourceUrl) {
        throw new Error(`Row ${i + 1}: Publishing requires a valid http:// or https:// source URL.`);
      }

      const id = makeId('faq');
      const faq: FAQ = {
        id,
        question,
        answer,
        source_url: sourceUrl,
        published: wantPublish,
        created_at: nowIso,
        created_by: fb.uid,
        updated_at: nowIso,
        updated_by: fb.uid,
        published_at: wantPublish ? nowIso : null,
        published_by: wantPublish ? fb.uid : null,
        last_reviewed_at: nowIso,
        category,
      };
      batch.set(doc(db, 'faqs', id), faq);
      created.push(faq);
    }

    await batch.commit();
    return { items: created, count: created.length };
  },

  async updateFaq(
    faqId: string,
    input: {
      question: string;
      answer: string;
      source_url: string | null;
      category: string;
    }
  ): Promise<{ faq: FAQ }> {
    const fb = requireFirebaseUser();
    const faqRef = doc(db, 'faqs', faqId);
    const snap = await getDoc(faqRef);
    if (!snap.exists()) throw new Error('FAQ was not found.');
    const existing = snap.data() as FAQ;

    const question = input.question.trim();
    const answer = input.answer.trim();
    const sourceUrl = input.source_url ? input.source_url.trim() : null;
    const category = (input.category || existing.category || 'General').trim().slice(0, 80);

    if (question.length < 5 || question.length > 300) {
      throw new Error('Question must be between 5 and 300 characters.');
    }
    if (answer.length < 1 || answer.length > 2000) {
      throw new Error('Answer must be between 1 and 2000 characters.');
    }
    if (sourceUrl && !isValidHttpUrl(sourceUrl)) {
      throw new Error('Source link must start with http:// or https://.');
    }
    if (existing.published && !sourceUrl) {
      throw new Error('Published FAQs require a valid http:// or https:// source_url.');
    }

    const nowIso = new Date().toISOString();
    const patch = {
      question,
      answer,
      source_url: sourceUrl,
      category,
      updated_at: nowIso,
      updated_by: fb.uid,
      last_reviewed_at: nowIso,
    };
    await updateDoc(faqRef, patch);
    return { faq: { ...existing, ...patch } };
  },

  async togglePublishFaq(faqId: string, published: boolean): Promise<{ faq: FAQ }> {
    const fb = requireFirebaseUser();
    const faqRef = doc(db, 'faqs', faqId);
    const snap = await getDoc(faqRef);
    if (!snap.exists()) throw new Error('FAQ was not found.');
    const existing = snap.data() as FAQ;

    if (published) {
      if (!existing.answer?.trim() || !existing.source_url || !isValidHttpUrl(existing.source_url)) {
        throw new Error('Publishing requires a non-empty answer and valid http:// or https:// source_url.');
      }
    }

    const nowIso = new Date().toISOString();
    const patch = {
      published,
      published_at: published ? existing.published_at || nowIso : existing.published_at,
      published_by: published ? existing.published_by || fb.uid : existing.published_by,
      updated_at: nowIso,
      updated_by: fb.uid,
      last_reviewed_at: nowIso,
    };
    await updateDoc(faqRef, patch);
    return { faq: { ...existing, ...patch } };
  },

  async deleteFaq(faqId: string): Promise<{ ok: boolean; deleted_id: string }> {
    const faqRef = doc(db, 'faqs', faqId);
    const snap = await getDoc(faqRef);
    if (!snap.exists()) throw new Error('FAQ was not found.');
    const existing = snap.data() as FAQ;
    if (existing.published) {
      throw new Error('Unpublish this FAQ before deleting it.');
    }
    await deleteDoc(faqRef);
    return { ok: true, deleted_id: faqId };
  },

  async listConversations(): Promise<{
    items: Conversation[];
    page: number;
    limit: number;
    has_more: boolean;
  }> {
    const fb = requireFirebaseUser();
    const q = query(collection(db, 'conversations'), where('user_id', '==', fb.uid));
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as Conversation)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return { items, page: 1, limit: 50, has_more: false };
  },

  async createConversation(title?: string): Promise<{ conversation: Conversation }> {
    const fb = requireFirebaseUser();
    const nowIso = new Date().toISOString();
    const id = makeId('conv');
    const cleanTitle = (title ?? '').trim().slice(0, 120) || 'New Campus Question';
    const conversation: Conversation = {
      id,
      user_id: fb.uid,
      title: cleanTitle,
      created_at: nowIso,
      updated_at: nowIso,
    };
    await setDoc(doc(db, 'conversations', id), conversation);
    return { conversation };
  },

  async getConversation(convId: string): Promise<{
    conversation: Conversation;
    messages: Message[];
    existing_ticket_id?: string | null;
  }> {
    const convSnap = await getDoc(doc(db, 'conversations', convId));
    if (!convSnap.exists()) throw new Error('Conversation was not found.');
    const conversation = convSnap.data() as Conversation;

    const msgSnap = await getDocs(collection(db, 'conversations', convId, 'messages'));
    const messages = msgSnap.docs
      .map((d) => d.data() as Message)
      .sort((a, b) => (a.created_at > b.created_at ? 1 : -1));

    const linkSnap = await getDoc(doc(db, 'conversation_active_tickets', convId));
    const existingTicketId = linkSnap.exists()
      ? ((linkSnap.data() as { ticket_id?: string }).ticket_id ?? null)
      : null;

    return { conversation, messages, existing_ticket_id: existingTicketId };
  },

  async sendMessage(convId: string, rawMessage: string, requestId: string) {
    const fb = requireFirebaseUser();
    const text = rawMessage.trim();
    if (text.length < 1 || text.length > 500) {
      throw new Error('Message must be between 1 and 500 characters.');
    }

    const convRef = doc(db, 'conversations', convId);
    const convSnap = await getDoc(convRef);
    if (!convSnap.exists()) throw new Error('Conversation was not found.');
    const conv = convSnap.data() as Conversation;
    if (conv.user_id !== fb.uid) throw new Error('Conversation was not found.');

    const cfgSnap = await getDoc(doc(db, 'app_config', 'default'));
    const cfg = {
      ...DEFAULT_CONFIG,
      ...(cfgSnap.exists() ? (cfgSnap.data() as Partial<MatcherConfig>) : {}),
    };

    const userMsgTime = new Date().toISOString();
    const userMessage: Message = {
      id: makeId('msg'),
      conversation_id: convId,
      role: 'user',
      body: text,
      created_at: userMsgTime,
      faq_id: null,
      answer_status: null,
      kind: 'text',
      request_id: requestId,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'conversations', convId, 'messages', userMessage.id), userMessage);

    let assistantMessage: Message;
    let sources: MessageSource[] = [];
    let answerStatus: 'answered' | 'unresolved' = 'unresolved';

    try {
      if (cfg.simulateSearchFailure) {
        throw new Error('Simulated search failure');
      }
      const { items: publishedFaqs } = await this.listPublishedFaqs();
      const gate = evaluatePublishedFaqMatch(text, publishedFaqs, {
        thresholdT: cfg.thresholdT,
        marginM: cfg.marginM,
      });

      const assistantTime = new Date(Date.now() + 2).toISOString();
      if (gate.answerStatus === 'answered' && gate.selectedFaq) {
        const faq = gate.selectedFaq;
        answerStatus = 'answered';
        sources = [
          {
            faq_id: faq.id,
            question: faq.question,
            source_url: faq.source_url,
          },
        ];
        assistantMessage = {
          id: makeId('msg'),
          conversation_id: convId,
          role: 'assistant',
          body: faq.answer,
          created_at: assistantTime,
          faq_id: faq.id,
          answer_status: 'answered',
          faq_question_snapshot: faq.question,
          faq_source_url_snapshot: faq.source_url,
          faq_updated_at: faq.updated_at,
          kind: 'answer',
          mode: cfg.mode,
          match_score: gate.bestScore,
          request_id: `${requestId}_reply`,
        };
      } else {
        assistantMessage = {
          id: makeId('msg'),
          conversation_id: convId,
          role: 'assistant',
          body: CLIENT_FALLBACK_REPLY_BODY,
          created_at: assistantTime,
          faq_id: null,
          answer_status: 'unresolved',
          kind: 'fallback',
          mode: cfg.mode,
          match_score: gate.bestScore,
          request_id: `${requestId}_reply`,
        };
      }
    } catch {
      const assistantTime = new Date(Date.now() + 2).toISOString();
      assistantMessage = {
        id: makeId('msg'),
        conversation_id: convId,
        role: 'assistant',
        body: CLIENT_RETRIEVAL_ERROR_REPLY_BODY,
        created_at: assistantTime,
        faq_id: null,
        answer_status: 'unresolved',
        kind: 'fallback',
        mode: cfg.mode,
        match_score: null,
        request_id: `${requestId}_reply`,
      };
    }

    const updatedConvAt = assistantMessage.created_at;
    const nextTitle =
      conv.title === 'New Campus Question' ? text.slice(0, 48) : conv.title;

    batch.set(doc(db, 'conversations', convId, 'messages', assistantMessage.id), assistantMessage);
    batch.update(convRef, { title: nextTitle, updated_at: updatedConvAt });
    await batch.commit();

    const linkSnap = await getDoc(doc(db, 'conversation_active_tickets', convId));
    const existingTicketId = linkSnap.exists()
      ? ((linkSnap.data() as { ticket_id?: string }).ticket_id ?? null)
      : null;

    return {
      answer_status: answerStatus,
      conversation: { ...conv, title: nextTitle, updated_at: updatedConvAt },
      user_message: userMessage,
      message: assistantMessage,
      sources,
      ...(answerStatus === 'unresolved'
        ? { ticket_offer: true, existing_ticket_id: existingTicketId }
        : {}),
      assistive_mode: cfg.mode as AssistiveMode,
      model_called: false,
    };
  },

  async createTicket(convId: string, triggerMessageId?: string, note?: string) {
    const fb = requireFirebaseUser();
    const existingLink = await getDoc(doc(db, 'conversation_active_tickets', convId));
    if (existingLink.exists()) {
      const existingTicketId = (existingLink.data() as { ticket_id?: string }).ticket_id;
      if (existingTicketId) {
        const ticketSnap = await getDoc(doc(db, 'tickets', existingTicketId));
        if (ticketSnap.exists()) {
          return {
            ticket: ticketSnap.data() as Ticket,
            already_existed: true,
          };
        }
      }
    }

    const nowIso = new Date().toISOString();
    const ticketId = makeId('tkt');
    const eventId = makeId('ev');
    const reference = `TKT-${ticketId.slice(-6).toUpperCase()}`;

    const ticket: Ticket = {
      id: ticketId,
      reference,
      conversation_id: convId,
      status: 'open',
      assigned_to: null,
      created_by: fb.uid,
      trigger_message_id: triggerMessageId || null,
      user_note: note?.trim().slice(0, 500) || null,
      created_at: nowIso,
      updated_at: nowIso,
      resolved_at: null,
      version: 1,
    };

    const event: TicketEvent = {
      id: eventId,
      ticket_id: ticketId,
      created_at: nowIso,
      actor_id: fb.uid,
      event_type: 'created',
      old_status: null,
      new_status: 'open',
      note: note?.trim().slice(0, 500) || 'Ticket opened from chat handoff.',
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'tickets', ticketId), ticket);
    batch.set(doc(db, 'conversation_active_tickets', convId), {
      conversation_id: convId,
      ticket_id: ticketId,
      created_by: fb.uid,
      created_at: nowIso,
    });
    batch.set(doc(db, 'conversation_tickets', convId), {
      conversation_id: convId,
      ticket_id: ticketId,
      created_by: fb.uid,
      created_at: nowIso,
    });
    batch.set(doc(db, 'tickets', ticketId, 'events', eventId), event);
    await batch.commit();

    return { ticket, event, already_existed: false };
  },

  async listMyTickets() {
    const fb = requireFirebaseUser();
    const q = query(collection(db, 'tickets'), where('created_by', '==', fb.uid));
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as Ticket)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));

    const messages: Message[] = [];
    const events: TicketEvent[] = [];
    for (const t of items) {
      const [mSnap, eSnap] = await Promise.all([
        getDocs(collection(db, 'conversations', t.conversation_id, 'messages')),
        getDocs(collection(db, 'tickets', t.id, 'events')),
      ]);
      for (const m of mSnap.docs) messages.push(m.data() as Message);
      for (const e of eSnap.docs) events.push(e.data() as TicketEvent);
    }

    return { items, page: 1, limit: 50, has_more: false, messages, events };
  },

  async getMyTicket(ticketId: string) {
    const tSnap = await getDoc(doc(db, 'tickets', ticketId));
    if (!tSnap.exists()) throw new Error('Ticket was not found.');
    const ticket = tSnap.data() as Ticket;
    const [cSnap, mSnap, eSnap] = await Promise.all([
      getDoc(doc(db, 'conversations', ticket.conversation_id)),
      getDocs(collection(db, 'conversations', ticket.conversation_id, 'messages')),
      getDocs(collection(db, 'tickets', ticketId, 'events')),
    ]);
    return {
      ticket,
      conversation: cSnap.exists() ? (cSnap.data() as Conversation) : null,
      messages: mSnap.docs
        .map((d) => d.data() as Message)
        .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)),
      events: eSnap.docs
        .map((d) => d.data() as TicketEvent)
        .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)),
    };
  },

  async listStaffTickets() {
    const snap = await getDocs(collection(db, 'tickets'));
    const items = snap.docs
      .map((d) => d.data() as Ticket)
      .sort((a, b) => (a.created_at > b.created_at ? 1 : -1));

    const messages: Message[] = [];
    const events: TicketEvent[] = [];
    for (const t of items) {
      const [mSnap, eSnap] = await Promise.all([
        getDocs(collection(db, 'conversations', t.conversation_id, 'messages')),
        getDocs(collection(db, 'tickets', t.id, 'events')),
      ]);
      for (const m of mSnap.docs) messages.push(m.data() as Message);
      for (const e of eSnap.docs) events.push(e.data() as TicketEvent);
    }
    return { items, page: 1, limit: 50, has_more: false, messages, events };
  },

  async getStaffTicket(ticketId: string) {
    return this.getMyTicket(ticketId);
  },

  async assignStaffTicket(ticketId: string, assignedTo: string) {
    const fb = requireFirebaseUser();
    const targetAssignee = assignedTo === 'me' ? fb.uid : assignedTo;
    const ticketRef = doc(db, 'tickets', ticketId);
    const snap = await getDoc(ticketRef);
    if (!snap.exists()) throw new Error('Ticket was not found.');
    const existing = snap.data() as Ticket;

    if (existing.status !== 'open' && existing.status !== 'assigned') {
      throw new Error('Ticket must be open or assigned to assign.');
    }

    const nowIso = new Date().toISOString();
    const nextVersion = (existing.version || 1) + 1;
    const eventId = makeId('ev');
    const event: TicketEvent = {
      id: eventId,
      ticket_id: ticketId,
      created_at: nowIso,
      actor_id: fb.uid,
      event_type: 'assigned',
      old_status: existing.status,
      new_status: 'assigned',
      from_value: existing.assigned_to ?? null,
      to_value: targetAssignee,
      note: 'Ticket assigned to staff member.',
    };

    const batch = writeBatch(db);
    batch.update(ticketRef, {
      status: 'assigned',
      assigned_to: targetAssignee,
      updated_at: nowIso,
      version: nextVersion,
    });
    batch.set(doc(db, 'tickets', ticketId, 'events', eventId), event);
    await batch.commit();

    const updatedSnap = await getDoc(ticketRef);
    const evSnap = await getDocs(collection(db, 'tickets', ticketId, 'events'));
    return {
      ticket: updatedSnap.data() as Ticket,
      events: evSnap.docs
        .map((d) => d.data() as TicketEvent)
        .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)),
    };
  },

  async updateStaffTicketStatus(ticketId: string, status: TicketStatus, note: string) {
    const fb = requireFirebaseUser();
    const ticketRef = doc(db, 'tickets', ticketId);
    const snap = await getDoc(ticketRef);
    if (!snap.exists()) throw new Error('Ticket was not found.');
    const existing = snap.data() as Ticket;

    const nowIso = new Date().toISOString();
    const nextVersion = (existing.version || 1) + 1;
    const eventId = makeId('ev');
    const cleanNote = note.trim().slice(0, 2000);

    const batch = writeBatch(db);
    if (status === 'resolved' && existing.status === 'assigned') {
      batch.update(ticketRef, {
        status: 'resolved',
        resolution_note: cleanNote || 'Resolved by help desk staff.',
        updated_at: nowIso,
        resolved_at: nowIso,
        version: nextVersion,
      });
    } else if (status === 'open' && existing.status === 'resolved') {
      batch.update(ticketRef, {
        status: 'open',
        assigned_to: null,
        resolved_at: null,
        updated_at: nowIso,
        version: nextVersion,
      });
    } else {
      throw new Error(`Invalid ticket transition from ${existing.status} to ${status}.`);
    }

    const event: TicketEvent = {
      id: eventId,
      ticket_id: ticketId,
      created_at: nowIso,
      actor_id: fb.uid,
      event_type: 'status_changed',
      old_status: existing.status,
      new_status: status,
      note: cleanNote || `Status updated from ${existing.status} to ${status}.`,
    };
    batch.set(doc(db, 'tickets', ticketId, 'events', eventId), event);
    await batch.commit();

    const updatedSnap = await getDoc(ticketRef);
    const evSnap = await getDocs(collection(db, 'tickets', ticketId, 'events'));
    return {
      ticket: updatedSnap.data() as Ticket,
      events: evSnap.docs
        .map((d) => d.data() as TicketEvent)
        .sort((a, b) => (a.created_at > b.created_at ? 1 : -1)),
    };
  },

  async updateConfig(patch: Partial<MatcherConfig>) {
    const fb = requireFirebaseUser();
    const cfgRef = doc(db, 'app_config', 'default');
    const snap = await getDoc(cfgRef);
    const current = {
      ...DEFAULT_CONFIG,
      ...(snap.exists() ? (snap.data() as Partial<MatcherConfig>) : {}),
    };
    const next: MatcherConfig = {
      thresholdT: typeof patch.thresholdT === 'number' ? patch.thresholdT : current.thresholdT,
      marginM: typeof patch.marginM === 'number' ? patch.marginM : current.marginM,
      mode: patch.mode === 'api' || patch.mode === 'mock' ? patch.mode : current.mode,
      simulateApiOutage:
        typeof patch.simulateApiOutage === 'boolean'
          ? patch.simulateApiOutage
          : current.simulateApiOutage,
      simulateSearchFailure:
        typeof patch.simulateSearchFailure === 'boolean'
          ? patch.simulateSearchFailure
          : current.simulateSearchFailure,
      simulateTicketError:
        typeof patch.simulateTicketError === 'boolean'
          ? patch.simulateTicketError
          : current.simulateTicketError,
      simulateOffline:
        typeof patch.simulateOffline === 'boolean'
          ? patch.simulateOffline
          : current.simulateOffline,
    };
    await setDoc(cfgRef, {
      id: 'default',
      ...next,
      schema_epoch: CLEAN_SCHEMA_EPOCH,
      updated_at: new Date().toISOString(),
      updated_by: fb.uid,
    });
    return { config: next };
  },
};
