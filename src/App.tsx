import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User as FirebaseUser } from 'firebase/auth';
import { Loader2, WifiOff } from 'lucide-react';
import {
  AppView,
  AssistiveMode,
  Conversation,
  FAQ,
  LoginRole,
  MatcherConfig,
  Message,
  Ticket,
  TicketEvent,
  TicketStatus,
  User,
} from './types/domain';
import { auth } from './lib/firebase';
import {
  ApiClientError,
  apiClient,
  BulkFaqUploadItem,
  clearDemoSession,
  clearGoogleSession,
  getStoredDemoToken,
} from './lib/apiClient';
import { truncateText } from './lib/utils';
import { LOGIN_ROLE_STORAGE_KEY, SignInView } from './components/SignInView';
import { TopNav } from './components/TopNav';
import { ChatView } from './components/ChatView';
import { FaqLibraryView } from './components/FaqLibraryView';
import { MyTicketsView } from './components/MyTicketsView';
import { StaffInboxView } from './components/StaffInboxView';

const DEFAULT_CONFIG: MatcherConfig = {
  thresholdT: 0.55,
  marginM: 0.1,
  mode: 'mock',
  simulateApiOutage: false,
  simulateSearchFailure: false,
  simulateTicketError: false,
  simulateOffline: false,
};

const INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000;

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    map.set(item.id, item);
  }
  for (const item of incoming) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

