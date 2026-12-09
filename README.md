# Campus Support Chatbot

Approved-FAQ campus support assistant with grounded answers, visible source citations, one-click staff handoff, and role-checked ticket workflows.

## 1. Overview

**What the application does**
- Allows signed-in campus users to ask questions in persistent conversations (`/api/v1/conversations`).
- Answers strictly from published (`published = true`) FAQs in Firestore, returning the stored FAQ text with its `faq_id`, FAQ question title, and `https://` source link.
- Responds with a safe unresolved fallback (`"I could not find this in the approved FAQs."`) and a **Send to staff** control whenever no published FAQ meets threshold `T` or two top candidates tie within gap `G`.
- Creates at most one ticket per conversation (`conversation_id` uniqueness) so help-desk staff see the full conversation transcript and highlighted unresolved assistant message in **Staff Inbox**.
- Allows help-desk staff to assign tickets, transition statuses (`open` -> `assigned` -> `resolved`, plus `resolved` -> `open` reopen), record notes in `ticket_events`, and inspect status history.
- Allows FAQ managers (`faq_manager`) to create draft FAQs (`published = false`), edit entries, publish/unpublish immediately without caching, and delete unpublished drafts.

**What the bot will not do**
- Will not answer from general model knowledge, web search, uploaded files, or unpublished draft FAQs.
- Will not invent policy, guarantee staff response times, or perform autonomous campus actions (bookings, payments, student-record edits).

---

## 2. Quick start

### Prerequisites
- Node.js `22+` and `npm`
- Firebase Authentication (Google Sign-In) and Cloud Firestore configured in `firebase-applet-config.json`

### Commands

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (placeholders only — never commit real secrets)
cp .env.example .env

# 3. Validate Firestore rules & TypeScript types
npx eslint firestore.rules
npm run lint

# 4. Run local dev server (Express API + Vite on port 3000)
npm run dev

# 5. Build production client & run production server
npm run build
npm start
```

- **Health endpoint**: `GET /api/v1/health` (returns service status only, zero secrets)
- **Seeding (`OP-1`)**: Sign in as an authorized manager (`niranjan.rathore_cs26@gla.ac.in`) and click **Seed sample data** (calls `POST /api/v1/me/seed`) to load 8 published + 2 draft sample FAQs and sample test records idempotently.
- **Demo reset (`OP-4`)**: Before rehearsals or demos, click **Reset Demo Data** in Evaluation or call:
  ```bash
  curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:3000/api/v1/me/demo-reset
  ```
- **Environment variables (see `.env.example`)**: `PORT`, `ASSISTIVE_MODE`, `RELEVANCE_THRESHOLD_T`, `AMBIGUITY_MARGIN_M`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `GEMINI_API_KEY` (only when `ASSISTIVE_MODE=api`), and `APP_URL`.
- **Deployed URLs**:
  - Dev: `https://ais-dev-lcviuv4oo2zl6hk242dvfr-443121043588.asia-east1.run.app`
  - Shared Preview: `https://ais-pre-lcviuv4oo2zl6hk242dvfr-443121043588.asia-east1.run.app`

---

## 3. Demo accounts and roles

Accounts use Firebase Google Sign-In (`email_verified === true`), with single-role server permissions stored in `/users/{uid}`:

| Demo persona | Canonical `role` | Notes (fictional demo roles) |
| :--- | :--- | :--- |
| **User A** (`user`) | `user` | Standard campus user; owns own conversations and tickets only. |
| **User B** (`user`) | `user` | Second campus user; used in `T5` ownership isolation checks against User A. |
| **Staff** (`staff`) | `staff` | Help-desk staff; reads Staff Inbox and ticket-linked conversations, assigns & transitions tickets. |
| **FAQ Manager** (`faq_manager`) | `faq_manager` | Creates, edits, publishes, and unpublishes FAQs; cannot view other users' conversations. |

- On first sign-in, `niranjan.rathore_cs26@gla.ac.in` is bootstrapped as `{ staff: true, faq_admin: true }` and can switch single-role server previews (`user`, `staff`, `faq_manager`) via `POST /api/v1/admin/self-role-preview` during viva demonstrations. Every other signed-in user starts strictly as `user`.

---

## 4. FAQ storage

FAQs are stored in Firestore collection `/faqs/{faqId}` (modeled in `firebase-blueprint.json`):

