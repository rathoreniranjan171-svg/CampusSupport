import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox,
  Search,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import {
  Message,
  Ticket,
  TicketEvent,
  TicketStatus,
  User,
} from '../types/domain';
import {
  formatTimestamp,
  getTicketStatusLabel,
  sanitizeDisplayText,
  truncateText,
} from '../lib/utils';
import { CAMPUS_IMAGES, IllustratedImage } from './BrandAssets';

interface StaffInboxViewProps {
  currentUser: User;
  tickets: Ticket[];
  messages: Message[];
  events: TicketEvent[];
  users: User[];
  onAssignTicket: (
    ticketId: string,
    assigneeId: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onUpdateTicketStatus: (
    ticketId: string,
    nextStatus: TicketStatus,
    resolutionNote: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onRefreshTickets: () => Promise<void>;
}

export const StaffInboxView: React.FC<StaffInboxViewProps> = ({
  currentUser,
  tickets,
  messages,
  events,
  users,
  onAssignTicket,
  onUpdateTicketStatus,
}) => {
  // Server enforces staff role (403); client guard only hides unauthorized UI
  if (!currentUser.roles.staff) {
    return (
      <div className="max-w-[960px] mx-auto px-4 sm:px-6 py-12">
        <div className="glass-panel rounded-2xl p-8 text-center">
          <ShieldAlert
            className="w-10 h-10 text-[#B42332] dark:text-[#E54857] mx-auto mb-3"
            aria-hidden="true"
          />
          <h1 className="font-display text-xl font-bold text-[#172033] dark:text-[#F1F5F9] mb-2">
            No access
          </h1>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8]">
            You do not have access to this page. Help-desk staff permissions are required.
          </p>
        </div>
      </div>
    );
  }

  // Default filter is open; default sort is oldest first
  const [statusFilter, setStatusFilter] = useState<'open' | 'assigned' | 'resolved' | 'all'>('open');
  const [assigneeFilter, setAssigneeFilter] = useState<'all' | 'unassigned' | 'me'>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [mutating, setMutating] = useState(false);

  const staffMembers = users.filter((u) => u.roles.staff);

  const getHighlightedMessageId = (ticket: Ticket): string | null => {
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

  const getTicketQuestionSummary = (ticket: Ticket): string => {
    const convMsgs = messages
      .filter((m) => m.conversation_id === ticket.conversation_id)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    const unresolvedId = getHighlightedMessageId(ticket);
    if (unresolvedId) {
      const idx = convMsgs.findIndex((m) => m.id === unresolvedId);
      if (idx > 0 && convMsgs[idx - 1]?.role === 'user') {
        return convMsgs[idx - 1].body;
      }
      if (idx >= 0) return convMsgs[idx].body;
    }
    const lastUserMsg = [...convMsgs].reverse().find((m) => m.role === 'user');
    return lastUserMsg ? lastUserMsg.body : 'Unresolved enquiry';
  };

  const normalizedStatus = (s: TicketStatus): 'open' | 'assigned' | 'resolved' =>
    s === 'in_progress' ? 'assigned' : s;

  const filteredTickets = tickets
    .filter((t) => {
      const normStatus = normalizedStatus(t.status);
      if (statusFilter !== 'all' && normStatus !== statusFilter) return false;
      if (assigneeFilter === 'unassigned' && t.assigned_to !== null) return false;
      if (assigneeFilter === 'me' && t.assigned_to !== currentUser.id) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const summary = getTicketQuestionSummary(t).toLowerCase();
        const owner = (users.find((u) => u.id === t.created_by)?.display_name ?? '').toLowerCase();
        return (
          t.reference.toLowerCase().includes(q) ||
          summary.includes(q) ||
          owner.includes(q)
        );
      }
      return true;
    })
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  const activeTicket =
    filteredTickets.find((t) => t.id === selectedId) ?? filteredTickets[0] ?? null;

  useEffect(() => {
    if (activeTicket) {
      setNoteDraft(activeTicket.resolution_note ?? '');
      setFeedback(null);
    }
  }, [activeTicket?.id]);

  const getUserName = (userId: string | null) =>
    userId ? users.find((u) => u.id === userId)?.display_name ?? userId : 'Unassigned';

  const handleAssign = async (assigneeId: string) => {
    if (!activeTicket || mutating) return;
    setMutating(true);
    const res = await onAssignTicket(activeTicket.id, assigneeId);
    setMutating(false);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Could not assign ticket.' });
      return;
    }
    setFeedback({
      type: 'success',
      text: `Ticket ${activeTicket.reference} assigned to ${getUserName(assigneeId)}.`,
    });
  };

