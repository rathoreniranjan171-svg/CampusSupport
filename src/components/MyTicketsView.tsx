import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  MessageSquare,
  ShieldAlert,
  Ticket as TicketIcon,
} from 'lucide-react';
import { Message, Ticket, TicketEvent, User } from '../types/domain';
import {
  formatTimestamp,
  getTicketStatusLabel,
  sanitizeDisplayText,
  truncateText,
} from '../lib/utils';
import { CAMPUS_IMAGES, IllustratedImage } from './BrandAssets';

interface MyTicketsViewProps {
  currentUser: User;
  tickets: Ticket[];
  messages: Message[];
  events: TicketEvent[];
  users: User[];
  selectedTicketId: string | null;
  onSelectTicket: (ticketId: string | null) => void;
  onNavigateToChat: () => void;
}

export const MyTicketsView: React.FC<MyTicketsViewProps> = ({
  currentUser,
  tickets,
  messages,
  events,
  users,
  selectedTicketId,
  onSelectTicket,
  onNavigateToChat,
}) => {
  // Strictly filter to signed-in user's tickets, newest first
  const myTickets = tickets
    .filter((t) => t.created_by === currentUser.id)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const requestedTicket = selectedTicketId
    ? myTickets.find((t) => t.id === selectedTicketId) ?? null
    : null;
  const isForbiddenAttempt =
    Boolean(selectedTicketId) && requestedTicket === null;

  const activeTicket =
    !isForbiddenAttempt && requestedTicket
      ? requestedTicket
      : myTickets[0] ?? null;

  // Locate either explicit trigger_message_id OR last unresolved assistant question's user turn
  const getUnresolvedMessageId = (ticket: Ticket): string | null => {
    if (ticket.trigger_message_id) return ticket.trigger_message_id;
    const convMsgs = messages
      .filter((m) => m.conversation_id === ticket.conversation_id)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const lastUnresolved = convMsgs.find(
      (m) =>
        (m.role === 'assistant' || m.role === 'bot') &&
        (m.answer_status === 'unresolved' || m.kind === 'fallback' || !m.faq_id)
    );
    return lastUnresolved?.id ?? null;
  };

  const getTicketSummary = (ticket: Ticket): string => {
    const convMsgs = messages
      .filter((m) => m.conversation_id === ticket.conversation_id)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    const unresolvedId = getUnresolvedMessageId(ticket);
    if (unresolvedId) {
      const idx = convMsgs.findIndex((m) => m.id === unresolvedId);
      if (idx > 0 && convMsgs[idx - 1]?.role === 'user') {
        return convMsgs[idx - 1].body;
      }
      if (idx >= 0) return convMsgs[idx].body;
    }
    const lastUserMsg = [...convMsgs].reverse().find((m) => m.role === 'user');
    return lastUserMsg ? lastUserMsg.body : 'Unresolved campus enquiry';
  };

  const getStatusStyle = (status: Ticket['status']) => {
    switch (status) {
      case 'open':
        return 'text-[#A85D00] dark:text-[#E08A1E]';
      case 'assigned':
      case 'in_progress':
        return 'text-[#2457C5] dark:text-[#6094FF]';
      case 'resolved':
        return 'text-[#16856B] dark:text-[#22A788]';
    }
  };

  const getLatestStaffNote = (ticket: Ticket): string | null => {
    if (ticket.resolution_note) return ticket.resolution_note;
    const staffEv = events
      .filter((ev) => ev.ticket_id === ticket.id && ev.event_type !== 'created' && ev.note)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
    return staffEv?.note ?? null;
  };

  if (isForbiddenAttempt) {
    return (
      <div className="max-w-[1000px] mx-auto px-4 sm:px-6 py-12">
        <div className="glass-panel rounded-2xl p-8 text-center">
          <ShieldAlert
            className="w-10 h-10 text-[#B42332] dark:text-[#E54857] mx-auto mb-3"
            aria-hidden="true"
          />
          <h1 className="font-display text-xl font-bold text-[#172033] dark:text-[#F1F5F9] mb-2">
            Ticket not accessible
          </h1>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mb-5">
            You do not have access to this ticket record. Only the ticket owner or help-desk staff can open it.
          </p>
          <button
            type="button"
            onClick={() => onSelectTicket(myTickets[0]?.id ?? null)}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2457C5] text-white text-sm font-semibold"
          >
            Return to My Tickets
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="glass-panel rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-8 p-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-[#2457C5] dark:text-[#6094FF] mb-1">
              Signed in as {currentUser.display_name}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#172033] dark:text-[#F1F5F9]">
              My Tickets
            </h1>
            <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mt-1">
              Track unresolved questions sent to help-desk staff. Staff will reply when available.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateToChat}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-sm font-medium text-[#172033] dark:text-[#F1F5F9] hover:border-[#2457C5] inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
          >
            <MessageSquare className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF]" aria-hidden="true" />
            <span>Back to Chat</span>
          </button>
        </div>
        <div className="lg:col-span-4 relative min-h-[120px]">
          <IllustratedImage
            src={CAMPUS_IMAGES.staffDesk}
            alt="Illustration of campus help-desk staff assisting students"
            className="w-full h-full object-cover"
            fallbackTitle="Help-Desk Support"
          />
        </div>
      </div>

      {/* Empty State (FE-5) */}
      {myTickets.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center max-w-xl mx-auto">
          <TicketIcon
            className="w-9 h-9 text-[#5B6475] dark:text-[#94A3B8] mx-auto mb-3"
            aria-hidden="true"
          />
          <h2 className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1.5">
            You have no tickets yet
          </h2>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mb-5">
            If the chatbot cannot answer a question, you can send it to staff.
          </p>
          <button
            type="button"
            onClick={onNavigateToChat}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-sm font-semibold transition-colors"
          >
            Go to Chat
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Ticket List */}
          <div className="lg:col-span-5 space-y-2.5">
            {myTickets.map((ticket) => {
              const isSelected = activeTicket?.id === ticket.id;
              const summary = truncateText(getTicketSummary(ticket), 90);
              return (
                <button
                  key={ticket.id}
                  type="button"
                  onClick={() => onSelectTicket(ticket.id)}
                  className={`w-full text-left glass-panel rounded-2xl p-4 transition-all ${
                    isSelected
                      ? 'ring-2 ring-[#2457C5] dark:ring-[#6094FF]'
                      : 'hover:border-[#2457C5]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                    <span className="font-mono-tabular font-semibold text-[#172033] dark:text-[#F1F5F9]">
                      {ticket.reference}
                    </span>
                    <span className={`font-semibold inline-flex items-center gap-1 ${getStatusStyle(ticket.status)}`}>
                      {ticket.status === 'resolved' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{getTicketStatusLabel(ticket.status)}</span>
                    </span>
                  </div>
                  <p className="text-sm font-medium text-[#172033] dark:text-[#F1F5F9] leading-snug mb-1.5">
                    {summary}
                  </p>
                  <p className="font-mono-tabular text-xs text-[#5B6475] dark:text-[#94A3B8]">
                    Created {formatTimestamp(ticket.created_at)}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Ticket Detail */}
          {activeTicket && (
            <section
              aria-label="Ticket details"
              className="lg:col-span-7 glass-panel rounded-2xl p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#DCE2EC] dark:border-[#243047]">
                <div>
                  <div className="flex items-center gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1">
                    <span className="font-mono-tabular font-semibold text-[#172033] dark:text-[#F1F5F9]">
                      {activeTicket.reference}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      Created {formatTimestamp(activeTicket.created_at)}
                    </span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-[#172033] dark:text-[#F1F5F9]">
                    {getTicketSummary(activeTicket)}
                  </h2>
                </div>

                <div className="text-right">
                  <span
                    className={`inline-flex items-center gap-1.5 text-sm font-semibold ${getStatusStyle(
                      activeTicket.status
                    )}`}
                  >
                    {activeTicket.status === 'resolved' ? (
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <AlertCircle className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{getTicketStatusLabel(activeTicket.status)}</span>
                  </span>
                </div>
              </div>

              {(() => {
                const staffNote = getLatestStaffNote(activeTicket);
                if (!staffNote) return null;
                return (
                  <div className="rounded-xl border border-[#16856B]/30 bg-[#16856B]/10 p-4">
                    <p className="text-xs font-semibold text-[#16856B] dark:text-[#22A788] mb-1">
                      Staff reply / resolution note
                    </p>
                    <p className="text-sm text-[#172033] dark:text-[#F1F5F9] leading-relaxed">
                      {sanitizeDisplayText(staffNote)}
                    </p>
                  </div>
                );
              })()}

              {activeTicket.user_note && (
                <div className="rounded-xl bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047] p-4">
                  <p className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-1">
                    Your note to staff
                  </p>
                  <p className="text-sm text-[#172033] dark:text-[#F1F5F9]">
                    {sanitizeDisplayText(activeTicket.user_note)}
                  </p>
                </div>
              )}

              {/* Read-only Conversation Transcript */}
              <div>
                <h3 className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-2.5">
                  Conversation transcript (read-only)
                </h3>
                <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                  {(() => {
                    const highlightMsgId = getUnresolvedMessageId(activeTicket);
                    return messages
                      .filter((m) => m.conversation_id === activeTicket.conversation_id)
                      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
                      .map((msg) => {
                        const isHighlighted = msg.id === highlightMsgId;
                        const isAssistant = msg.role === 'assistant' || msg.role === 'bot';
                        return (
                          <div
                            key={msg.id}
                            className={`rounded-xl px-3.5 py-2.5 border text-sm ${
                              isHighlighted
                                ? 'border-[#A85D00]/50 bg-[#A85D00]/10'
                                : isAssistant
                                ? 'border-[#2457C5]/20 bg-[#EAF1FF] dark:bg-[#172542]'
                                : 'border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1">
                              <span className="font-semibold text-[#172033] dark:text-[#F1F5F9]">
                                {msg.role === 'user' ? 'You' : 'Automated FAQ Assistant'}
                                {isHighlighted && ' · Unresolved response'}
                              </span>
                              <span className="font-mono-tabular">{formatTimestamp(msg.created_at)}</span>
                            </div>
                            <p className="text-[#172033] dark:text-[#F1F5F9] whitespace-pre-wrap break-words">
                              {sanitizeDisplayText(msg.body)}
                            </p>
                          </div>
                        );
                      });
                  })()}
                </div>
              </div>

              {/* Own Ticket Status History */}
              <div className="pt-4 border-t border-[#DCE2EC] dark:border-[#243047]">
                <h3 className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-2">
                  Status history
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {events
                    .filter((ev) => ev.ticket_id === activeTicket.id)
                    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
                    .map((ev) => {
                      const actor = users.find((u) => u.id === ev.actor_id)?.display_name ?? ev.actor_id;
                      const fromLabel = ev.old_status ?? ev.from_value ?? 'new';
                      const toLabel = ev.new_status ?? ev.to_value ?? 'updated';
                      return (
                        <li
                          key={ev.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-[#5B6475] dark:text-[#94A3B8]"
                        >
                          <span>
                            <strong className="text-[#172033] dark:text-[#F1F5F9]">{actor}</strong> ·{' '}
                            {fromLabel} → {toLabel}
                            {ev.note ? ` (${sanitizeDisplayText(ev.note)})` : ''}
                          </span>
                          <span className="font-mono-tabular">{formatTimestamp(ev.created_at)}</span>
                        </li>
                      );
                    })}
                </ul>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};