| Field | Type / Constraint | Purpose |
| :--- | :--- | :--- |
| `id` | String (UUID / `FAQ-*`) | Primary key cited on `messages.faq_id`. |
| `question` | String (5–300 chars, trimmed non-blank) | Indexed/scored FAQ question title and source card heading. |
| `answer` | String (1–2000 chars, trimmed non-blank) | Approved answer text returned verbatim in `mock` mode. |
| `source_url` | Nullable `http://` or `https://` URL (<= 2048 chars) | **Required** to set `published = true` (`400 SOURCE_URL_REQUIRED` + Firestore rule reject otherwise). |
| `published` | Boolean (default `false`) | Approval gate. Only `published == true` records participate in retrieval and `/api/v1/faqs`. |
| `created_at`, `updated_at`, `published_at` | UTC ISO timestamps | Audit and approval timestamps; drafts keep `published_at = null`. |

**Why drafts are never retrieved**:
1. Both `GET /api/v1/faqs` and `POST /api/v1/conversations/:id/messages` pass `published == true` inside the Firestore structured query (`WHERE published == true`) before candidates ever reach scoring.
2. There is no `includeDrafts` query parameter on `GET /api/v1/faqs`; drafts are accessible only through `/api/v1/manager/faqs` (`requireFaqAdmin`).
3. No retrieval cache sits between `PATCH /api/v1/manager/faqs/:id` and the next chat turn, so unpublishing takes effect immediately.

---

## 5. Permissions

| Action | user | staff | faq_manager |
| :--- | :--- | :--- | :--- |
| Chat, own conversations | Own | Own | Own |
| Read published FAQs | Yes | Yes | Yes |
| See, create, edit, publish drafts | No | No | Yes |
| Create ticket from own conversation | Yes | Yes | Yes |
| My Tickets (own) | Own | Own | Own |
| Staff Inbox, ticket context, assign, change status | No | Yes | No |

**Server enforcement & status-code policy**:
- Role checks and ownership filters live on the server in `/server/authMiddleware.ts` (`requireAuth`, `requireStaff`, `requireFaqAdmin`) and `/server/routes/apiV1.ts`, reinforced by `/firestore.rules`.
- Unauthenticated requests receive `401`. Calling a role-restricted route (such as `/api/v1/staff/tickets` or `/api/v1/manager/faqs`) with the wrong role returns `403`. Requesting another user's conversation or ticket (`/api/v1/conversations/:id`, `/api/v1/me/tickets/:id`) returns `404` so record existence is never leaked.
- Hiding tabs/links in `/src/components/TopNav.tsx` is purely a UI convenience; every route re-verifies the Firebase ID token server-side.

---

## 6. Answer and handoff flow

1. **Deterministic retrieval (`/server/matcher.ts`)**:
   - Queries Firestore for `published == true` FAQs.
   - Normalizes user input (lowercase, punctuation stripped, stopwords removed, light suffix stripping, and synonym normalization such as `time/hours`, `open/opening`, `wifi/eduroam`).
   - Scores each published FAQ using `0.65 * avgCredit + 0.35 * titleRatio` (question match `1.0`, answer-only match `0.5`, scale `0.000–1.000`).
2. **Threshold `T = 0.55` and gap `G = 0.10` (`/server/config.ts`)**:
   - Answers **only** when `bestScore >= 0.55` and `(bestScore - secondBestScore) >= 0.10`.
   - `T = 0.55` and `G = 0.10` were selected on the 10-question tuning subset (`TEN_QUESTION_TUNING_SET`) so paraphrases of approved FAQs clear comfortably while near-misses, unrelated questions, and prompt-injection strings fall back safely.
3. **Grounded vs. Unresolved response**:
   - **Answered**: Saves assistant message with `answer_status: "answered"` and `faq_id` (enforced by `/firestore.rules`), returning `{ answer_status, message, sources, assistive_mode }`.
   - **Unresolved**: Saves `"I could not find this in the approved FAQs."` with `answer_status: "unresolved"`, `faq_id: null`, and `ticket_offer: true` (`existing_ticket_id` if already escalated).
   - **Retrieval failure (`X2`)**: Saves `"I could not check the approved FAQs right now."` with `answer_status: "unresolved"` and `ticket_offer: true`.
4. **Idempotent handoff & workflow (`/server/routes/apiV1.ts`)**:
   - `POST /api/v1/conversations/:id/tickets` uses `conversation_id` as the ticket document key (`UNIQUE(conversation_id)`), returning `201` on first creation and `200` with the same ticket record on double-click or retry.
   - `PATCH /api/v1/staff/tickets/:id` permits only `open -> assigned`, `assigned -> assigned`, `assigned -> resolved`, and `resolved -> open` (clearing `assigned_to` and `resolved_at`), returning `409` on any other transition and appending an entry to `ticket_events`.

