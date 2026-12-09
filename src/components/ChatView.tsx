import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  History,
  Info,
  Loader2,
  MessageSquarePlus,
  Send,
  Ticket as TicketIcon,
  X,
} from 'lucide-react';
import {
  AssistiveMode,
  Conversation,
  FAQ,
  MatcherConfig,
  Message,
  Ticket,
  User,
} from '../types/domain';
import { formatTimestamp, isValidHttpUrl, sanitizeDisplayText } from '../lib/utils';
import {
  CAMPUS_IMAGES,
  CampusLogoMark,
  CategorySymbol,
  IllustratedImage,
} from './BrandAssets';

interface ChatViewProps {
  currentUser: User;
  conversations: Conversation[];
  activeConversationId: string | null;
  existingTicketIdsByConv: Record<string, string | null>;
  messages: Message[];
  faqs: FAQ[];
  tickets: Ticket[];
  config: MatcherConfig;
  isSending: boolean;
  chatError: string | null;
  onDismissChatError: () => void;
  onSelectConversation: (convId: string) => void;
  onNewConversation: () => void;
  onSendMessage: (
    text: string,
    requestId: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onCreateTicket: (
    conversationId: string,
    triggerMessageId: string,
    userNote: string
  ) => Promise<{ ok: boolean; ticket?: Ticket; error?: string }>;
  onNavigateToTicket: (ticketId: string) => void;
  onChangeMode: (mode: AssistiveMode) => Promise<void>;
}

export const ChatView: React.FC<ChatViewProps> = ({
  currentUser,
  conversations,
  activeConversationId,
  existingTicketIdsByConv,
  messages,
  faqs,
  tickets,
  config,
  isSending,
  chatError,
  onDismissChatError,
  onSelectConversation,
  onNewConversation,
  onSendMessage,
  onCreateTicket,
  onNavigateToTicket,
  onChangeMode,
}) => {
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingRetryPayload, setPendingRetryPayload] = useState<{
    text: string;
    requestId: string;
  } | null>(null);
  const [modeUpdating, setModeUpdating] = useState(false);