  const handleStatusChange = async (nextStatus: TicketStatus) => {
    if (!activeTicket || mutating) return;
    setMutating(true);
    const res = await onUpdateTicketStatus(
      activeTicket.id,
      nextStatus,
      noteDraft.trim()
    );
    setMutating(false);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Invalid status transition.' });
      return;
    }
    setFeedback({
      type: 'success',
      text: `Ticket ${activeTicket.reference} updated to ${getTicketStatusLabel(nextStatus)}.`,
    });
  };

  const activeNormStatus = activeTicket ? normalizedStatus(activeTicket.status) : null;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="glass-panel rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-8 p-6 flex flex-col justify-center">
          <p className="text-xs font-medium text-[#2457C5] dark:text-[#6094FF] mb-1">
            Help-Desk Staff Queue · Oldest First
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#172033] dark:text-[#F1F5F9]">
            Staff Inbox
          </h1>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mt-1">
            Review unresolved questions with full preceding chat context, assign ownership, and resolve tickets.
          </p>
        </div>
        <div className="lg:col-span-4 relative min-h-[120px]">
          <IllustratedImage
            src={CAMPUS_IMAGES.staffDesk}
            alt="Illustration of campus help-desk staff workspace"
            className="w-full h-full object-cover"
            fallbackTitle="Staff Support Queue"
          />
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Filter by ticket status"
            className="inline-flex items-center p-1 rounded-xl bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047]"
          >
            {(
              [
                { id: 'open', label: 'Open' },
                { id: 'assigned', label: 'Assigned' },
                { id: 'resolved', label: 'Resolved' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-white dark:bg-[#162033] text-[#2457C5] dark:text-[#6094FF] shadow-xs'
                    : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Filter by assignee"
            className="inline-flex items-center p-1 rounded-xl bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047]"
          >
            {(
              [
                { id: 'all', label: 'All assignees' },
                { id: 'unassigned', label: 'Unassigned' },
                { id: 'me', label: 'Assigned to me' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAssigneeFilter(tab.id)}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  assigneeFilter === tab.id
                    ? 'bg-white dark:bg-[#162033] text-[#2457C5] dark:text-[#6094FF] shadow-xs'
                    : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="w-4 h-4 text-[#5B6475] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tickets"
            placeholder="Search reference or question..."
            className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
          />
        </div>
      </div>

      {/* Empty State */}
      {filteredTickets.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center max-w-xl mx-auto">
          <Inbox
            className="w-9 h-9 text-[#5B6475] dark:text-[#94A3B8] mx-auto mb-3"
            aria-hidden="true"
          />
          <h2 className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1">
            No tickets match these filters.
          </h2>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mb-4">
            Try switching the status or assignee filter to inspect other tickets.
          </p>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('all');
              setAssigneeFilter('all');
              setSearch('');
            }}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-sm font-medium"
          >
            Show all tickets
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Ticket List */}
          <div className="lg:col-span-5 space-y-2.5">
            {filteredTickets.map((ticket) => {
              const isSelected = activeTicket?.id === ticket.id;
              const norm = normalizedStatus(ticket.status);
              return (
                <button
                  key={ticket.id}
                  type="button"
                  onClick={() => setSelectedId(ticket.id)}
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
                    <span
                      className={`font-semibold ${
                        norm === 'resolved'
                          ? 'text-[#16856B] dark:text-[#22A788]'
                          : norm === 'assigned'
                          ? 'text-[#2457C5] dark:text-[#6094FF]'
                          : 'text-[#A85D00] dark:text-[#E08A1E]'
                      }`}
                    >
                      {getTicketStatusLabel(ticket.status)}
                    </span>
                  </div>

                  <p className="text-sm font-medium text-[#172033] dark:text-[#F1F5F9] leading-snug mb-2">
                    {truncateText(getTicketQuestionSummary(ticket), 95)}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8]">
                    <span>From {getUserName(ticket.created_by)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Assignee: {getUserName(ticket.assigned_to)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{formatTimestamp(ticket.created_at)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Ticket Detail Workspace */}
          {activeTicket && (
            <section
              aria-label="Selected staff ticket"
              className="lg:col-span-7 glass-panel rounded-2xl p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#DCE2EC] dark:border-[#243047]">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1">
                    <span className="font-mono-tabular font-semibold text-[#172033] dark:text-[#F1F5F9]">
                      {activeTicket.reference}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Requester: {getUserName(activeTicket.created_by)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Status: {getTicketStatusLabel(activeTicket.status)}</span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-[#172033] dark:text-[#F1F5F9]">
                    {getTicketQuestionSummary(activeTicket)}
                  </h2>
                </div>
              </div>

              {feedback && (
                <div
                  role="alert"
                  className={`rounded-xl border px-4 py-3 text-sm flex items-start gap-2.5 ${
                    feedback.type === 'success'
                      ? 'border-[#16856B]/30 bg-[#16856B]/10 text-[#16856B] dark:text-[#22A788]'
                      : 'border-[#B42332]/40 bg-[#B42332]/10 text-[#B42332] dark:text-[#E54857]'
                  }`}
                >
                  {feedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span className="flex-1">{feedback.text}</span>
                </div>
              )}

              {activeTicket.user_note && (
                <div className="rounded-xl bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047] p-4">
                  <p className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-1">
                    User note at handoff
                  </p>
                  <p className="text-sm text-[#172033] dark:text-[#F1F5F9]">
                    {sanitizeDisplayText(activeTicket.user_note)}
                  </p>
                </div>
              )}

              {/* Full Chat Context with Highlighted Last Unresolved Assistant Message (FE-4) */}
              <div>
                <h3 className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-2">
                  Preceding chat context (last unresolved message highlighted)
                </h3>
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {(() => {
                    const highlightMsgId = getHighlightedMessageId(activeTicket);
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
                                ? 'border-[#A85D00]/60 bg-[#A85D00]/10'
                                : isAssistant
                                ? 'border-[#2457C5]/20 bg-[#EAF1FF] dark:bg-[#172542]'
                                : 'border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120]'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-1">
                              <span className="font-semibold text-[#172033] dark:text-[#F1F5F9]">
                                {msg.role === 'user'
                                  ? getUserName(activeTicket.created_by)
                                  : 'Automated FAQ Assistant'}
                                {isHighlighted && ' · Unresolved response'}
                              </span>
                              <div className="flex items-center gap-2 font-mono-tabular">
                                {msg.faq_id && <span>Source: {msg.faq_id}</span>}
                                <span>{formatTimestamp(msg.created_at)}</span>
                              </div>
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

              {/* Assignment & Valid Next-State Controls ONLY (FE-4) */}
              <div className="pt-4 border-t border-[#DCE2EC] dark:border-[#243047] space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="staff-assign-select"
                      className="block text-xs font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1.5"
                    >
                      Assignee
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        id="staff-assign-select"
                        disabled={mutating || activeNormStatus === 'resolved'}
                        value={activeTicket.assigned_to ?? ''}
                        onChange={(e) => {
                          if (e.target.value) handleAssign(e.target.value);
                        }}
                        className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5] disabled:opacity-60"
                      >
                        <option value="" disabled>
                          Unassigned
                        </option>
                        {staffMembers.map((staff) => (
                          <option key={staff.id} value={staff.id}>
                            {staff.display_name}
                          </option>
                        ))}
                      </select>
                      {activeNormStatus !== 'resolved' &&
                        activeTicket.assigned_to !== currentUser.id && (
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => handleAssign(currentUser.id)}
                            className="min-h-[42px] px-3 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-60"
                          >
                            <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Assign to me</span>
                          </button>
                        )}
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1.5">
                      Next valid action
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {activeNormStatus === 'open' && (
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => handleAssign(currentUser.id)}
                          className="min-h-[42px] px-4 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                        >
                          <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Assign to me (Start work)</span>
                        </button>
                      )}

                      {activeNormStatus === 'assigned' && (
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => handleStatusChange('resolved')}
                          className="min-h-[42px] px-4 py-2 rounded-xl bg-[#16856B] hover:opacity-90 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Mark as Resolved</span>
                        </button>
                      )}

                      {activeNormStatus === 'resolved' && (
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => handleStatusChange('open')}
                          className="min-h-[42px] px-4 py-2 rounded-xl border border-[#A85D00]/40 text-xs font-semibold text-[#A85D00] dark:text-[#E08A1E] hover:bg-[#A85D00]/10 disabled:opacity-60"
                        >
                          Reopen ticket
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="staff-resolution-note"
                    className="block text-xs font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1.5"
                  >
                    Reply or resolution note (saved in ticket_events and shown in My Tickets)
                  </label>
                  <textarea
                    id="staff-resolution-note"
                    rows={3}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="Write a clear resolution or guidance note for the user..."
                    className="w-full px-3.5 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                  />
                </div>
              </div>

              {/* Ticket Audit History (ticket_events) */}
              <div className="pt-4 border-t border-[#DCE2EC] dark:border-[#243047]">
                <h3 className="text-xs font-semibold text-[#5B6475] dark:text-[#94A3B8] mb-2">
                  Audit history (ticket_events)
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {events
                    .filter((ev) => ev.ticket_id === activeTicket.id)
                    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
                    .map((ev) => {
                      const fromLabel = ev.old_status ?? ev.from_value ?? 'new';
                      const toLabel = ev.new_status ?? ev.to_value ?? 'updated';
                      return (
                        <li
                          key={ev.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-[#5B6475] dark:text-[#94A3B8]"
                        >
                          <span>
                            <strong className="text-[#172033] dark:text-[#F1F5F9]">
                              {getUserName(ev.actor_id)}
                            </strong>{' '}
                            · {fromLabel} → {toLabel}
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