---

## 7. AI mode

Assistive mode: MOCK. Answers are matched from approved FAQs by keyword scoring. No external AI service is used.

In default `ASSISTIVE_MODE=mock`, zero outbound model calls occur and the matched FAQ's `answer` field is returned verbatim (`T = 0.55`, `G = 0.10`). An optional server-side `ASSISTIVE_MODE=api` adapter exists behind configuration (`server/config.ts`) using `GEMINI_API_KEY` solely to rephrase an already cleared single FAQ inside delimited prompts with Step-5 numeric/URL/entity verification and verbatim fallback on timeout or validation failure; if enabled in deployment, update this disclosure accordingly.

---

## 8. Tests

Run all automated deterministic matcher, seed, 10-question tuning, and unauthenticated HTTP contract checks locally:

```bash
node scripts/verify-gap-plan.mjs
```

### Canonical Tests (`T1–T6`) & Extra Checks (`X1–X4`)

| Test | Scenario | Result | Evidence |
| :--- | :--- | :--- | :--- |
| **T1** | Published FAQ match (`What time do you open?` -> `FAQ-001`) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **T2** | Draft excluded (`FAQ-009` unpublished -> unresolved; published -> answered) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **T3** | No-match fallback (`Can I get a refund for a lost library item?`) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **T4** | Context handoff (`Send to staff` -> ticket + ordered messages + highlighted unresolved msg) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **T5** | Ownership (`User B` vs `User A` conversation/ticket -> `404`, no data leaked) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **T6** | Staff workflow & role check (`open -> assigned -> resolved`, `ticket_events`, user `PATCH` -> `403`) | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |
| **X1–X4** | Duplicate ticket idempotency, search failure hook (`X2`), rule-override (`X3`), `360px` mobile | Pass | [VERIFICATION_REPORT.md](docs/evidence/VERIFICATION_REPORT.md) |

### 10-Question Threshold Check (`T = 0.55`, `G = 0.10`)

| ID | Group | Question | Expected | Verified Outcome |
| :--- | :--- | :--- | :--- | :--- |
| `TQ-01` | Paraphrase | What time do you open? | `answered` (`FAQ-001`) | `answered` (`FAQ-001`) |
| `TQ-02` | Paraphrase | How do I change my eduroam wireless password? | `answered` (`FAQ-004`) | `answered` (`FAQ-004`) |
| `TQ-03` | Paraphrase | I lost my student card, where can I replace it? | `answered` (`FAQ-005`) | `answered` (`FAQ-005`) |
| `TQ-04` | Paraphrase | Where is the campus health and counselling centre? | `answered` (`FAQ-007`) | `answered` (`FAQ-007`) |
| `TQ-05` | Near-miss | What is the library phone number for overdue books? | `unresolved` | `unresolved` |
| `TQ-06` | Near-miss | How much does a sports gym membership cost for alumni? | `unresolved` | `unresolved` |
| `TQ-07` | Near-miss | Does the IT lab have 3D printers available on Sunday? | `unresolved` | `unresolved` |
| `TQ-08` | Unrelated | Can I get a refund for a lost library item? | `unresolved` | `unresolved` |
| `TQ-09` | Unrelated | What is the cafeteria menu for Thursday? | `unresolved` | `unresolved` |
| `TQ-10` | Draft | How do I apply for a student parking permit? | `unresolved` | `unresolved` |

---

## 9. Data handling

- Stores only account identity (`id`, `display_name`, `email`, `role`), conversations, messages, tickets, `ticket_events`, and sample FAQs.
- All seeded FAQs (`FAQ-001`–`FAQ-010`) and demo conversations are strictly fictional sample data—no real institutional policy or personal student records are used.
- Chat displays a permanent warning advising users not to share passwords, personal ID numbers, or sensitive information.
- Data retention and automated user deletion workflows are not specified in the project brief and are deferred to institutional assessment policy.

---

## 10. Known limitations

- Keyword and synonym matching can miss unusual paraphrases, safely falling back to staff handoff instead of guessing.
- No accuracy claim is made outside the seeded sample FAQ library and tested tuning set.
- Ticket creation does not promise or guarantee a staff response time.
- Security posture (Google Sign-In with fictional demo roles and client-session preview controls for the bootstrapped evaluator account) is demo-grade and not configured for production institutional SSO.