  const [handoffMessageId, setHandoffMessageId] = useState<string | null>(null);
  const [handoffNote, setHandoffNote] = useState('');
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handoffFeedback, setHandoffFeedback] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const canConfigureMode = currentUser.roles.staff || currentUser.roles.faq_admin;
  const publishedFaqs = faqs.filter((f) => f.published);

  const userConversations = conversations
    .filter((c) => c.user_id === currentUser.id)
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());

  const activeConversation = userConversations.find((c) => c.id === activeConversationId) ?? null;

  const threadMessages = activeConversation
    ? messages
        .filter((m) => m.conversation_id === activeConversation.id)
        .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    : [];

  // UNIQUE(conversation_id): detect any existing ticket for this conversation (open, assigned, or resolved)
  const existingTicketObj = activeConversation
    ? tickets.find((t) => t.conversation_id === activeConversation.id) ?? null
    : null;
  const existingTicketId = activeConversation
    ? existingTicketObj?.id ?? existingTicketIdsByConv[activeConversation.id] ?? null
    : null;
  const existingTicketRef = existingTicketObj?.reference ?? existingTicketId;

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threadMessages.length, isSending]);

  const sendQuestion = async (rawText: string, existingRequestId?: string) => {
    if (isSending) return;
    const trimmed = rawText.trim();
    if (!trimmed) {
      setInputError('Please type a question (up to 500 characters).');
      return;
    }
    if (trimmed.length > 500) {
      setInputError('Questions must be 500 characters or fewer.');
      return;
    }
    setInputError(null);
    onDismissChatError();
    const requestId =
      existingRequestId && pendingRetryPayload?.text === trimmed
        ? existingRequestId
        : typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    setPendingRetryPayload({ text: trimmed, requestId });
    const res = await onSendMessage(trimmed, requestId);
    if (res.ok) {
      setInput('');
      setPendingRetryPayload(null);
    } else {
      setInput(trimmed);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendQuestion(input, pendingRetryPayload?.requestId);
  };

  const handleTriggerHandoff = async (triggerMsgId: string) => {
    if (!activeConversation || handoffSubmitting) return;
    if (handoffNote.length > 500) {
      setHandoffError('Optional note must be 500 characters or fewer.');
      return;
    }
    setHandoffSubmitting(true);
    setHandoffError(null);
    const result = await onCreateTicket(activeConversation.id, triggerMsgId, handoffNote.trim());
    setHandoffSubmitting(false);
    if (!result.ok) {
      setHandoffError(
        result.error ?? 'Something went wrong on our side. Your message is saved. Please try again.'
      );
      return;
    }
    setHandoffMessageId(null);
    setHandoffNote('');
    if (result.ticket) {
      setHandoffFeedback(
        `Your question has been sent to staff. Ticket reference: ${result.ticket.reference}.`
      );
    }
  };

  // Exact Gap Plan Section 8 required disclosure wording (verbatim)
  const modeNoticeText =
    config.mode === 'mock'
      ? 'Assistive mode: MOCK. Answers are matched from approved FAQs by keyword scoring. No external AI service is used. Please do not share passwords or personal ID numbers.'
      : 'Assistive mode: API phrasing. Answers rephrase approved campus FAQs using server-side Gemini; always check the source shown. Please do not share passwords or personal ID numbers.';

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex flex-col gap-4">
      {/* Persistent Chat Disclosure (FE-3, Section 8) — visible without scrolling at 360px */}
      <div
        role="region"
        aria-label="Assistive mode disclosure"
        className="glass-panel rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <Info
            className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF] shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="text-xs sm:text-sm text-[#172033] dark:text-[#F1F5F9] leading-snug">
            {modeNoticeText}
          </p>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          {canConfigureMode ? (
            <div
              role="group"
              aria-label="Assistive mode"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047]"
            >
              <button
                type="button"
                disabled={modeUpdating}
                onClick={async () => {
                  setModeUpdating(true);
                  await onChangeMode('mock');
                  setModeUpdating(false);
                }}
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  config.mode === 'mock'
                    ? 'bg-white dark:bg-[#162033] text-[#2457C5] dark:text-[#6094FF] shadow-xs'
                    : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                }`}
              >
                MOCK (Default)
              </button>
              <button
                type="button"
                disabled={modeUpdating}
                onClick={async () => {
                  setModeUpdating(true);
                  await onChangeMode('api');
                  setModeUpdating(false);
                }}
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  config.mode === 'api'
                    ? 'bg-white dark:bg-[#162033] text-[#2457C5] dark:text-[#6094FF] shadow-xs'
                    : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                }`}
              >
                API phrasing
              </button>
            </div>
          ) : (
            <div className="px-2.5 py-1 rounded-lg bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047] text-xs font-medium text-[#2457C5] dark:text-[#6094FF] whitespace-nowrap">
              {config.mode === 'mock' ? 'Assistive mode: MOCK' : 'Assistive mode: API'}
            </div>
          )}

          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="lg:hidden min-h-[38px] px-3 py-1.5 rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-xs font-medium text-[#172033] dark:text-[#F1F5F9] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <History className="w-3.5 h-3.5" aria-hidden="true" />
            <span>History ({userConversations.length})</span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Conversation History Sidebar (Desktop) */}
        <aside
          aria-label="Past conversations"
          className="hidden lg:flex lg:col-span-3 glass-panel rounded-2xl p-4 flex-col h-[calc(100vh-14.5rem)] min-h-[500px]"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#DCE2EC] dark:border-[#243047]">
            <h2 className="font-display text-sm font-semibold text-[#172033] dark:text-[#F1F5F9]">
              Your conversations
            </h2>
            <button
              type="button"
              onClick={() => {
                setHandoffMessageId(null);
                setHandoffFeedback(null);
                onNewConversation();
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#2457C5] hover:bg-[#1D4295] text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New chat</span>
            </button>
          </div>

          <div className="mt-3 flex-1 overflow-y-auto space-y-1.5 pr-1">
            {userConversations.length === 0 ? (
              <div className="py-8 px-3 text-center text-xs text-[#5B6475] dark:text-[#94A3B8]">
                No past conversations yet. Start by asking a campus question.
              </div>
            ) : (
              userConversations.map((conv) => {
                const isSelected = activeConversation?.id === conv.id;
                const convTicket = tickets.find((t) => t.conversation_id === conv.id);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => {
                      setHandoffMessageId(null);
                      setHandoffFeedback(null);
                      onSelectConversation(conv.id);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors ${
                      isSelected
                        ? 'bg-[#EAF1FF] dark:bg-[#172542] border-[#2457C5]/40 text-[#172033] dark:text-[#F1F5F9]'
                        : 'bg-transparent border-transparent hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B] text-[#172033] dark:text-[#F1F5F9]'
                    }`}
                  >
                    <p className="text-sm font-medium truncate">{conv.title}</p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8]">
                      <span className="font-mono-tabular">{formatTimestamp(conv.updated_at)}</span>
                      {convTicket && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular text-[#2457C5] dark:text-[#6094FF]">
                            {convTicket.reference}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Active Chat Panel */}
        <section
          aria-label="Chat conversation"
          className="lg:col-span-9 glass-panel rounded-2xl flex flex-col h-[calc(100vh-14.5rem)] min-h-[500px] overflow-hidden"
        >
          {/* Chat Panel Header */}
          <div className="px-4 sm:px-6 py-3.5 border-b border-[#DCE2EC] dark:border-[#243047] bg-white/60 dark:bg-[#111827]/60 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-display text-base font-semibold text-[#172033] dark:text-[#F1F5F9] truncate">
                {activeConversation ? activeConversation.title : 'New conversation'}
              </h1>
              <p className="text-xs text-[#5B6475] dark:text-[#94A3B8]">
                {activeConversation
                  ? `Signed in as ${currentUser.display_name}`
                  : 'Ask a question from the approved campus FAQ library'}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {existingTicketId && (
                <button
                  type="button"
                  onClick={() => onNavigateToTicket(existingTicketId)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#2457C5]/30 bg-[#EAF1FF] dark:bg-[#172542] text-xs font-medium text-[#2457C5] dark:text-[#6094FF] inline-flex items-center gap-1.5 whitespace-nowrap hover:border-[#2457C5] transition-colors"
                >
                  <TicketIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>View ticket {existingTicketRef}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setHandoffMessageId(null);
                  setHandoffFeedback(null);
                  onNewConversation();
                }}
                className="lg:hidden min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2457C5] text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>New</span>
              </button>
            </div>
          </div>

          {handoffFeedback && (
            <div
              role="status"
              className="mx-4 sm:mx-6 mt-3 rounded-xl border border-[#16856B]/30 bg-[#16856B]/10 px-4 py-2.5 flex items-center justify-between gap-3 text-sm text-[#16856B] dark:text-[#22A788]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{handoffFeedback}</span>
              </div>
              {existingTicketId && (
                <button
                  type="button"
                  onClick={() => onNavigateToTicket(existingTicketId)}
                  className="text-xs font-semibold underline underline-offset-2 whitespace-nowrap"
                >
                  View ticket
                </button>
              )}
            </div>
          )}

          {chatError && (
            <div
              role="alert"
              className="mx-4 sm:mx-6 mt-3 rounded-xl border border-[#B42332]/40 bg-[#B42332]/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-sm text-[#B42332] dark:text-[#E54857]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{chatError}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {pendingRetryPayload && (
                  <button
                    type="button"
                    disabled={isSending}
                    onClick={() =>
                      sendQuestion(pendingRetryPayload.text, pendingRetryPayload.requestId)
                    }
                    className="px-3 py-1 rounded-lg bg-[#B42332] text-white text-xs font-semibold hover:opacity-90"
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismissChatError}
                  aria-label="Dismiss chat error"
                  className="p-1 rounded hover:bg-black/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Message Thread */}
          <div
            aria-live="polite"
            aria-relevant="additions"
            className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4"
          >
            {threadMessages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center max-w-2xl mx-auto py-4">
                <div className="w-full rounded-2xl overflow-hidden border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#111827] shadow-sm mb-5">
                  <div className="relative h-36 sm:h-44 overflow-hidden">
                    <IllustratedImage
                      src={CAMPUS_IMAGES.welcomeBanner}
                      alt="Illustration of a sunlit university campus courtyard and library"
                      className="w-full h-full object-cover"
                      fallbackTitle="Campus Support Assistant"
                    />
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-gradient-to-t from-[#172033]/85 via-[#172033]/30 to-transparent"
                    />
                    <div className="absolute bottom-3.5 left-4 right-4 flex items-center gap-3">
                      <IllustratedImage
                        src={CAMPUS_IMAGES.assistantEmblem}
                        alt="Campus Support shield emblem"
                        className="w-11 h-11 rounded-xl object-cover border border-white/40 shadow-md shrink-0"
                        fallbackTitle="FAQ"
                      />
                      <div className="text-white min-w-0">
                        <h2 className="font-display text-lg sm:text-xl font-bold leading-tight">
                          Ask a campus question
                        </h2>
                        <p className="text-xs text-white/85 line-clamp-1">
                          Verified answers from approved campus FAQs with source citations
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {publishedFaqs.length > 0 ? (
                  <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                    {publishedFaqs.slice(0, 4).map((faq) => (
                      <button
                        key={faq.id}
                        type="button"
                        disabled={isSending}
                        onClick={() => sendQuestion(faq.question)}
                        className="min-h-[52px] px-3.5 py-2.5 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white/95 dark:bg-[#162033] hover:border-[#2457C5] disabled:opacity-60 hover:-translate-y-0.5 text-xs sm:text-sm text-[#172033] dark:text-[#F1F5F9] transition-all flex items-center justify-between gap-2.5 shadow-2xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <CategorySymbol category={faq.category} size="sm" />
                          <span className="line-clamp-2">{faq.question}</span>
                        </div>
                        <ArrowUpRight className="w-3.5 h-3.5 text-[#5B6475] shrink-0" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="w-full rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white/80 dark:bg-[#111827]/80 px-4 py-3 text-xs sm:text-sm text-[#5B6475] dark:text-[#94A3B8] text-center">
                    {canConfigureMode
                      ? 'No FAQs are published yet. Visit FAQ Library to upload or create and publish FAQs.'
                      : 'No FAQs are published yet. You can still ask a question below or send an enquiry to Help Desk Staff.'}
                  </div>
                )}
              </div>
            ) : (
              threadMessages.map((msg) => {
                const isUser = msg.role === 'user';
                const isAssistant = msg.role === 'assistant' || msg.role === 'bot';
                // Strictly derive answer/unresolved rendering from structured API fields (FE-1)
                const isAnswered =
                  isAssistant &&
                  (msg.answer_status === 'answered' || msg.kind === 'answer') &&
                  Boolean(msg.faq_id);
                const isUnresolved = isAssistant && !isAnswered;

                const currentFaq = msg.faq_id
                  ? faqs.find((f) => f.id === msg.faq_id) ?? null
                  : null;
                const faqUnpublishedLater =
                  isAnswered &&
                  Boolean(msg.faq_id) &&
                  (currentFaq ? !currentFaq.published : false);

                const isShowingHandoffBox = handoffMessageId === msg.id;

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] sm:max-w-[78%] rounded-2xl px-4 py-3.5 border ${
                        isUser
                          ? 'bg-white dark:bg-[#162033] border-[#DCE2EC] dark:border-[#243047] text-[#172033] dark:text-[#F1F5F9]'
                          : 'bg-[#EAF1FF] dark:bg-[#172542] border-[#2457C5]/20 dark:border-[#3B6FE0]/30 text-[#172033] dark:text-[#F1F5F9]'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1.5">
                        {!isUser ? (
                          <CampusLogoMark className="w-4 h-4 shrink-0" />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="w-4 h-4 rounded-full bg-[#2457C5] text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0"
                          >
                            {currentUser.display_name.charAt(0)}
                          </span>
                        )}
                        <span className="font-semibold text-[#172033] dark:text-[#F1F5F9]">
                          {isUser ? 'You' : 'Automated FAQ Assistant'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{formatTimestamp(msg.created_at)}</span>
                        {isAssistant && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{config.mode === 'mock' ? 'MOCK' : 'API'}</span>
                          </>
                        )}
                      </div>

                      {msg.phrasing_fallback_notice && (
                        <div className="mb-2.5 rounded-lg bg-white/80 dark:bg-[#0B1120]/60 border border-[#A85D00]/30 px-3 py-2 text-xs text-[#A85D00] dark:text-[#E08A1E] flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                          <span>
                            The assistant could not phrase the answer, so here is the approved FAQ text instead.
                          </span>
                        </div>
                      )}

                      <p className="text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                        {sanitizeDisplayText(msg.body)}
                      </p>

                      {/* Source card rendered strictly when answer_status === 'answered' + faq_id present (FE-1) */}
                      {isAnswered && msg.faq_id && (
                        <div className="mt-3 pt-3 border-t border-[#2457C5]/20 dark:border-[#3B6FE0]/30">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1.5">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#2457C5] dark:text-[#6094FF]">
                              {currentFaq && <CategorySymbol category={currentFaq.category} size="sm" />}
                              <span>Source FAQ</span>
                            </span>
                            <span className="font-mono-tabular">{msg.faq_id}</span>
                          </div>

                          <p className="text-sm font-medium text-[#172033] dark:text-[#F1F5F9]">
                            {msg.faq_question_snapshot ?? currentFaq?.question ?? 'Approved FAQ'}
                          </p>

                          <div className="mt-1.5 flex flex-wrap items-center gap-3">
                            {msg.faq_source_url_snapshot &&
                            isValidHttpUrl(msg.faq_source_url_snapshot) ? (
                              <a
                                href={msg.faq_source_url_snapshot}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#2457C5] dark:text-[#6094FF] hover:underline"
                              >
                                <span>Open official source</span>
                                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="text-xs text-[#5B6475] dark:text-[#94A3B8]">
                                Reference {msg.faq_id}
                              </span>
                            )}

                            {faqUnpublishedLater && (
                              <span className="text-xs font-medium text-[#A85D00] dark:text-[#E08A1E]">
                                FAQ no longer published
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Unresolved handoff button (FE-2) — NO source card shown */}
                      {isUnresolved && (
                        <div className="mt-3 pt-3 border-t border-[#2457C5]/20 dark:border-[#3B6FE0]/30">
                          {existingTicketId ? (
                            <button
                              type="button"
                              onClick={() => onNavigateToTicket(existingTicketId)}
                              className="min-h-[44px] px-4 py-2 rounded-xl bg-white dark:bg-[#0B1120] border border-[#16856B]/40 text-xs sm:text-sm font-medium text-[#16856B] dark:text-[#22A788] inline-flex items-center gap-2 hover:border-[#16856B]"
                            >
                              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                              <span>Already sent - view ticket ({existingTicketRef})</span>
                            </button>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={handoffSubmitting}
                                onClick={() => {
                                  setHandoffMessageId(msg.id);
                                  setHandoffError(null);
                                }}
                                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center gap-2"
                              >
                                <TicketIcon className="w-4 h-4" aria-hidden="true" />
                                <span>Send to staff</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Optional Note & Confirm Handoff Box */}
                      {isShowingHandoffBox && !existingTicketId && (
                        <div className="mt-3 p-3.5 rounded-xl bg-white dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047] space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`note-${msg.id}`}
                              className="text-xs font-semibold text-[#172033] dark:text-[#F1F5F9]"
                            >
                              Optional note for help-desk staff
                            </label>
                            <span className="font-mono-tabular text-xs text-[#5B6475] dark:text-[#94A3B8]">
                              {handoffNote.length} / 500
                            </span>
                          </div>
                          <textarea
                            id={`note-${msg.id}`}
                            rows={2}
                            maxLength={500}
                            value={handoffNote}
                            onChange={(e) => setHandoffNote(e.target.value)}
                            placeholder="Add any extra context (staff will also see this chat transcript)..."
                            className="w-full px-3 py-2 rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#111827] text-sm text-[#172033] dark:text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                          />
                          {handoffError && (
                            <p role="alert" className="text-xs text-[#B42332] dark:text-[#E54857]">
                              {handoffError}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={handoffSubmitting}
                              onClick={() => {
                                setHandoffMessageId(null);
                                setHandoffError(null);
                              }}
                              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[#DCE2EC] dark:border-[#243047] text-xs font-medium text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={handoffSubmitting}
                              onClick={() => handleTriggerHandoff(msg.id)}
                              className="min-h-[40px] px-4 py-1.5 rounded-lg bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              {handoffSubmitting && (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                              )}
                              <span>
                                {handoffSubmitting ? 'Sending to staff...' : 'Create ticket'}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {isSending && (
              <div className="flex items-start">
                <div className="rounded-2xl px-4 py-3 bg-[#EAF1FF] dark:bg-[#172542] border border-[#2457C5]/20 text-sm text-[#172033] dark:text-[#F1F5F9] inline-flex items-center gap-2.5">
                  <Loader2
                    className="w-4 h-4 animate-spin text-[#2457C5] dark:text-[#6094FF]"
                    aria-hidden="true"
                  />
                  <span>Checking approved FAQs...</span>
                </div>
              </div>
            )}

            <div ref={threadEndRef} />
          </div>

          {/* Message Input Bar */}
          <form
            onSubmit={handleSubmit}
            className="p-4 sm:px-6 border-t border-[#DCE2EC] dark:border-[#243047] bg-white/80 dark:bg-[#111827]/80"
          >
            {inputError && (
              <p role="alert" className="mb-2 text-xs font-medium text-[#B42332] dark:text-[#E54857]">
                {inputError}
              </p>
            )}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="chat-question-input"
                    className="text-xs font-medium text-[#5B6475] dark:text-[#94A3B8]"
                  >
                    Ask a question
                  </label>
                  <span
                    className={`font-mono-tabular text-xs ${
                      input.length > 500
                        ? 'text-[#B42332] dark:text-[#E54857] font-semibold'
                        : 'text-[#5B6475] dark:text-[#94A3B8]'
                    }`}
                  >
                    {input.length} / 500
                  </span>
                </div>
                <textarea
                  id="chat-question-input"
                  rows={2}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    if (inputError) setInputError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSubmit(e);
                    }
                  }}
                  placeholder="Type your campus question (e.g. What time do you open?)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm text-[#172033] dark:text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#2457C5] resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={isSending}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2457C5]"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>Send</span>
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Mobile Conversation History Drawer */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setHistoryOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-80 max-w-[85vw] bg-white dark:bg-[#111827] h-full p-4 flex flex-col border-r border-[#DCE2EC] dark:border-[#243047] z-10">
            <div className="flex items-center justify-between pb-3 border-b border-[#DCE2EC] dark:border-[#243047]">
              <h2 className="font-display text-base font-semibold">Your conversations</h2>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                aria-label="Close history"
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-3 flex-1 overflow-y-auto space-y-1.5">
              {userConversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    onSelectConversation(conv.id);
                    setHistoryOpen(false);
                  }}
                  className={`w-full text-left px-3 py-3 rounded-xl border ${
                    activeConversation?.id === conv.id
                      ? 'bg-[#EAF1FF] dark:bg-[#172542] border-[#2457C5]/40'
                      : 'border-transparent hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B]'
                  }`}
                >
                  <p className="text-sm font-medium truncate">{conv.title}</p>
                  <p className="font-mono-tabular text-xs text-[#5B6475] dark:text-[#94A3B8] mt-0.5">
                    {formatTimestamp(conv.updated_at)}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
