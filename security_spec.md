# Security Specification & Threat Model (Firestore Rules)

## 1. Data Invariants (Gap Plan Section 5)

1. **Identity & Privilege Isolation**: User profiles live at `/users/{userId}`. Roles (`user`, `staff`, `faq_manager`) are derived server-side and can NEVER be self-assigned or altered by a normal user. Only the verified bootstrapped admin (`niranjan.rathore_cs26@gla.ac.in` with `email_verified == true`) can update role flags for live RBAC verification.
2. **Published-Only Grounding & Source URL Mandate**: FAQs live at `/faqs/{faqId}`. Non-FAQ-managers can ONLY `get` or `list` records where `published == true`. Publishing an FAQ requires a non-blank `answer` and a valid `http://` or `https://` `source_url` (`CHECK (NOT published OR source_url IS NOT NULL)`). Draft FAQs referencing no messages cannot be deleted once published (`LIB-07`).
3. **Database-Enforced Citation Invariant ("Answered Means Sourced")**: Every message in `/conversations/{conversationId}/messages/{messageId}` satisfies two rules:
   - `answer_status == 'answered' || kind == 'answer'` **requires** non-null `faq_id` pointing to an existing `/faqs/{faqId}` with `published == true`.
   - `faq_id != null` is allowed **only** when `answer_status == 'answered' || kind == 'answer'`.
4. **Append-Only Audit Trails**: Both chat `messages` and `ticket_events` are immutable for regular users and staff (`allow update, delete: if false` for non-admin; bootstrapped admin delete only for `POST /me/demo-reset`).
5. **Conversation & Ticket Ownership**: `conversations.user_id` is non-null and immutable after creation. Users only read/write their own conversations (`GET /api/v1/conversations/:id` strictly owner-only; staff only view chat context via `GET /api/v1/staff/tickets/:id` backed by `/conversation_tickets/{conversationId}`).
6. **UNIQUE(conversation_id) on Tickets**: Atomic lock document `/conversation_active_tickets/{conversationId}` guarantees at most one ticket exists per conversation even across resolve/reopen cycles and rapid retries (`201` on first create, `200` on repeat).
7. **Validated Ticket State Machine**: `status in ['open', 'assigned', 'resolved']` (`status == 'assigned'` requires non-null `assigned_to`). Allowed transitions: `open -> assigned`, `assigned -> assigned`, `assigned -> resolved`, `resolved -> open` (reopen clears `assigned_to` and `resolved_at`). Any other transition returns `409 Conflict`.

## 2. "Dirty Dozen" Adversarial Payloads

| # | Target Path | Attack Payload / Vector | Expected Result |
|---|-------------|-------------------------|-----------------|
| 1 | `/users/attacker` | Create profile with `roles: { staff: true, faq_admin: true }` or `role: 'staff'` | `PERMISSION_DENIED` |
| 2 | `/users/victim` | Update own profile `roles.staff = true` or `role = 'faq_manager'` | `PERMISSION_DENIED` |
| 3 | `/users/victim` | Unverified email token spoofing admin email (`email_verified: false`) | `PERMISSION_DENIED` |
| 4 | `/users/otherUser` | Read another user's profile (`get` or `list`) as Campus user | `PERMISSION_DENIED` |
| 5 | `/faqs/FAQ-009` | Read unpublished draft FAQ (`published: false`) as Campus user | `PERMISSION_DENIED` |
| 6 | `/faqs/FAQ-010` | Publish a draft FAQ whose `source_url` is `null` or `javascript:alert(1)` | `PERMISSION_DENIED` |
| 7 | `/conversations/conv-a-1/messages/msg-x` | Create message with `answer_status: 'answered'` and `faq_id: null`, or `faq_id: 'FAQ-009'` (unpublished) | `PERMISSION_DENIED` |
| 8 | `/conversations/conv-a-1/messages/msg-y` | Create fallback message (`answer_status: 'unresolved'`) with a non-null `faq_id` | `PERMISSION_DENIED` |
| 9 | `/conversations/conv-a-1/messages/msg-a1-1` | Update or delete an existing message as User A | `PERMISSION_DENIED` |
| 10 | `/conversations/conv-a-1` | User B reads or writes User A's conversation (`GET /conversations/:id` or Firestore) | `PERMISSION_DENIED` / `404` |
| 11 | `/tickets/tkt-x` | Transition `open -> resolved` directly or set `status: 'assigned'` with `assigned_to: null` | `PERMISSION_DENIED` / `409` |
| 12 | `/faqs/x` | Shadow/Ghost field injection (`isVerified: true`) or oversized document ID | `PERMISSION_DENIED` |