function getStoredLoginRole(): LoginRole | null {
  if (typeof window === 'undefined') return null;
  const raw = sessionStorage.getItem(LOGIN_ROLE_STORAGE_KEY);
  return raw === 'user' || raw === 'staff' ? raw : null;
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('campus_support_theme') === 'dark';
  });

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [demoSessionActive, setDemoSessionActive] = useState<boolean>(() =>
    Boolean(getStoredDemoToken())
  );
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isBootstrappedAdmin, setIsBootstrappedAdmin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);

  const [activeView, setActiveView] = useState<AppView>(() => {
    if (typeof window === 'undefined') return 'chat';
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (
      v === 'chat' ||
      v === 'faq-library' ||
      v === 'my-tickets' ||
      v === 'staff-inbox'
    ) {
      return v;
    }
    if (params.get('ticketId')) return 'my-tickets';
    return 'chat';
  });

  const [faqs, setFaqs] = useState<FAQ[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [ticketEvents, setTicketEvents] = useState<TicketEvent[]>([]);
  const [existingTicketIdsByConv, setExistingTicketIdsByConv] = useState<Record<string, string | null>>({});
  const [users, setUsers] = useState<User[]>([]);
  const [config, setConfig] = useState<MatcherConfig>(DEFAULT_CONFIG);

  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [selectedMyTicketId, setSelectedMyTicketId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('ticketId');
  });
  const [isSending, setIsSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const workspaceLoadRef = useRef<{ key: string; promise: Promise<void> } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('campus_support_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('campus_support_theme', 'light');
    }
  }, [darkMode]);

  useEffect(() => {
    const onOffline = () => setBrowserOffline(true);
    const onOnline = () => setBrowserOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  const hydrateConversationMessages = useCallback(async (convId: string) => {
    try {
      const detail = await apiClient.getConversation(convId);
      setConversations((prev) => mergeById(prev, [detail.conversation]));
      setMessages((prev) => {
        const others = prev.filter((m) => m.conversation_id !== convId);
        return [...others, ...detail.messages];
      });
      if (detail.existing_ticket_id !== undefined) {
        setExistingTicketIdsByConv((prev) => ({
          ...prev,
          [convId]: detail.existing_ticket_id ?? null,
        }));
      }
    } catch {
      // Non-fatal on selection; user can retry or open another conversation
    }
  }, []);

  const loadWorkspace = useCallback(
    async (
      preferredConvId?: string | null,
      explicitRole?: LoginRole | null,
      isDemoMode = Boolean(getStoredDemoToken())
    ) => {
      const roleToApply = isDemoMode ? null : (explicitRole ?? getStoredLoginRole());
      const loadKey = `${isDemoMode ? 'demo' : 'fb'}:${roleToApply ?? 'none'}:${preferredConvId ?? ''}`;
      if (workspaceLoadRef.current && workspaceLoadRef.current.key === loadKey) {
        return workspaceLoadRef.current.promise;
      }

      const task = (async () => {
        setWorkspaceLoading(true);
        setAuthError(null);
        try {
          const me = isDemoMode
            ? await apiClient.getMe()
            : await apiClient.exchangeGoogleSession(roleToApply, false);
          setCurrentUser(me.user);
          setIsBootstrappedAdmin(me.is_bootstrapped_admin);
          setConfig(me.config);

          if (me.user.roles.staff) {
            setActiveView((prev) =>
              prev === 'faq-library' || prev === 'staff-inbox' ? prev : 'staff-inbox'
            );

            const [faqSettled, staffTicketSettled, usersSettled] = await Promise.allSettled([
              apiClient.listManagerFaqs(),
              apiClient.listStaffTickets('all'),
              apiClient.listUsers(),
            ]);

            const loadWarnings: string[] = [];
            const faqItems = faqSettled.status === 'fulfilled' ? faqSettled.value.items : [];
            if (faqSettled.status === 'rejected') loadWarnings.push('FAQs');

            const nextTickets =
              staffTicketSettled.status === 'fulfilled' ? staffTicketSettled.value.items : [];
            const nextMessages =
              staffTicketSettled.status === 'fulfilled' ? staffTicketSettled.value.messages : [];
            const nextEvents =
              staffTicketSettled.status === 'fulfilled' ? staffTicketSettled.value.events : [];
            if (staffTicketSettled.status === 'rejected') loadWarnings.push('staff inbox');

            if (usersSettled.status === 'fulfilled') {
              setUsers(usersSettled.value.items);
            } else {
              setUsers([me.user]);
              loadWarnings.push('user directory');
            }

            setFaqs(faqItems);
            setConversations([]);
            setTickets(nextTickets);
            setMessages(nextMessages);
            setTicketEvents(nextEvents);
            setExistingTicketIdsByConv({});
            setActiveConversationId(null);

            if (loadWarnings.length > 0) {
              setGlobalNotice(`Some workspace data could not be loaded (${loadWarnings.join(', ')}).`);
            }
          } else {
            setActiveView((prev) => (prev === 'staff-inbox' ? 'chat' : prev));

            const [faqSettled, convSettled, myTicketSettled] = await Promise.allSettled([
              apiClient.listPublishedFaqs(),
              apiClient.listConversations(),
              apiClient.listMyTickets(),
            ]);

            const loadWarnings: string[] = [];

            const faqItems = faqSettled.status === 'fulfilled' ? faqSettled.value.items : [];
            if (faqSettled.status === 'rejected') {
              loadWarnings.push('FAQs');
            }

            const convItems = convSettled.status === 'fulfilled' ? convSettled.value.items : [];
            if (convSettled.status === 'rejected') {
              loadWarnings.push('conversations');
            }

            const nextTickets =
              myTicketSettled.status === 'fulfilled' ? myTicketSettled.value.items : [];
            const nextMessages =
              myTicketSettled.status === 'fulfilled' ? myTicketSettled.value.messages : [];
            const nextEvents =
              myTicketSettled.status === 'fulfilled' ? myTicketSettled.value.events : [];
            if (myTicketSettled.status === 'rejected') {
              loadWarnings.push('tickets');
            }

            setFaqs(faqItems);
            setConversations(convItems);
            setUsers([me.user]);
            setTickets(nextTickets);
            setMessages(nextMessages);
            setTicketEvents(nextEvents);

            const nextConvTicketMap: Record<string, string | null> = {};
            for (const t of nextTickets) {
              nextConvTicketMap[t.conversation_id] = t.id;
            }
            setExistingTicketIdsByConv(nextConvTicketMap);

            if (loadWarnings.length > 0) {
              setGlobalNotice(`Some workspace data could not be loaded (${loadWarnings.join(', ')}).`);
            }

            const targetConvId =
              preferredConvId && convItems.some((c) => c.id === preferredConvId)
                ? preferredConvId
                : convItems[0]?.id ?? null;

            setActiveConversationId(targetConvId);
            if (targetConvId) {
              await hydrateConversationMessages(targetConvId);
            }
          }
        } catch (err) {
          const message =
            err instanceof ApiClientError
              ? `${err.message} (${err.code})`
              : 'Unable to load workspace from the server. Please sign in again.';
          setAuthError(message);
          if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
            setCurrentUser(null);
            clearDemoSession();
            clearGoogleSession();
            setDemoSessionActive(false);
            await signOut(auth).catch(() => undefined);
          }
        } finally {
          setWorkspaceLoading(false);
          if (workspaceLoadRef.current?.key === loadKey) {
            workspaceLoadRef.current = null;
          }
        }
      })();

      workspaceLoadRef.current = { key: loadKey, promise: task };
      return task;
    },
    [hydrateConversationMessages]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser && !getStoredDemoToken()) {
        setDemoSessionActive(false);
        setSessionExpired(false);
        await loadWorkspace(null, undefined, false);
        setAuthReady(true);
        return;
      }

      if (getStoredDemoToken()) {
        setDemoSessionActive(true);
        setSessionExpired(false);
        await loadWorkspace(null, undefined, true);
        setAuthReady(true);
        return;
      }

      setDemoSessionActive(false);
      setCurrentUser(null);
      setIsBootstrappedAdmin(false);
      setFaqs([]);
      setConversations([]);
      setMessages([]);
      setTickets([]);
      setTicketEvents([]);
      setExistingTicketIdsByConv({});
      setUsers([]);
      setActiveConversationId(null);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!currentUser) {
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
        inactivityTimerRef.current = null;
      }
      return;
    }

    const resetTimer = () => {
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
      }
      inactivityTimerRef.current = setTimeout(async () => {
        setSessionExpired(true);
        clearDemoSession();
        clearGoogleSession();
        setDemoSessionActive(false);
        setCurrentUser(null);
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem(LOGIN_ROLE_STORAGE_KEY);
        }
        await signOut(auth).catch(() => undefined);
      }, INACTIVITY_TIMEOUT_MS);
    };

    const events: (keyof WindowEventMap)[] = ['mousemove', 'keydown', 'click', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
      }
    };
  }, [currentUser]);

  const handleDemoLogin = async (
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      setAuthError(null);
      setSessionExpired(false);
      const res = await apiClient.demoLogin(email, password);
      if (typeof window !== 'undefined') {
        sessionStorage.setItem(
          LOGIN_ROLE_STORAGE_KEY,
          res.user.roles.staff ? 'staff' : 'user'
        );
      }
      if (auth.currentUser) {
        await signOut(auth).catch(() => undefined);
      }
      setDemoSessionActive(true);
      await loadWorkspace(null, res.user.roles.staff ? 'staff' : 'user', true);
      return { ok: true };
    } catch (err) {
      clearDemoSession();
      setDemoSessionActive(false);
      return {
        ok: false,
        error:
          err instanceof ApiClientError
            ? err.message
            : 'Unable to sign in with demo credentials.',
      };
    }
  };

  const handleSignOut = async () => {
    setSessionExpired(false);
    setAuthError(null);
    setGlobalNotice(null);
    setActiveView('chat');
    clearDemoSession();
    clearGoogleSession();
    setDemoSessionActive(false);
    setCurrentUser(null);
    setFaqs([]);
    setConversations([]);
    setMessages([]);
    setTickets([]);
    setTicketEvents([]);
    setExistingTicketIdsByConv({});
    setUsers([]);
    setActiveConversationId(null);
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem(LOGIN_ROLE_STORAGE_KEY);
    }
    await signOut(auth).catch(() => undefined);
  };

  const handleResetBackend = async () => {
    try {
      setGlobalNotice(null);
      await apiClient.resetBackend();
      await loadWorkspace(null);
      setGlobalNotice('Backend reset complete. All prior FAQs, conversations, and tickets were cleared.');
    } catch (err) {
      setGlobalNotice(
        err instanceof ApiClientError ? err.message : 'Could not reset backend data.'
      );
    }
  };

  const handleSelectConversation = async (convId: string) => {
    setChatError(null);
    setActiveConversationId(convId);
    await hydrateConversationMessages(convId);
  };

  const handleNewConversation = () => {
    setChatError(null);
    setActiveConversationId(null);
  };

  const handleSendMessage = async (
    text: string,
    requestId: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!currentUser || isSending) {
      return { ok: false, error: 'Please wait for the current request to finish.' };
    }
    setIsSending(true);
    setChatError(null);

    try {
      let targetConvId = activeConversationId;
      if (
        !targetConvId ||
        !conversations.some((c) => c.id === targetConvId && c.user_id === currentUser.id)
      ) {
        const created = await apiClient.createConversation(truncateText(text, 48));
        targetConvId = created.conversation.id;
        setConversations((prev) => [created.conversation, ...prev]);
        setActiveConversationId(targetConvId);
      }

      const res = await apiClient.sendMessage(targetConvId, text, requestId);
      setMessages((prev) => mergeById(prev, [res.user_message, res.message]));
      if (res.conversation) {
        setConversations((prev) => mergeById(prev, [res.conversation!]));
      }
      if (res.existing_ticket_id !== undefined) {
        setExistingTicketIdsByConv((prev) => ({
          ...prev,
          [targetConvId!]: res.existing_ticket_id ?? null,
        }));
      }
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Something went wrong on our side. Please try again.';
      setChatError(msg);
      return { ok: false, error: msg };
    } finally {
      setIsSending(false);
    }
  };

  const handleCreateTicket = async (
    conversationId: string,
    triggerMessageId: string,
    userNote: string
  ): Promise<{ ok: boolean; ticket?: Ticket; error?: string }> => {
    try {
      const res = await apiClient.createTicket(conversationId, triggerMessageId, userNote);
      setTickets((prev) => mergeById(prev, [res.ticket]));
      setExistingTicketIdsByConv((prev) => ({
        ...prev,
        [conversationId]: res.ticket.id,
      }));
      if (res.event) {
        setTicketEvents((prev) => mergeById(prev, [res.event!]));
      }
      return { ok: true, ticket: res.ticket };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof ApiClientError
            ? err.message
            : 'Something went wrong on our side. Your message is saved. Please try again.',
      };
    }
  };

  const handleRefreshTickets = async () => {
    if (!currentUser) return;
    try {
      if (currentUser.roles.staff) {
        const staffRes = await apiClient.listStaffTickets('all');
        setTickets(staffRes.items);
        setMessages((prev) => mergeById(prev, staffRes.messages));
        setTicketEvents((prev) => mergeById(prev, staffRes.events));
      } else {
        const myRes = await apiClient.listMyTickets();
        setTickets(myRes.items);
        setMessages((prev) => mergeById(prev, myRes.messages));
        setTicketEvents((prev) => mergeById(prev, myRes.events));
      }
    } catch {
      // Keep current list on transient refresh error
    }
  };

  const handleAssignTicket = async (
    ticketId: string,
    assigneeId: string,
    expectedVersion?: number
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await apiClient.assignStaffTicket(ticketId, assigneeId, expectedVersion);
      setTickets((prev) => mergeById(prev, [res.ticket]));
      setTicketEvents((prev) => mergeById(prev, res.events));
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await handleRefreshTickets();
      }
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not assign ticket.',
      };
    }
  };

  const handleUpdateTicketStatus = async (
    ticketId: string,
    nextStatus: TicketStatus,
    resolutionNote: string,
    expectedVersion?: number
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await apiClient.updateStaffTicketStatus(
        ticketId,
        nextStatus,
        resolutionNote,
        expectedVersion
      );
      setTickets((prev) => mergeById(prev, [res.ticket]));
      setTicketEvents((prev) => mergeById(prev, res.events));
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await handleRefreshTickets();
      }
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not update ticket status.',
      };
    }
  };

  const handleCreateFaq = async (input: {
    question: string;
    answer: string;
    source_url: string | null;
    category: string;
    published?: boolean;
  }): Promise<{ ok: boolean; error?: string; faq?: FAQ }> => {
    try {
      const res = await apiClient.createFaq(input);
      setFaqs((prev) => [res.faq, ...prev]);
      return { ok: true, faq: res.faq };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not create FAQ.',
      };
    }
  };

  const handleBulkUploadFaqs = async (
    items: BulkFaqUploadItem[],
    publish: boolean
  ): Promise<{ ok: boolean; count?: number; error?: string }> => {
    try {
      const res = await apiClient.bulkUploadFaqs(items, publish);
      setFaqs((prev) => [...res.items, ...prev]);
      return { ok: true, count: res.count };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not upload FAQs.',
      };
    }
  };

  const handleUpdateFaq = async (
    faqId: string,
    input: {
      question: string;
      answer: string;
      source_url: string | null;
      category: string;
    }
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await apiClient.updateFaq(faqId, input);
      setFaqs((prev) => prev.map((f) => (f.id === faqId ? res.faq : f)));
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not update FAQ.',
      };
    }
  };

  const handleTogglePublish = async (
    faqId: string,
    publish: boolean
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await apiClient.togglePublishFaq(faqId, publish);
      setFaqs((prev) => prev.map((f) => (f.id === faqId ? res.faq : f)));
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not update FAQ status.',
      };
    }
  };

  const handleDeleteFaq = async (faqId: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      await apiClient.deleteFaq(faqId);
      setFaqs((prev) => prev.filter((f) => f.id !== faqId));
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof ApiClientError ? err.message : 'Could not delete FAQ.',
      };
    }
  };

  const handleUpdateConfig = async (patch: Partial<MatcherConfig>) => {
    try {
      const res = await apiClient.updateConfig(patch);
      setConfig(res.config);
    } catch (err) {
      setGlobalNotice(
        err instanceof ApiClientError ? err.message : 'Could not update configuration.'
      );
    }
  };

  if (!authReady || ((firebaseUser || demoSessionActive) && !currentUser && workspaceLoading)) {
    return (
      <div className="min-h-screen campus-atmosphere text-[#172033] dark:text-[#F1F5F9] flex items-center justify-center p-6">
        <div className="glass-panel rounded-2xl px-8 py-6 flex items-center gap-3">
          <Loader2 className="w-5 h-5 animate-spin text-[#2457C5]" aria-hidden="true" />
          <span className="text-sm font-medium">Loading Campus Support workspace...</span>
        </div>
      </div>
    );
  }

  if ((!firebaseUser && !demoSessionActive) || !currentUser) {
    return (
      <SignInView
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        sessionExpiredNotice={sessionExpired}
        authError={authError}
        hasFirebaseSession={Boolean(firebaseUser)}
        onRetryWorkspace={(role) => loadWorkspace(null, role, false)}
        onDemoLogin={handleDemoLogin}
      />
    );
  }

  const isStaff = currentUser.roles.staff;
  const openInboxCount = tickets.filter((t) => t.status === 'open').length;
  const isOffline = browserOffline || config.simulateOffline;
  const effectiveView: AppView = isStaff
    ? activeView === 'faq-library' || activeView === 'staff-inbox'
      ? activeView
      : 'staff-inbox'
    : activeView === 'staff-inbox'
    ? 'chat'
    : activeView;

  return (
    <div className="min-h-screen campus-atmosphere text-[#172033] dark:text-[#F1F5F9] flex flex-col">
      <TopNav
        currentUser={currentUser}
        isBootstrappedAdmin={isBootstrappedAdmin}
        activeView={effectiveView}
        onNavigate={(view) => {
          setGlobalNotice(null);
          if (isStaff && (view === 'chat' || view === 'my-tickets')) return;
          if (!isStaff && view === 'staff-inbox') return;
          if (view === 'my-tickets') {
            setSelectedMyTicketId(null);
          }
          setActiveView(view);
        }}
        onResetBackend={isBootstrappedAdmin ? handleResetBackend : undefined}
        onSignOut={handleSignOut}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        openInboxCount={openInboxCount}
      />

      {isOffline && (
        <div
          role="alert"
          className="bg-[#B42332] text-white px-4 py-2 text-xs sm:text-sm font-medium flex items-center justify-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            Connection lost. You appear to be offline — please reconnect before sending messages or updating tickets.
          </span>
        </div>
      )}

      {globalNotice && (
        <div
          role="alert"
          className="bg-[#A85D00]/12 border-b border-[#A85D00]/30 text-[#A85D00] dark:text-[#E08A1E] px-4 py-2 text-xs sm:text-sm font-medium flex items-center justify-center gap-3"
        >
          <span>{globalNotice}</span>
          <button
            type="button"
            onClick={() => setGlobalNotice(null)}
            className="underline font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1">
        {effectiveView === 'chat' && !isStaff && (
          <ChatView
            currentUser={currentUser}
            conversations={conversations}
            activeConversationId={activeConversationId}
            existingTicketIdsByConv={existingTicketIdsByConv}
            messages={messages}
            faqs={faqs}
            tickets={tickets}
            config={config}
            isSending={isSending}
            chatError={chatError}
            onDismissChatError={() => setChatError(null)}
            onSelectConversation={handleSelectConversation}
            onNewConversation={handleNewConversation}
            onSendMessage={handleSendMessage}
            onCreateTicket={handleCreateTicket}
            onNavigateToTicket={(ticketId) => {
              setSelectedMyTicketId(ticketId);
              setActiveView('my-tickets');
            }}
            onChangeMode={(mode: AssistiveMode) => handleUpdateConfig({ mode })}
          />
        )}

        {effectiveView === 'faq-library' && (
          <FaqLibraryView
            currentUser={currentUser}
            faqs={faqs}
            messages={messages}
            users={users}
            onCreateFaq={handleCreateFaq}
            onBulkUploadFaqs={handleBulkUploadFaqs}
            onUpdateFaq={handleUpdateFaq}
            onTogglePublish={handleTogglePublish}
            onDeleteFaq={handleDeleteFaq}
          />
        )}

        {effectiveView === 'my-tickets' && !isStaff && (
          <MyTicketsView
            currentUser={currentUser}
            tickets={tickets}
            messages={messages}
            events={ticketEvents}
            users={users}
            selectedTicketId={selectedMyTicketId}
            onSelectTicket={setSelectedMyTicketId}
            onNavigateToChat={() => setActiveView('chat')}
          />
        )}

        {effectiveView === 'staff-inbox' && isStaff && (
          <StaffInboxView
            currentUser={currentUser}
            tickets={tickets}
            messages={messages}
            events={ticketEvents}
            users={users}
            onAssignTicket={handleAssignTicket}
            onUpdateTicketStatus={handleUpdateTicketStatus}
            onRefreshTickets={handleRefreshTickets}
          />
        )}
      </main>
    </div>
  );
}
