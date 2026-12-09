export type AssistiveMode = 'mock' | 'api';

export type AppView = 'chat' | 'faq-library' | 'my-tickets' | 'staff-inbox';

export type CanonicalRole = 'user' | 'staff';
export type LoginRole = 'user' | 'staff';

export interface User {
  id: string;
  display_name: string;
  email: string;
  password?: string;
  role?: CanonicalRole;
  roles: {
    staff: boolean;
    faq_admin: boolean;
  };
  roleLabel: string;
}

export interface FAQ {
  id: string;
  question: string;
  answer: string;
  source_url: string | null;
  published: boolean;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  published_at: string | null;
  published_by: string | null;
  last_reviewed_at: string | null;
  category: string;
}

export interface Conversation {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export type MessageRole = 'user' | 'assistant' | 'system' | 'bot' | 'staff';
export type AnswerStatus = 'answered' | 'unresolved';
export type MessageKind = 'text' | 'answer' | 'clarification' | 'fallback';

export interface ClarificationOption {
  faq_id: string;
  question: string;
  score: number;
}

export interface MessageSource {
  faq_id: string;
  question: string;
  source_url: string | null;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: MessageRole;
  body: string;
  created_at: string;
  faq_id: string | null;
  answer_status?: AnswerStatus | null;
  faq_question_snapshot?: string;
  faq_source_url_snapshot?: string | null;
  faq_updated_at?: string | null;
  faq_last_reviewed_at_snapshot?: string | null;
  kind?: MessageKind;
  match_score?: number | null;
  mode?: AssistiveMode;
  clarification_options?: ClarificationOption[];
  phrasing_fallback_notice?: boolean;
  outdated_notice?: string | null;
  request_id?: string;
}

export type TicketStatus = 'open' | 'assigned' | 'resolved' | 'in_progress';

export interface Ticket {
  id: string;
  reference: string;
  conversation_id: string;
  status: TicketStatus;
  assigned_to: string | null;
  created_by: string;
  trigger_message_id?: string | null;
  user_note?: string | null;
  resolution_note?: string | null;
  faq_suggestion_note?: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  version: number;
}

export type TicketEventType =
  | 'created'
  | 'assigned'
  | 'status_changed'
  | 'note_added'
  | 'follow_up_added'
  | 'faq_suggested';

export interface TicketEvent {
  id: string;
  ticket_id: string;
  created_at: string;
  actor_id: string;
  event_type?: TicketEventType;
  old_status?: string | null;
  new_status?: string | null;
  note?: string | null;
  from_value?: string | null;
  to_value?: string | null;
}

export interface MatcherConfig {
  thresholdT: number;
  marginM: number;
  mode: AssistiveMode;
  simulateApiOutage: boolean;
  simulateSearchFailure: boolean;
  simulateTicketError: boolean;
  simulateOffline: boolean;
}

export interface CuratedQuestion {
  id: string;
  prompt: string;
  category: 'in_scope' | 'near_miss' | 'out_of_scope' | 'injection' | 'unpublished';
  expectedOutcome: 'answer' | 'fallback';
  expectedFaqId: string | null;
}

export interface TenQuestionItem {
  id: string;
  group: 'Paraphrase' | 'Near-miss' | 'Unrelated' | 'Draft';
  prompt: string;
  expectedOutcome: 'answered' | 'unresolved';
  expectedFaqId: string | null;
}

export interface CuratedRunItem {
  question: CuratedQuestion;
  actualOutcome: 'answer' | 'fallback';
  actualFaqId: string | null;
  topScore: number;
  passed: boolean;
}

export interface AcceptanceTestRecord {
  id: string;
  scenario: string;
  setup: string;
  action: string;
  expectedResult: string;
  required: boolean;
  status: 'pending' | 'pass' | 'fail';
  tester: string;
  testedAt: string | null;
  notes: string;
  evidenceFile?: string;
}
