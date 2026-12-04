# 365 Yachts Broker Portal: Repository Manual

This is the handover manual for the broker portal monorepo. It explains every system in the repo, how they connect, where the code lives, and how to run, deploy and fix it. Paths are relative to the repo root. When this manual and the code disagree, the code wins; please fix the manual in the same commit (see CLAUDE.md).

Other documents worth knowing:

- `CLAUDE.md`: the house rules (file headers, git flow, tests, database, UI, security).
- `docs/SPEC.md`: the product spec with numbered decisions (D1 to D41). This manual cites them as "SPEC Dnn".
- `docs/ARCHITECTURE.md`: the long-term architecture.
- `docs/DEPLOY.md`: the Railway runbook.
- `README.md`: local setup and feature notes.
- `docs/mockups/`: the screens the UI must match.
- `docs/manual/`: the 365 Broker Onboarding Manual (the source of the onboarding steps and training).

## Table of contents

1. [Overview](#1-overview)
2. [New broker onboarding](#2-new-broker-onboarding)
3. [365 Yachts AI integration](#3-365-yachts-ai-integration)
4. [Auth, sessions, roles and permissions](#4-auth-sessions-roles-and-permissions)
5. [Admin broker management](#5-admin-broker-management)
6. [Commission splits, contracts and e-signature](#6-commission-splits-contracts-and-e-signature)
7. [Personas and persona-tag extraction](#7-personas-and-persona-tag-extraction)
8. [Lead-to-broker matching](#8-lead-to-broker-matching)
9. [Training](#9-training)
10. [Broker metrics views and shared SQL](#10-broker-metrics-views-and-shared-sql)
11. [Coaching and coach-api](#11-coaching-and-coach-api)
12. [Audit log](#12-audit-log)
13. [Email, notifications and reminders](#13-email-notifications-and-reminders)
14. [File storage](#14-file-storage)
15. [Data imports and seeds](#15-data-imports-and-seeds)
16. [Integrations and endpoints](#16-integrations-and-endpoints)
17. [Data: tables, views and migrations](#17-data-tables-views-and-migrations)
18. [Operations](#18-operations)
19. [Known gaps and TODO](#19-known-gaps-and-todo)

---

## 1. Overview

### What the portal is

365 Yachts is a Florida yacht brokerage. The broker portal is where its brokers get onboarded and where the company manages its broker team.

- **Brokers** work through a step-by-step onboarding checklist: watch the intro videos, say hello to the 365 Yachts AI, upload ID, sign their agreements, write a bio, get licensed, and sign in to their tools. Once every step is approved they become **active** and can take the training chapters and quizzes.
- **Admins** (Shelly, Max and Aj) approve submissions, track every broker (status, dates, commission splits, training, accounts), keep a private persona profile per broker, and coach brokers using health data from coach-api.
- **The owner** is an admin who can also delete brokers (Aj).
- **The 365 Yachts AI** (a separate WhatsApp/SMS bot service) keeps a roster of brokers, asks the portal for lead-to-broker matches, reports when a broker first texts it, and texts brokers check-ins whose replies the portal stores.

### Who uses it

| Role | Where | What they do |
| --- | --- | --- |
| `broker` | `/app` | Onboarding checklist, step pages, welcome screen, training, help |
| `admin` | `/admin` | Overview, brokers list and profiles, reviews, step editor, training editor, coaching, admins |
| `owner` | `/admin` | Everything an admin does, plus deleting brokers |
| 365 Yachts AI | API only | `/api/match` (lead matching) and `/v1/bot` (onboarding progress, first contact, check-ins) |

### Apps and packages

pnpm workspaces with Turborepo, TypeScript everywhere, Node 24.

| Path | Package | What it is |
| --- | --- | --- |
| `apps/web` | `@bp/web` | Next.js (App Router, React 19, Tailwind 4) web app for brokers and admins. Server components call the API; the browser talks only to the web origin, which proxies `/v1/*` and `/api/auth/*` to the API (SPEC D10). |
| `apps/api` | `@bp/api` | Fastify + Zod API (`fastify-type-provider-zod`), OpenAPI generated from the Zod schemas (Swagger UI at `/docs` outside production). Also runs the provisioning worker. |
| `packages/db` | `@bp/db` | Drizzle ORM schema, migrations (`packages/db/drizzle`), seed, importer, metrics login, test database helper. |
| `packages/shared` | `@bp/shared` | Zod schemas and types for every API contract, the onboarding state machine, metrics maths, permissions, training rules, matching rules, contract rules, WhatsApp and SMS link builders. `@bp/shared/node` holds the Node-only parts (S3 storage, tokens, `.env` loading). |
| `packages/eslint-config` | `@bp/eslint-config` | Shared ESLint config, including the custom Rule 1 header rules. |
| `scripts/start.mjs` | | Production start for one Railway service (picks api or web). |
| `docs/` | | Spec, architecture, deploy runbook, mockups, onboarding manual, contract templates. |

**coach-api is not in this repo.** It is a separate service that owns the coaching health data. This repo only reads (and in a few tables writes) its `coach.*` tables through a read-only-by-default Postgres role (chapter 11). The 365 Yachts AI bot is also a separate repo (`~/dev/365Yachts/AiBot`, service `365-whatsapp-bot`).

### Tech stack

- Web: Next.js 16, React 19, Tailwind 4, hand-written UI components in `apps/web/src/components/ui` (no shadcn package is installed), Manrope font.
- API: Fastify 5, Zod 4, Better Auth (email + password), pdf-lib + fontkit (contracts), AWS SDK v3 (S3), `@anthropic-ai/sdk` (persona tags and fit judging).
- Database: Postgres 16, Drizzle ORM. Postgres on Railway in production, Docker locally, Testcontainers in tests.
- Files: any S3-compatible bucket. Railway Storage Bucket in production, SeaweedFS locally and in tests (SPEC D21).
- Email: Resend (`RESEND_API_KEY`), or console/outbox files without it.
- Tests: Vitest (unit + integration with Testcontainers), Playwright (end to end).
- Hosting: Railway (services `web`, `api`, `Postgres`, bucket `uploads`).

### Architecture

```mermaid
flowchart LR
  subgraph Browser
    B[Broker / admin browser]
  end
  subgraph Railway["Railway project"]
    W["web (Next.js)<br/>apps/web"]
    A["api (Fastify)<br/>apps/api<br/>+ provisioning worker"]
    PG[("Postgres<br/>public schema: portal<br/>coach schema: coach-api")]
    S3[("Storage bucket<br/>uploads")]
    C["coach-api<br/>(separate repo)"]
    BOT["365 Yachts AI<br/>365-whatsapp-bot<br/>(separate repo)"]
  end
  GW["Google Workspace<br/>Admin SDK Directory"]
  GHL["GoHighLevel API v2"]
  ANT["Anthropic API<br/>(Claude)"]
  RS["Resend (email)"]

  B -- "HTTPS pages, /v1/*, /api/auth/*" --> W
  W -- "rewrites /v1/* and /api/auth/* (private network)" --> A
  B -- "presigned PUT / GET" --> S3
  A -- "Drizzle (DATABASE_URL)" --> PG
  A -- "read coach.* (COACH_DATABASE_URL, coach_portal role)" --> PG
  C -- "writes coach.* snapshots" --> PG
  A -- "S3 API" --> S3
  A -- "provisioning worker" --> GW
  A -- "provisioning worker" --> GHL
  A -- "roster POST/PATCH/DELETE /api/brokers<br/>(AI_ROSTER_API_SECRET)" --> BOT
  BOT -- "POST /api/match (MATCH_API_KEY)<br/>/v1/bot/* (PORTAL_BOT_API_SECRET)" --> A
  A -- "persona tags, fit judging" --> ANT
  A -- "transactional email" --> RS
  PG -. "broker_metrics views (metrics_reader login)" .-> X["Metabase / Sheets / other platforms"]
```

### How a request flows

1. The browser loads a page from **web**. Server components call the API directly on `API_INTERNAL_URL` with the visitor's cookies (`apps/web/src/lib/server-api.ts`).
2. Browser-side code calls `/v1/...` on the web origin (`apps/web/src/lib/api-client.ts`). Next rewrites it to the API (`apps/web/src/lib/api-proxy.ts`, wired in `apps/web/next.config.ts`), so the session cookie stays first-party.
3. In the API, `registerAuthGuard` resolves the session on every `/v1/*` request (`apps/api/src/plugins/auth-guard.ts`), `registerOriginCheck` blocks cross-site state changes (`plugins/origin-check.ts`), and each route group applies its own permission hook (`requireBroker`, `requireAdmin`, the bot secret, the match key).
4. Routes validate with Zod schemas from `@bp/shared`, call services in `apps/api/src/services`, and write `audit_log` in the same transaction as the change.
5. Responses are validated against the response schema, which strips unknown fields (this is how persona notes can never leak through a broker route).

The API's dependency bundle is built in `apps/api/src/app.ts` (`buildApp`) and typed in `apps/api/src/deps.ts`: `db`, `env`, `auth`, `storage`, `mailer`, `now()`, `integrations`, `matchAi`, `coachDb`, `coach`, `background`, `wakeProvisioning`. Tests pass their own stand-ins for each.

---

## 2. New broker onboarding

This chapter follows a broker from the moment an admin adds them to the moment they are active, and covers what happens when they leave.

### 2.1 Two ways to add a broker

Both live in `apps/api/src/routes/admin/brokers.ts` and are opened from the Brokers screen (`apps/web/src/app/admin/brokers/page.tsx`: `InviteDialog`, `AddExistingDialog`).

**Invite a new broker:** `POST /v1/admin/brokers`.

- Body (`createBrokerRequestSchema`, `packages/shared/src/api.ts`): `name`, `phone` (E.164, required), `email` (optional), `level` (`junior` | `senior`), `inHouseSplit`, `selfGeneratedSplit` (both required, whole percentages), optional `joinedAt`.
- In one transaction:
  1. `createBroker` (`packages/db/src/brokers.ts`) inserts the `users` row (role `broker`; with no email a placeholder `pending-…@invite.invalid` is used, see `packages/shared/src/contact.ts`), the `brokers` row (status `invited`), the first `commission_history` row (note "Set at invite"), and one `broker_steps` row in `todo` for every active onboarding step.
  2. `issueBrokerInviteToken` creates a permanent invite link (`apps/api/src/services/account-tokens.ts`; see 2.2).
  3. Audit `broker.created`.
  4. `enqueueForSystems(create)` queues Google Workspace and GoHighLevel account creation (only for configured systems).
  5. `enqueueRosterTask(create)` queues adding the broker to the 365 Yachts AI roster (only when the roster sync is on).
- After commit: `wakeProvisioning()` nudges the worker, and `inviteEmail` is sent if an email was given.
- Returns `201 { brokerId, inviteUrl, phone }`. The UI shows the link with **Copy** and **Send via WhatsApp** (a `wa.me` link to the broker's personal phone with `buildInviteMessage`: "Hi {first}, welcome to 365 Yachts! It's {sender} from 365 Yachts. Create your broker portal account here: {link}", `packages/shared/src/whatsapp.ts`).

**Add a broker who already works with 365 Yachts:** `POST /v1/admin/brokers/existing` (SPEC D33).

- Body: name, personal phone, optional 365 email (`corporateEmail`), optional sign-in email, optional CRM phone, level, joining date, optional splits, and `progress`: `onboarded` or `onboarding`.
- `onboarded`: status `active`, `onboarded_at` set, `welcome_seen_at` set, and every onboarding step approved through `approveAllSteps` with the note "Onboarded before the portal" (one `step.approved` audit row each). Only training is left.
- `onboarding`: status `invited`, the broker goes through the checklist like a new invite.
- With a 365 email, Google and GHL tasks are `link` (find the existing accounts, never create). Without one and still onboarding, they are `create`.
- A roster `create` is always queued (when the sync is on).
- No email is sent; the invite link is returned for the admin to share.

### 2.2 Invite link and accepting it

- Broker invite tokens are derived from the token row id and `BETTER_AUTH_SECRET` (`deriveAccountToken`, `packages/shared/src/node/tokens.ts`), stored only as a SHA-256 hash in `account_tokens.token_hash`, and **never expire** (`expires_at` null, migration 0021, SPEC D33). The profile shows the same link every time until the broker has a password (`ensureBrokerInviteUrl`, `apps/api/src/services/invite-links.ts`). **Replace link** (`POST /v1/admin/brokers/:id/invite-link`) makes a new one and the old one stops working. Setting a broker inactive ends it.
- Admin invites (not brokers) still use random tokens that last 7 days.
- The broker opens `/invite/{token}` (`apps/web/src/app/(auth)/invite/[token]/page.tsx`), which calls `GET /v1/invites/:token` (name, email, phone, and the 365 email once Google has created it).
- `POST /v1/invites/:token/accept` (`apps/api/src/routes/invites.ts`): validates the token, takes the sign-in email (the 365 email once it exists, else the typed one; a placeholder must be replaced), requires a phone, sets the password, marks the email verified, moves the broker `invited → onboarding`, audits `user.invite_accepted` and `broker.status_changed`, queues a roster move if the phone changed, then signs them in and forwards the session cookie.

### 2.3 Google Workspace and GoHighLevel provisioning

Code: `apps/api/src/services/provisioning/*`. Admin UI: the **Accounts** panel on the profile (`apps/web/src/components/admin/accounts-panel.tsx`) and the status marks on the brokers table (`account-status.tsx`). Setup: `docs/DEPLOY.md` sections 8 and 9.

**The queue.** Every external account action is a row in `provisioning_tasks` (system `google` | `ghl` | `ai_roster`, action `create` | `link` | `suspend` | `unsuspend` | `remove`, status `pending` | `running` | `done` | `failed`). A partial unique index allows only one open task per broker, system and action, so queuing twice is harmless (`tasks.ts`, `enqueueTask`). Each queued task writes audit `provisioning.queued`.

**The worker** (`worker.ts`, started by `apps/api/src/server.ts` unless `PROVISIONING_WORKER=off`):

- Polls every 5 seconds; `wake()` runs it at once after a route queues work.
- Claims one task at a time with `SELECT … FOR UPDATE SKIP LOCKED`, so several api replicas never run the same task.
- Runs Google tasks before GHL and AI roster tasks (GHL needs the Google address).
- On a retryable failure (network, 408, 429, 5xx) it waits 30 s, 1 min, 2 min, 4 min (`PROVISIONING_BASE_DELAY_MS`, `PROVISIONING_MAX_ATTEMPTS = 5`), then marks the task `failed` with a plain-words `last_error` and audit `provisioning.failed`. A non-retryable failure (bad credentials, refused input) fails at once.
- `DeferTask` (e.g. GHL waiting for the Google address) postpones without counting an attempt.
- Tasks for a system that isn't configured stay pending until it is.
- Tasks stuck in `running` for 10 minutes (a crashed process) go back to `pending`.
- **Retry** on the Accounts panel (`POST /v1/admin/brokers/:id/accounts/:system/retry`) re-queues a failed task.

**Google Workspace** (`google.ts`, `handlers.ts`): a service account with domain-wide delegation impersonates `GOOGLE_ADMIN_SUBJECT` with the `admin.directory.user` scope.

- `create` looks the user up first (a retry never duplicates). Address rules: `firstname@GOOGLE_DOMAIN`; if taken, `firstname.lastname@`; then `firstname.lastname2@`, `3@`, and so on. The address is saved on `brokers.corporate_email` before Google is asked to create it, and the Google user is tagged with the broker id (externalIds).
- New users get `GOOGLE_STARTING_PASSWORD` if set (else a random password nobody sees), must change it at next login, go into `GOOGLE_ORG_UNIT`, and have the broker's phone as recovery phone.
- Once the account exists, the 365 address becomes the broker's portal login (`useAsLoginEmail`, audit `user.login_email_changed`), unless someone else already uses it.
- `link` stores the id of an existing user at the broker's `corporate_email`.
- `suspend` / `unsuspend` call Google.
- Step 10 (365 email) shows the broker their address and the starting password, with a "new temporary password" button limited to 3 a day (`apps/api/src/routes/my-accounts.ts`, audit `google.password_revealed`).

**GoHighLevel** (`ghl.ts`): API v2 at `https://services.leadconnectorhq.com`, header `Version: 2021-07-28`, agency Private Integration token (`GHL_AGENCY_TOKEN`, `GHL_COMPANY_ID`, `GHL_LOCATION_ID`).

- `create` finds the user by email (the corporate email; defers until Google has made it) or creates one in the location with role `user`.
- **GHL has no deactivate endpoint and the portal never deletes GHL users.** `suspend` does not call GHL; it audits `provisioning.ghl.manual_action_needed` and the Accounts panel shows **Manual action**: someone must deactivate the user by hand in GHL. `unsuspend` finds the same user again by email.

**Statuses shown** (`status.ts`): Not configured, Not set up, Pending, Created, Failed, Suspended, Manual action (GHL suspend). For the AI bot the "account id" shown is the roster phone (`+digits`).

**Dry-run mode** (`PROVISIONING_MODE=dry-run`, `dry-run.ts`): Google and GHL clients log instead of calling anything and return ids starting `dry-run-`. The portal still picks and saves the 365 address. The AI roster is not affected by dry-run.

**Checking the live credentials:** `pnpm provision:verify` (`apps/api/scripts/provision-verify.ts`) creates, suspends and deletes its own test users in both systems. Run by Aj only.

### 2.4 Adding the broker to the 365 Yachts AI roster

System `ai_roster`, label "AI bot" (SPEC D40, D41). Code: `apps/api/src/services/ai-roster.ts` (the client) and the roster handlers in `apps/api/src/services/provisioning/handlers.ts` (`rosterAdd`, `rosterSuspend`, `rosterUnsuspend`, `rosterRemove`).

- **On/off switch:** only when `AI_ROSTER_SYNC_ENABLED` is exactly `true` and `AI_ROSTER_API_URL` and `AI_ROSTER_API_SECRET` are set. Otherwise nothing is queued and the AI bot shows **Not configured**. Leave it off while making test accounts: the bot texts new roster entries.
- **Identity:** the broker's personal phone (`users.phone`) as digits only (`rosterPhone`). Never the CRM phone. `brokers.ai_roster_phone` records the number the portal last put on the roster.
- **Add** (on invite, add-existing, invite acceptance with a new phone, and admin phone change): `POST {AI_ROSTER_API_URL}/api/brokers` with `{ phone, name, role: "broker", email, addedAt, portalBrokerId }`. `email` is the 365 email, else the real login email, else null. `addedAt` is the broker's joining date at 17:00 UTC (noon in Florida), never later than now (`rosterAddedAt`); the bot schedules the welcome nudge and the day 30/60/90 check-ins from it. `portalBrokerId` is the portal broker id. A 409 "already on the roster - use PATCH" counts as done.
- **Phone change:** the bot can't change an entry's phone, so the next add first deactivates the old number (`DELETE`), then adds the new one.
- **Inactive:** setting a broker inactive cancels an open add and queues `suspend`: `DELETE /api/brokers/:phone`, which only deactivates (for the stored and the current number).
- **Reactivate:** queues `unsuspend`: `PATCH /api/brokers/:phone { active: true }`, or a fresh `POST` when the bot answers 404.
- **Delete:** queues `remove` with no broker and the number in `provisioning_tasks.target_phone` (cleared once done). Audit rows for it are filed against the task and keep no phone.
- **Retries:** same queue and backoff as Google and GHL. A 401 means `AI_ROSTER_API_SECRET` doesn't match the bot's `ROSTER_API_SECRET`.
- **Backfill:** `pnpm ai-roster:backfill` lists what each existing broker needs (add for every non-inactive broker with a phone, suspend for every inactive one, skip brokers already in step); `-- --apply` queues it. It is idempotent. Code: `apps/api/src/services/ai-roster-backfill.ts`, `apps/api/scripts/ai-roster-backfill.ts`, built to `apps/api/dist/ai-roster-backfill.js` for Railway (chapter 18).

### 2.5 The onboarding checklist

Seeded from `packages/db/src/seed/steps.ts` (`ONBOARDING_STEP_SEEDS`) and `packages/db/src/seed/step-guidance.ts` (`STEP_GUIDANCE`: bullets, callouts, full text, video slots, knowledge-check questions), with licensing guides in `license-paths.ts` and the tool training copy in `crm-training.ts`, `boatwizard-training.ts`, `yachtcloser-training.ts`. Stages: Start here, Paperwork, Your Florida license, Your tools. 14 active steps, positions 0 to 13.

| # | Key | Stage | Kind | Approval | What the broker does |
| --- | --- | --- | --- | --- | --- |
| 0 | `start_here` | Start here | confirm | no | Watch "Part 1: Aj walks you through the platform", tick "I've watched the walkthrough". |
| 1 | `ai_agent` | Start here | confirm | no | Watch "Part 2: Introducing Your Personal AI Agent", then **text the 365 Yachts AI**. The step ticks itself off when the AI receives the first text (2.6). |
| 2 | `photo_id` | Paperwork | upload (PDF/JPEG/PNG, 1–2 files) | yes | Driver's license (front and back) or passport. |
| 3 | `contract_nda` | Paperwork | signed in the portal (chapter 6) | yes | Read the Broker Agreement and the NDA, enter mailing address and FL license number, sign once. |
| 4 | `bio` | Paperwork | text (100–250 words) | yes | First-person bio. |
| 5 | `headshot` | Paperwork | upload (JPEG/PNG, 1 file, 600 px+) | yes | One headshot. |
| 6 | `w9` | Paperwork | upload (1–2 files) | yes | Download the IRS W-9 (link), fill it in, upload it. |
| 7 | `license_situation` | Florida license | choice | no | New license / transfer / "not sure, I'd like help" (the last emails every admin). |
| 8 | `dbpr_filing` | Florida license | upload (PDF only, 1–2) | yes | Follow the guide for the route picked at step 7 and upload the DBPR filing. Has a video slot. |
| 9 | `license_bond` | Florida license | upload (1–5) | yes | Upload license and bond proof; must answer the deposit question correctly first. |
| 10 | `email_signature` | Your tools | confirm | no | Sign in to the 365 Gmail (address and starting password shown). |
| 11 | `crm_login` | Your tools | confirm | no | Watch the CRM training to 90% (`requireVideo`), sign in to GoHighLevel. |
| 12 | `boatwizard_login` | Your tools | confirm | no | BoatWizard walkthrough and one practice search (SPEC D35). |
| 13 | `yachtcloser_login` | Your tools | confirm | no | YachtCloser walkthrough and a sample deal file (SPEC D36). |

Retired steps (`commission_tier`, `platform_logins`) stay in `onboarding_steps` with `active = false` at positions above 100 and are excluded everywhere.

**State machine** (`packages/shared/src/step-machine.ts`): statuses `todo`, `submitted`, `approved`, `changes_requested`. `submit` goes to `approved` straight away when the step needs no approval, else `submitted`. `approve` and `send_back` (needs a note) only from `submitted`. `admin_override` (Mark done) from any state to `approved`. `applyStepAction` (`apps/api/src/services/steps.ts`) applies it with an optimistic `WHERE status = from` update (409 `step_changed` on a race), versions files, and audits `step.<action>`.

**Next step** (`packages/shared/src/next-step.ts`, SPEC D1): the lowest-position `todo`, else the lowest `changes_requested`. Every step can be opened at any time (SPEC D4).

**Approvals:** admins review in `/admin/reviews` (`apps/api/src/routes/admin/reviews.ts`): Approve (email "Approved: {step}"), Send back with a note (email "Please fix and resend: {step}"), Mark done (no email). Admins can also upload on the broker's behalf (`routes/admin/uploads.ts`), which approves the step.

**Licensing route:** steps 8 and 9 have `config.paths.fromStep = "license_situation"`. The API returns the broker's step 7 answer as `pathChoice`, and the web shows the matching guide (`apps/web/src/components/broker/step-path-guide.tsx`).

**Document uploads:** chapter 14. **Contracts:** chapter 6. **Videos and knowledge checks:** step videos are uploaded MP4s only (SPEC D34); progress is tracked per broker in `step_video_progress` and a video counts as watched at 90%. Knowledge-check questions (at most 3 per step) must all be answered correctly before the step can be sent (`POST /v1/me/steps/:key/check`, SPEC D28).

### 2.6 The AI agent step (step 1) and how it completes itself

(SPEC D30, D41.) Screen: `apps/web/src/app/app/steps/[stepKey]/page.tsx` renders `AiAgentChat` (`apps/web/src/components/broker/ai-agent-chat.tsx`).

1. The main button **Text the 365 Yachts AI** is an `sms:` link to `AI_AGENT_SMS_NUMBER` with the hello message filled in: `sms:+1XXXXXXXXXX?&body=<encoded>` (`buildAiAgentSmsLink`, `packages/shared/src/sms.ts`). The message is "Hey 365 Yachts AI, it's {name}. I'm new here and doing my onboarding." (`buildAiAgentMessage`).
2. A small **Or message the AI on WhatsApp** link (to the AI's WhatsApp number, 19547381542) is shown only while `SUPPORT_WHATSAPP_NUMBER` is set. With no SMS number configured, WhatsApp becomes the main button.
3. While `PORTAL_BOT_API_SECRET` is set (`GET /v1/me` returns `aiAgent.autoCompletes: true`), the step has **no confirm box**: `canSubmit` is false and `POST /v1/me/steps/ai_agent/submit` answers 409 `completed_by_bot`.
4. When the bot receives the broker's first message, it calls `POST /v1/bot/brokers/:phone/first-contact { at }` (chapter 3). The portal approves the step (whatever its approval setting), stamps `submitted_at = at`, audits `step.completed_by_bot`, and if that was the last step, makes the broker active and sends the onboarding-complete emails.
5. Without `PORTAL_BOT_API_SECRET`, the broker ticks "I've texted the 365 Yachts AI" themselves, so nobody is stuck when the bot integration is off. Admins can always use **Mark done**.

The step copy was changed by the guarded data migration `packages/db/drizzle/0028_ai_agent_sms_step.sql` (admin edits kept).

### 2.7 Becoming active

`activateIfComplete` (`apps/api/src/services/steps.ts`) runs after every approval path (broker submit of a no-approval step, admin approve or mark done, upload on behalf, contract signing or countersigning, the bot's first contact). When every active step is approved **and the broker is `onboarding`**, it sets status `active` and `onboarded_at` to today in Florida, audits `broker.onboarded`, and the caller runs `notifyOnboardingComplete` (`apps/api/src/routes/broker-steps.ts`): "You're officially a 365 broker" to the broker (link to `/app/welcome-aboard`) and "{name} finished onboarding" to every admin. An `invited` broker is never auto-activated. The welcome screen (`/app/welcome-aboard`) shows once (`welcome_seen_at`).

### 2.8 Inactive, reactivate and delete

- **Set inactive** (`PATCH /v1/admin/brokers/:id { status: "inactive", leftAt }`; the UI sends today as `leftAt`): deletes all their sessions at once (SPEC D9), revokes open invite tokens, cancels open create/link/unsuspend tasks, queues `suspend` for Google and GHL (GHL becomes Manual action) and for the AI roster. An inactive broker can't sign in (`canLogIn`), and the bot API treats them as unknown (404).
- **Reactivate** (status back to `active`/`onboarding`; UI clears `leftAt`): cancels open suspend tasks and queues `unsuspend` for each system (the roster entry is restored with PATCH, or added again).
- **Delete** (owner only, type the full name, `DELETE /v1/admin/brokers/:id`, `apps/api/src/services/broker-deletion.ts`): in one transaction deletes the broker's audit rows, files rows, broker row (cascading steps, contracts, check-ins, training progress, persona tags), Better Auth rows and user; writes `broker.deleted` with counts only; queues the roster `remove`. Then it deletes the broker's storage prefix `brokers/{id}/`. **Google and GHL accounts are left untouched** and must be removed by hand.

### 2.9 Sequence diagram

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant Web as web
  participant API as api
  participant DB as Postgres
  participant Worker as provisioning worker
  participant Google as Google Workspace
  participant GHL as GoHighLevel
  participant Bot as 365 Yachts AI
  actor Broker

  Admin->>Web: Invite broker (name, phone, splits)
  Web->>API: POST /v1/admin/brokers
  API->>DB: users + brokers(invited) + commission_history + broker_steps(todo) + account_tokens
  API->>DB: provisioning_tasks: google create, ghl create, ai_roster create
  API-->>Admin: inviteUrl (copy / WhatsApp), invite email
  Worker->>Google: find or create firstname@ (then firstname.lastname@...)
  Google-->>Worker: user id
  Worker->>DB: brokers.corporate_email, google_user_id; login email = 365 email
  Worker->>GHL: find or create user (365 email)
  Worker->>Bot: POST /api/brokers {phone, name, role, email, addedAt, portalBrokerId}
  Broker->>Web: Open /invite/{token}, set password
  Web->>API: POST /v1/invites/:token/accept
  API->>DB: status onboarding, session
  Broker->>Web: Work through steps 0..13
  Broker->>Bot: SMS "Hey 365 Yachts AI..." (step 1)
  Bot->>API: POST /v1/bot/brokers/{phone}/first-contact {at}
  API->>DB: ai_agent step approved (step.completed_by_bot)
  Broker->>API: Submit uploads / sign agreements
  Admin->>API: Approve submitted steps
  API->>DB: last step approved: status active, onboarded_at (broker.onboarded)
  API-->>Broker: "You're officially a 365 broker"
  Bot->>API: POST /v1/bot/brokers/{phone}/checkins (day 3, 30, 60, 90)
```

---

## 3. 365 Yachts AI integration

The 365 Yachts AI is the company's WhatsApp/SMS assistant (repo `~/dev/365Yachts/AiBot`, Railway service `365-whatsapp-bot`). It talks to the portal in both directions over HTTPS with shared secrets. Nothing in this repo edits the bot; change the bot in its own repo.

### 3.1 The three secrets

| Purpose | Portal variable (api service) | Bot variable | Direction |
| --- | --- | --- | --- |
| Roster sync | `AI_ROSTER_API_SECRET` (+ `AI_ROSTER_API_URL`, `AI_ROSTER_SYNC_ENABLED=true`) | `ROSTER_API_SECRET` | portal → bot |
| Lead matching | `MATCH_API_KEY` | `PORTAL_API_KEY` | bot → portal `/api/match` |
| Bot API | `PORTAL_BOT_API_SECRET` | `PORTAL_BOT_API_SECRET` (+ `PORTAL_API_URL`, `PORTAL_BOT_TIMEOUT_MS`) | bot → portal `/v1/bot` |

The bot's `PORTAL_API_URL` must point at the portal api. The api only gets a public domain for the bot. The web domain also works, because web proxies `/v1/*` to the api, but `/api/match` is not proxied, so give the bot the api's domain.

### 3.2 Portal → bot: the roster API

Client: `apps/api/src/services/ai-roster.ts` (`createAiRosterClient`), driven by the provisioning worker (2.4). Every call sends `Authorization: Bearer <AI_ROSTER_API_SECRET>`, JSON, with a 10 second timeout.

| Call | When | Body / answer |
| --- | --- | --- |
| `POST /api/brokers` | add | `{ phone, name, role: "broker", email, addedAt, portalBrokerId }`. 201 created, 200 `{ reactivated: true }` when an inactive entry is re-added, 409 "This phone is already on the roster - use PATCH to edit it." (treated as done). A name clash is a different 409 and fails the task. |
| `PATCH /api/brokers/:phone` | unsuspend | `{ active: true }`. 404 means the bot has no entry: the portal POSTs instead. The bot never lets PATCH change the phone. |
| `DELETE /api/brokers/:phone` | suspend, remove, phone change | Only deactivates. 404 means no entry (counts as nothing to do); an already-inactive entry answers 200 `{ alreadyInactive: true }`. |
| `GET /api/brokers` | Test connection (Overview → Integrations → AI bot) | Counts active entries. |

Errors become `ProvisioningError`s: 408/429/503/5xx and network errors are retried by the queue; 401 means the secrets don't match; other 4xx fail at once with the bot's message on the Accounts panel.

### 3.3 Bot → portal: the bot API (`/v1/bot`)

Route file: `apps/api/src/routes/bot.ts`. Services: `apps/api/src/services/bot.ts` (finding the broker, onboarding progress, first contact) and `apps/api/src/services/checkins.ts`. Contract schemas: `packages/shared/src/api-bot.ts`. The bot's client is `AiBot/portalBot.js`.

**Auth.** `Authorization: Bearer <PORTAL_BOT_API_SECRET>`, compared in constant time over SHA-256 hashes (`secretsMatch`, `apps/api/src/services/secrets.ts`). Unset secret: every route answers 503 `bot_api_not_configured`. Missing or wrong secret: 401. A session cookie does not count. The routes are skipped by the CSRF Origin check (`plugins/origin-check.ts`) because they use no cookie.

**Finding the broker.** `:phone` is the broker's personal phone, digits only (e.g. `18436973736`). The portal matches `regexp_replace(users.phone, '\D', '', 'g')`, never `brokers.crm_phone`. An unknown phone, or a broker whose status is `inactive`, is 404 `not_found` (the bot never gets an inactive broker's data). Two non-inactive brokers with the same phone is 409 `phone_not_unique`.

**`GET /v1/bot/brokers/:phone/onboarding`**

```json
{
  "brokerId": "uuid",
  "firstName": "Dana",
  "status": "onboarding",
  "onboarded": false,
  "currentStep": { "position": 1, "title": "Introducing your personal AI agent" },
  "stepsDone": 1,
  "stepsTotal": 14
}
```

`onboarded` is true when the status is `active`. `currentStep` is the next step to do (`findNextStep`) or null. `stepsDone` counts approved steps.

**`POST /v1/bot/brokers/:phone/first-contact`** with body `{ "at": "<ISO 8601 date-time>" }`

- Approves the broker's `ai_agent` step, whatever its `needs_approval` setting (this step only), with `submitted_at = at` (clamped to now), `reviewed_at = now`, no reviewer.
- Audit `step.completed_by_bot` (actor null, entity the broker_step).
- Runs `activateIfComplete`; if it was the last step, the broker becomes active and the onboarding-complete emails go out.
- Idempotent: an already-approved step changes nothing.
- Answers `{ ok: true, stepCompleted, alreadyCompleted, onboardingComplete }`. A bad `at` is 400 `validation_error`.

**`POST /v1/bot/brokers/:phone/checkins`** with body

```json
{ "kind": "checkin_day3", "sentAt": "2026-11-15T14:00:00.000Z", "replyText": "All good", "sentiment": "positive", "escalated": false }
```

- `kind`: `welcome_nudge` | `checkin_day3` | `checkin_day30` | `checkin_day60` | `checkin_day90`.
- `sentiment`: `positive` | `needs_help` | `negative` | `unclassified` (the bot uses `unclassified` when its classifier fails) or null.
- `sentAt`, `replyText` (max 4000 characters, trimmed), `sentiment` may be null or left out; `escalated` defaults to false.
- Upserts `broker_checkins` on (broker, kind). Fields sent as null or left out keep what was stored; `escalated` stays true once any report said so (the bot's outbox can deliver an older report after a newer one).
- Audit `checkin.recorded` (actor null, entity the broker, `after` = the stored record).
- Answers `{ ok: true, checkin: { kind, sentAt, replyText, sentiment, escalated, updatedAt } }`.

**How the bot sends these** (from `AiBot/portalBot.js`, for reference): POSTs go through the bot's own `portal_outbox` table with backoff (1 minute doubling, capped at 6 hours, at most 15 attempts). Any 4xx other than 408 and 429 is permanent and not retried, so a 404 (unknown or inactive broker) drops the report. The bot reports first contact only for roster entries that have `lifecycle_enabled` or a `portal_broker_id`.

### 3.4 Check-ins as seen from the portal

The bot's lifecycle engine (`AiBot/lifecycle.js`, `AiBot/lifecycleRules.js`) texts each broker by **SMS only**. What each message is:

| Kind | When the bot sends it |
| --- | --- |
| `welcome_nudge` | 3 days after the roster `addedAt`, only while the broker has never messaged the AI. |
| `checkin_day3` | 3 days after the broker's first message to the AI. |
| `checkin_day30` | 30 days after `addedAt`. |
| `checkin_day60` | 60 days after `addedAt`. |
| `checkin_day90` | 90 days after `addedAt`. |

Bot-side rules: sends only Monday to Friday, America/New_York, in a window 120–180 minutes after the morning digest (`LIFECYCLE_DIGEST_TIME`, default 09:00), under a daily cap (`PROACTIVE_DAILY_CAP`, default 2); a weekend due date moves to Monday; messages more than `LIFECYCLE_STALE_DAYS` (14) overdue are skipped; no reply within 2 business days escalates to leadership (`LIFECYCLE_ESCALATE_TO`); replies are classified by Claude (`LIFECYCLE_MODEL`). `LIFECYCLE_ENABLED=true` is the bot's kill switch: nothing is sent or escalated without it.

What the portal stores: one `broker_checkins` row per broker and kind (chapter 17). What it shows:

- **Profile → Check-ins** (`apps/web/src/components/admin/checkins-panel.tsx`): a timeline of the five kinds in send order, each with "Sent {date}", the state ("Not sent yet", "Skipped" when reported with no `sentAt`, "Sent, no reply yet", "Replied"), the reply quoted, a sentiment pill (Positive green, Needs help amber, Negative red, Not classified grey) and an **Escalated** badge. Kinds not reported yet show when they would be sent. Data: `checkins` on `GET /v1/admin/brokers/:id`, built by `checkinTimeline` in `packages/shared/src/checkins.ts`.
- **Brokers list:** a red warning icon next to the name when the broker's **latest** check-in (by `sentAt`, else last report time) was `negative` or escalated (`checkinAlert` on each row of `GET /v1/admin/brokers`, from `loadCheckinAlerts` / `checkinNeedsAttention`).
- Check-ins are admin only; no broker route returns them.

### 3.5 Bot → portal: lead matching

`POST /api/match` and `POST /api/match/:matchId/choice`, with `MATCH_API_KEY`. See chapter 8.

---

## 4. Auth, sessions, roles and permissions

### 4.1 Better Auth

- Setup: `apps/api/src/auth.ts` (`createAuth`). Email + password only, `disableSignUp: true` (every account comes from an invite), passwords 8–128 characters, UUID ids, Drizzle adapter on `users`, `sessions`, `accounts`, `verifications` (`packages/db/src/schema/auth.ts`). `users.role` and `users.phone` are Better Auth additional fields that clients can't set.
- `baseURL = WEB_ORIGIN`, `basePath = /api/auth`, `trustedOrigins = [WEB_ORIGIN]`. Secure cookies and Better Auth's rate limit are on only in production.
- Sessions last 30 days and refresh once a day.
- A `session.create.before` hook refuses inactive brokers (`ACCOUNT_INACTIVE`).
- Mounted by `apps/api/src/routes/auth.ts` on `/api/auth/*`. The web uses `POST /api/auth/sign-in/email` (login form) and `POST /api/auth/sign-out`.

### 4.2 Roles

`USER_ROLES = broker | admin | owner` (`packages/shared/src/constants.ts`). Helpers in `packages/shared/src/permissions.ts`:

- `isAdminRole(role)`: admin or owner.
- `canManageAdmins(role)`: owner only. In practice it gates deleting a broker; any admin may invite admins.
- `canAccessBroker(actor, brokerUserId)`: admins, or the broker themselves (used for file downloads).
- `canLogIn({ role, brokerStatus })`: false only for an inactive broker.

The owner is created by the seed or the release from `SEED_OWNER_NAME`, `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`. Admins are invited (`POST /v1/admin/admins`, or `pnpm admin:invite -- --name … --email …`, which prints the link and sends no email).

### 4.3 How a request is authorised

- `registerAuthGuard` (`apps/api/src/plugins/auth-guard.ts`) resolves `request.actor = { userId, role, name, email, brokerId, brokerStatus, sessionId }` on every `/v1/*` request. If the user may no longer log in (inactive broker), it deletes their sessions and treats them as anonymous (SPEC D9).
- Hooks: `requireUser` (401), `requireBroker` (403 "This page is for brokers."), `requireAdmin` (403). All `/v1/admin/*` routes are registered in one scope whose first hook is `requireAdmin` (`apps/api/src/routes/admin/index.ts`). Broker routes always use the actor's own broker id, never one from the URL.
- `registerOriginCheck` (`plugins/origin-check.ts`): a non-GET `/v1/*` request whose `Origin` header is present and isn't `WEB_ORIGIN` gets 403. Requests with no Origin (server to server) pass. `/v1/bot/*` is skipped.
- API-key routes: `/api/match*` (`MATCH_API_KEY`, Bearer or `X-API-Key`) and `/v1/bot/*` (`PORTAL_BOT_API_SECRET`, Bearer). Both compare in constant time.
- Errors (`apps/api/src/errors.ts`, `plugins/error-handler.ts`) are always `{ error, message, issues? }`: 400 `validation_error`, 409 for step transition errors, the `HttpError` status otherwise, 500 `internal_error`.

### 4.4 Invites and password reset

- Tokens: `apps/api/src/services/account-tokens.ts` and `packages/shared/src/node/tokens.ts`. Only the SHA-256 hash is stored. Broker invites are permanent and derived (2.2); admin invites last 7 days; password resets last 24 hours. Issuing a new token revokes older open ones of the same purpose. Using one is an atomic `used_at` update (410 `link_used` / `link_expired`).
- `POST /v1/password-reset/request` always answers 202 and only sends the email when the user exists, may log in and has a password (audit `user.password_reset_requested`). `POST /v1/password-reset/:token` sets the password and deletes all the user's sessions (`user.password_reset`). Admins can send a reset link from the profile (`POST /v1/admin/brokers/:id/reset-password`).

### 4.5 The web side

There is no Next middleware. `apps/web/src/lib/server-api.ts`: `serverGet` forwards cookies to the api and redirects to `/login` on 401 and `/` on 403; `requireMe()` is `GET /v1/me` cached per request. Layout guards: `app/admin/layout.tsx` sends brokers to `/app`; `app/app/layout.tsx` sends non-brokers to `/admin`; `app/page.tsx` routes by role.

---

## 5. Admin broker management

Routes: `apps/api/src/routes/admin/brokers.ts`, `overview.ts`, `reviews.ts`, `uploads.ts`, `accounts.ts`. Queries: `apps/api/src/services/brokers.ts`. Screens: `apps/web/src/app/admin/*`, components in `apps/web/src/components/admin/*`.

### 5.1 Statuses, levels and dates

- **Statuses** `invited | onboarding | active | inactive` (`BROKER_STATUSES`). Transitions: created `invited` (or `active` via add-existing onboarded) → `onboarding` when the invite is accepted → `active` when every step is approved (2.7) → `inactive` / back by an admin. The API does not enforce a state machine on admin edits (see Known gaps).
- **Levels** `junior | senior`. Labels only: used in filters, counts, the welcome screen and coaching; no logic depends on level.
- **Dates** on `brokers`: `joined_at` (date, default today), `onboarded_at` (set on activation), `left_at` (set when made inactive). Checks: `left_at >= joined_at`, `onboarded_at >= joined_at` (400 `invalid_dates`, plus DB CHECK constraints). Tenure and days-to-onboard come from the `broker_metrics` view.

### 5.2 The brokers list (screen 3b)

`GET /v1/admin/brokers?status=&level=&search=` (`brokerListQuerySchema`). Search is a case-insensitive match on name, email and persona text. Sorted onboarding, invited, active, inactive, then newest joined. Each row: the `broker_metrics` view fields (`toBrokerListRow`), the 365 email, account status per system (`accounts.google|ghl|ai_roster`), training summary (`broker_training_metrics`) and `checkinAlert`. Plus `counts` per status.

The page (`apps/web/src/app/admin/brokers/page.tsx`) shows level, status, joined and onboarded dates, tenure, both splits, onboarding progress, training, CRM phone, G/GHL/AI marks and the check-in warning icon; filters live in the URL; CSV export (`apps/web/src/lib/csv.ts`); Invite and Add existing dialogs; the owner's Remove button.

### 5.3 The profile (screen 3c)

`GET /v1/admin/brokers/:id` returns: broker details (name, visible email, phone, level, status, dates, current splits, 365 email, CRM phone, `hasLogin`, `inviteUrl`), metrics, persona (admin only), every step with label, tone, attempts, dates, reviewer, note, form data and every file version, `commissionHistory`, and `checkins`.

The page (`apps/web/src/app/admin/brokers/[id]/page.tsx`) shows: header with `BrokerControls` (level and status menus, resend invite, reset link, remind, copy/WhatsApp invite), stat tiles, `CommissionEditor`, `ContractsPanel`, the onboarding record with `StepActions` (review, upload on behalf, mark done), files, `AccountsPanel` (365 email, Google, GHL, AI bot, CRM phone, personal phone), `PersonaPanel`, `PersonaTagsPanel`, `TrainingPanel`, `CheckinsPanel`, and for the owner the Delete section.

### 5.4 Admin actions on a broker

| Action | Route | Effect |
| --- | --- | --- |
| Edit level, status, dates, CRM phone, personal phone | `PATCH /v1/admin/brokers/:id` | Inactive/reactivate side effects in 2.8; a changed personal phone queues a roster move. Audit `broker.status_changed` or `broker.updated`. |
| Change commission | `POST /v1/admin/brokers/:id/commission` | Chapter 6. |
| Replace invite link | `POST /v1/admin/brokers/:id/invite-link` | 409 `broker_inactive` / `already_signed_up`. |
| Email the invite | `POST /v1/admin/brokers/:id/resend-invite` | Same link. 409 `no_email` for a placeholder email. Audit `broker.invite_resent`. |
| Send a reset link | `POST /v1/admin/brokers/:id/reset-password` | 24-hour link. Audit `user.password_reset_sent`. |
| Remind | `POST /v1/admin/brokers/:id/remind` | Only while onboarding. Emails a reminder for their next step. Audit `broker.reminded`. |
| Save persona | `PUT /v1/admin/brokers/:id/persona` | Chapter 7. |
| Delete | `DELETE /v1/admin/brokers/:id` | Owner only, typed name. 2.8. |
| 365 email / link accounts / retry | `PUT …/corporate-email`, `POST …/accounts/link`, `POST …/accounts/:system/retry` | 2.3. |

### 5.5 Overview and reviews

- `GET /v1/admin/overview` (screen 3a): counts (active, junior, senior, onboarding, stuck, waiting review), average days to onboard over the last 10 onboarded brokers, the review queue, and the in-progress list with each broker's next step and "stuck" flag (onboarding and idle 4+ days, `STUCK_AFTER_DAYS`, `packages/shared/src/metrics.ts`). The page also shows the training "needs a hand" list, the company-signature banner and the Integrations panel with Test connection.
- `GET /v1/admin/reviews` and `/admin/reviews/[brokerStepId]` (screen 3d): submitted steps of non-inactive brokers, oldest first, with file previews (5-minute links) and Approve / Send back / Mark done.
- `/admin/steps/[key]`: the step editor (titles, intro, summary, bullets, callouts, full text, MP4 video slots, knowledge-check questions; `apps/api/src/routes/admin/steps.ts`). Step config, kind, approval and position can only change through the seed or a migration.
- `/admin/admins`: the admins list and invites (`apps/api/src/routes/admin/admins.ts`).
- `/admin/account`: your own profile and the company signature (chapter 6).

---

## 6. Commission splits, contracts and e-signature

### 6.1 Commission splits and history (SPEC D27, D29)

- Each broker has two splits, stored as the **broker's** whole percentage (0–100): **in-house** (deals from leads 365 assigns; tiers 30/40/50) and **self-generated** (tiers 30/40/50/60/70/80). Anything else is "Custom %". The house share is `100 − pct` and is never stored. Code: `packages/shared/src/commission.ts`.
- History lives in `commission_history` (one row per change: `in_house_pct`, `self_generated_pct`, `effective_from`, `changed_by`, `note`). The current split is the newest row by `effective_from DESC, created_at DESC` (`currentCommission`, `packages/db/src/commission.ts`). The `broker_metrics` view exposes it as `in_house_pct` / `self_generated_pct`.
- The legacy columns `brokers.in_house_split`, `self_generated_split` and `commission_tier` are no longer read or written by the app.
- **Changing it:** `POST /v1/admin/brokers/:id/commission { inHouseSplit, selfGeneratedSplit, effectiveFrom?, note? }`. `effectiveFrom` can't be in the future (`future_effective_date`) or before `joined_at` (`invalid_dates`). Adds a history row, audits `broker.commission_changed`, voids agreements that aren't countersigned yet (`voidOpenContracts`) and, if the broker had signed, emails "Please sign your agreements again". If a fully signed or signed-outside agreement exists, the reply carries `warning: "Section 1.7: split changes need a signed addendum."` (`SPLIT_ADDENDUM_WARNING`), which the editor shows. Addenda themselves are not built.
- Splits are also set at invite (required, note "Set at invite"), at add-existing (optional, "Set when added") and by the importer ("Imported").

### 6.2 Contracts and e-signature (step 3, SPEC D31)

Code: `apps/api/src/services/contracts/*` (`service.ts`, `pdf.ts`), `apps/api/src/routes/contracts.ts` (broker), `apps/api/src/routes/admin/contracts.ts` (admin), `packages/db/src/contracts.ts` (`voidOpenContracts`), shared rules in `packages/shared/src/contracts.ts`. UI: `apps/web/src/components/contracts/*` and `apps/web/src/components/admin/contracts-panel.tsx`.

**Templates.** Two documents: `broker_agreement` (Broker Independent Contractor & Commission Agreement, 6 pages) and `mutual_nda` (Mutual Non-Disclosure & Non-Compete, 2 pages). PDFs, field maps (`*.fields.json`) and the Carlito font live in `docs/templates/contracts/`. The seed (`packages/db/src/seed/contract-templates.ts`) loads them into `contract_templates`; a changed PDF or field map becomes a new active version. `CONTRACT_TEMPLATES_DIR` overrides the folder. Missing templates: the release log says "NOT FOUND" and signing answers 409 `templates_missing`.

**Broker signing flow:**

1. `GET /v1/me/contracts` lists the two documents; opening each (`GET /v1/me/contracts/:key/preview?mailingAddress&floridaLicenseNo`) renders the filled PDF and records `viewed_at` (`contract.viewed`).
2. `POST /v1/me/contracts/sign` (with a drawn signature PNG, max 400 KB, and the e-sign consent text) is refused unless the step is todo or sent back, splits are set (`commission_missing`), the broker has a phone (`phone_missing`) and both documents were opened (`open_both_documents`).
3. It saves the mailing address and license number on `brokers`, stores the unsigned PDF, broker-signed PDF and signature PNG with SHA-256 hashes under `brokers/{id}/contract_nda/contracts/{docId}/…`, sets each document `broker_signed` (`contract.signed`) and submits step 3.
4. If the company signer has an active stored signature with **auto-sign** on, it countersigns at once: company signature and date, a "Signature certificate" page, the final PDF, status `fully_signed` (`contract.company_signed`), step 3 approved, the final PDFs attached as step files, and `activateIfComplete`.
5. Emails (`sendSigningEmails`): the broker gets "Your signed Broker Agreement and NDA" (PDFs attached) or "We received your signed agreements"; the signer (or every admin) gets "{name} signed their agreements: countersignature needed".

**Admin side:**

- Company signature: `GET/PUT/PATCH /v1/admin/company-signature` (only the user whose email is `COMPANY_SIGNER_EMAIL` may set it; must tick the authorization; `PATCH` turns auto-sign on or off). Without `COMPANY_SIGNER_EMAIL`, contract routes fail with `no_company_signer`.
- `POST /v1/admin/brokers/:id/contracts/countersign`: signer only, both documents `broker_signed`.
- `POST /v1/admin/brokers/:id/contracts/void { reason }`: voids every non-voided document (even fully signed), resets step 3 to todo with "Please sign again: {reason}" (`step.reset`) and emails the broker.
- `POST /v1/admin/brokers/:id/contracts/:key/outside`: upload an agreement signed on paper (`signed_outside`, `outside_signed_on`). Once both are fully signed or signed outside, step 3 is marked done.
- Approving step 3 while a document is still `broker_signed` is refused (409 `countersign_required`). Sending step 3 back voids open documents but keeps the note.
- Downloads: `GET /v1/admin/contracts/:id/download-url` (audited `contract.downloaded`), broker side `GET /v1/me/contracts/:id/download-url?version=unsigned|broker_signed|final|outside`.

**Statuses:** `pending`, `broker_signed`, `fully_signed`, `signed_outside`, `voided`.

---

## 7. Personas and persona-tag extraction

- **The persona** is free text in `brokers.persona_md` (with `persona_updated_at`, `persona_updated_by`). Template: `docs/templates/persona-template.md`. It is **admin only**; broker routes never return it (CLAUDE.md Rule 6). Saved with `PUT /v1/admin/brokers/:id/persona` (empty text is stored as null, audit `broker.persona_updated`).
- **Tags.** After a save, `background.run("persona-tags", refreshPersonaTags)` (`apps/api/src/services/persona-tags.ts`) asks Claude to extract structured tags into `broker_persona_tags` (one row per broker): background tags (controlled list, with military branch), story keywords, boat types, price bands, buyer types they click with, strengths, avoid notes, languages with fluency, follow-up style, response speed, channels, selling style, max leads per week (1–50), availability text and do-not-mention topics. Allowed values: `packages/shared/src/matching/tags.ts`.
- **Claude call** (`apps/api/src/services/match/claude.ts`, `extractPersonaTags`): `@anthropic-ai/sdk` `beta.messages.parse` with a Zod structured-output schema, model `MATCH_MODEL` (default `claude-opus-5-5`), server-side refusal fallback, effort medium, 90 s timeout. The prompt says: use only what is stated, null rather than guess, keep do-not-mention topics out of every other field; the persona is wrapped in `<persona>` and treated as data. Without `ANTHROPIC_API_KEY` extraction is off (`no_ai`).
- **Refresh rules:** unchanged text (same `source_hash`, SHA-256 of the normalised persona) is skipped; an emptied persona clears the tags; a failure keeps the old tags and stores `extraction_error`; a persona edited while extracting discards the result (`superseded`). Audits: `persona_tags.extracted`, `persona_tags.extract_failed`, `persona_tags.cleared`, `persona_tags.overrides_updated`.
- **Overrides:** `manual_overrides` (jsonb) always win and survive re-extraction. Profile panel "Matching tags" (`apps/web/src/components/admin/persona-tags-panel.tsx`) has Re-extract, Edit tags and Use extracted. Routes: `GET/PATCH /v1/admin/brokers/:id/persona-tags`, `POST …/persona-tags/refresh`, `POST /v1/admin/persona-tags/backfill`.
- **Backfill:** `pnpm match:backfill` (`-- --force` redoes all; needs `ANTHROPIC_API_KEY`), `apps/api/scripts/persona-tags-backfill.ts`, 3 brokers at a time.
- **Sample data:** `pnpm db:seed -- --match-samples` adds six fictional brokers with fixture tags (`extraction_model = "seed-fixture"`), never in production.

---

## 8. Lead-to-broker matching

(SPEC D37.) The 365 Yachts AI asks which brokers should get a lead, e.g. when leadership texts "match John Smith".

**Auth:** `MATCH_API_KEY` (at least 24 characters) as `Authorization: Bearer` or `X-API-Key`, constant-time compare; unset answers 503 `matching_not_configured`. The routes are outside `/v1`, so no cookie or Origin check, and web does not proxy them. Route file `apps/api/src/routes/match.ts`; engine `apps/api/src/services/match/engine.ts`; scoring `packages/shared/src/matching/scoring.ts`; contract `packages/shared/src/matching/lead.ts` and `api.ts`.

**`POST /api/match`**

```text
request:  { contactId (1-200), name (1-200), budget? (number or "$750k" / "1.2M" / "500k-1M"),
            boat_type?, location?, language?, priority? ("Buy Now"|"Active"|"Nurture"|"Low Priority"|"On Hold"),
            hot? (default false), lead_background? (<=4000), notes? (<=4000), topN? (1-20, default 4) }
response: { matchId, brokers: [{ id, name, score 0-100,
            breakdown: { fit, performance, availability } (each number or null),
            reasons: string[] (<=2), flags: ("health_not_live"|"no_persona")[], ghlUserId? }] }
```

**`POST /api/match/:matchId/choice`**: `{ brokerId?, pickedBy?, timestamp?, brokerName?, ghlUserId?, offList? }` → `{ ok, matchId, brokerId, fromRecommendations, offList, chosenAt }`. The broker is resolved by portal id or by a unique `brokers.ghl_user_id`. Unknown `matchId` is 404; a well-formed choice is always recorded (`match.choice_recorded`).

**How scoring works:**

1. Candidates: brokers `active` or `onboarding` with their effective tags. Picks in the last 7 and 14 days come from `match_log` choices.
2. Hard filters (excluded brokers are logged, not returned): not active; doesn't speak the lead's language (basic fluency doesn't count; unknown passes only for English); doesn't cover the lead's price band or boat type (unknown coverage passes, flagged); at weekly capacity.
3. **Fit** (weight 45): background 60, buyer type 10, boat type 15, price band 15 within fit. Background comes from one Claude call over all candidates (`judgeFit`, brokers sent as anonymous refs `B1..Bn`, never the do-not-mention list), falling back to tag overlap.
4. **Performance** (35): the broker's health score from coach-api (`HEALTH_SOURCE`, chapter 11), or null.
5. **Availability** (20): `100 × (1 − min(1, picks14d / (2 × weekly cap)))`, or null with no cap.
6. Factors with no data are dropped and the weights renormalised.
7. **Follow-up modifier** (up to ±`follow_up_points`, default 10) for urgent leads (hot, Buy Now, Active): chaser +1, consistent +½, light_touch −½, wait_for_lead −1, blended with the health follow-up score when live. Nurture leads get no penalty.
8. Up to two reasons per broker, never touching the do-not-mention list.

**Weights:** `match_weights` rows (newest applies; defaults fit 45, performance 35, availability 20, follow-up 10), `GET/PUT /v1/admin/match/weights` (`match.weights_updated`). **Log:** every match goes to `match_log` with the request, full per-factor detail (no names), exclusions, weights, health source, fit method and the later choice.

**Try it locally:** `pnpm db:seed -- --match-samples`, set `MATCH_API_KEY` (optionally `HEALTH_SOURCE=mock`), `pnpm dev`, then `pnpm match:sample-leads` (three fictional leads; `apps/api/scripts/match-sample-leads.ts`).

---

## 9. Training

(Phase G in SPEC, D28.) Training opens only when the broker is `active`.

- **Tables** (`packages/db/src/schema/training.ts`): `chapters` (volume, code, pass mark default 80, questions per attempt default 8, retake policy `reread` | `immediate`, status `draft` | `live` | `coming_soon`), `lessons` (Markdown body, bullets, callouts, read minutes), `lesson_videos` (one per lesson; uploaded MP4 or YouTube/Loom/Vimeo embed), `lesson_progress`, `questions` + `question_options`, `quiz_attempts` + `attempt_answers`.
- **Rules** (`packages/shared/src/training/rules.ts`): chapters unlock in order (each needs the previous one passed); a lesson completes on "mark read", "mark watched", or 90% of an uploaded video (10-second heartbeats); a quiz draws `questions_per_attempt` random active questions; score = round(correct/total × 100), pass at the chapter's pass mark; after a failed attempt with policy `reread`, every lesson behind a missed question must be re-read before a retake, unless an admin allows a retake.
- **Broker routes** (`apps/api/src/routes/training.ts`, service `apps/api/src/services/training.ts`): `GET /v1/me/training`, chapter and lesson pages, `POST …/lessons/:id/complete`, `POST …/lessons/:id/progress`, `GET …/lessons/:id/video-url`, `POST …/chapters/:id/attempts`, `GET/PUT/POST …/attempts/:id[/answers|/submit]`. Correct answers are never shown before submit. Only `live` Volume One chapters are served.
- **Admin routes** (`apps/api/src/routes/admin/training.ts`, screens `/admin/training/*`): chapters CRUD, publish (needs a lesson and a question) / unpublish, lessons CRUD and order, lesson video upload (multipart, needs `STORAGE_UPLOAD_MODE=direct`) or embed, questions (2–6 options, exactly one correct; answered questions are archived instead of deleted), per-broker panel, allow-retake, overview (average first-attempt score, brokers who need a hand: failed twice, or 7+ days without training). Every change audits `training.*`.
- **Content:** `packages/db/src/seed/training-content.ts`. Volume One is one chapter, code `I`, "How you get paid & measured", 5 lessons and 22 questions. Volume Two is nine `coming_soon` placeholders. The seed only adds chapters whose code is missing; in production they are added as drafts and must be published by an admin.
- **Not training chapters:** the CRM, BoatWizard and YachtCloser training are onboarding steps 11–13 (chapter 2).
- **View:** `broker_training_metrics` (chapter 10).

---

## 10. Broker metrics views and shared SQL

Broker numbers come from SQL views, never from stored copies (CLAUDE.md Rule 4). Both views are hand-written SQL in migrations and declared in `packages/db/src/schema/views.ts` with `.existing()`.

**`broker_metrics`** (migrations 0001, 0008, 0013; columns are only ever appended so outside readers don't break):

| Column | Meaning |
| --- | --- |
| `broker_id`, `name`, `email`, `level`, `status`, `is_active` | From `brokers` and `users` (`email` shows the `@invite.invalid` placeholder for brokers invited without one). |
| `joined_at`, `onboarded_at`, `left_at` | Dates. |
| `days_to_onboard` | `onboarded_at − joined_at`. |
| `tenure_days` | `COALESCE(left_at, today in America/New_York) − joined_at`. |
| `steps_total`, `steps_approved`, `steps_waiting_review` | Over active onboarding steps only. |
| `last_activity_at` | Latest of step submission, review, or file upload. |
| `in_house_pct`, `self_generated_pct` | Current commission split (newest `commission_history` row). |
| `crm_phone` | `brokers.crm_phone`. |

**`broker_training_metrics`** (migration 0003): `broker_id`, `chapters_total`, `chapters_passed`, `avg_best_score`, `avg_first_attempt_score`, `quiz_attempts`, `last_training_at`, over live Volume One chapters and submitted attempts only.

**Sharing with other platforms.** Migration 0001 creates the NOLOGIN role `metrics_reader` with `SELECT` on `broker_metrics`; 0003 adds `broker_training_metrics`. `pnpm db:metrics-user` (`packages/db/scripts/metrics-user.ts`, `packages/db/src/metrics-user.ts`) creates or resets a login role from `METRICS_READER_USER` (default `metrics_login`) and `METRICS_READER_PASSWORD` (16+ characters) and grants it `metrics_reader`. Give that login to Metabase, Google Sheets or other platforms (SPEC D18); it can read only the two views.

Inside the app: the brokers list, profile and CSV read `broker_metrics` (`apps/api/src/services/brokers.ts`); `GET /v1/admin/metrics` returns its rows. Date maths for screens is in `packages/shared/src/metrics.ts` (`formatTenure`, `averageDaysToOnboard` over the last 10, `stuckDays` with `STUCK_AFTER_DAYS = 4`).

---

## 11. Coaching and coach-api

(SPEC D38, D39.) **coach-api is a separate service** that pulls activity from GoHighLevel and calls, scores each broker weekly and writes snapshots into the `coach` schema of the same Railway Postgres. The portal reads them through `COACH_DATABASE_URL`, connecting as coach-api's `coach_portal` role. Without it, coaching routes answer 503 `coaching_not_configured` and the web shows "Not connected". One shared connection (max 3) is opened in `apps/api/src/app.ts` and used by both coaching and match health.

**Tables used** (`apps/api/src/services/coaching/store.ts`, all parameterised):

| Table | Access | What for |
| --- | --- | --- |
| `coach.weekly_snapshot` | read | Score, coverage, provisional flag, metrics jsonb, focus areas, trend, context per broker (`broker_id` = portal broker id) and week. Up to 26 weeks. |
| `coach.config` | read | The playbook (rules version). |
| `coach.leads` | read | Lead names for drill-downs. |
| `coach.excuse_checks` | read | Misses the AI thinks were excused. |
| `coach.excuse_decisions` | insert | Admin confirms or rejects an excuse. |
| `coach.manager_pulse` | read + upsert | Weekly engagement / attitude / support-needed notes. |
| `coach.metric_targets` (+`_changes`) | read + update/insert | Target per metric. |
| `coach.score_split` (+`_changes`) | read + update/insert | Results vs behaviour weight (rules v12+). |
| `coach.consistency_cadence` (+`_changes`) | read + update/insert | Follow-up rhythm per lead tier (rules v17+). |
| `coach.topic_overrides` | read + insert | The 1:1 topic an admin set. |

The portal never creates `coach.*` tables. Grants are managed in coach-api.

**Metrics** (`packages/shared/src/api-coaching.ts`, `COACHING_METRICS`): behaviour metrics `speed_to_follow`, `on_time_touches`, `follow_consistency`, `next_step_coverage`, `call_quality`, `responsiveness`, `promises_kept`; results metrics `showing_booked`, `closes`, `closed_value`, `pipeline_movement` (plus `showing_performed` in drill-downs). The **score is computed by coach-api only**. Bands: ≥80 On track, ≥65 Needs attention, else At risk; Provisional and No score.

**Follow-up cadence (rules v17):** `follow_consistency` holds each lead to its tier's rhythm in working days (defaults Buy Now 4, Active 7, Nurture 14, Low Priority / On Hold / Long Term 30), with a grace limit. Admins edit `limitDays` and `graceDays` (1–90, grace ≥ limit) per tier on `/admin/coaching/targets` (`PUT /v1/admin/coaching/cadence/:tier`, audit `coaching.cadence_changed`).

**Needs a 1:1:** a full (non-provisional) score with any metric off target, or a trend 10+ points below the 4-week average (`packages/shared/src/coaching-one-on-one.ts`). The 1:1 topic is an admin override, else a results review, else the first slipping behaviour metric.

**Routes** (`apps/api/src/routes/admin/coaching.ts`): overview (`?week=`), broker page, metric drill-down (with GHL links built from `GHL_LOCATION_ID`), excuse decisions, pulse, topic, targets, score split, cadence. Audits `coaching.*`. Broker route `GET /v1/me/coaching` (`routes/me-coaching.ts`) is off unless `COACHING_BROKER_VIEW=true` and no web page calls it yet.

**Screens:** `/admin/coaching` (team totals, Needs a 1:1, table with drill-down dialogs), `/admin/coaching/[id]` (score, focus areas, metrics with sparklines, excuses, stale leads, topic and pulse forms), `/admin/coaching/targets`.

**Health for matching** (`apps/api/src/services/match/health.ts`): `HEALTH_SOURCE=none` (default, all null), `mock` (stable fake scores from the email hash; refused in production) or `coach` (latest `weekly_snapshot` week: health = `score`, follow-up = `on_time_touches` share × 100).

---

## 12. Audit log

- Table `audit_log`: `id`, `actor_user_id` (null for the system, the bot, migrations), `action`, `entity_type`, `entity_id`, `before` jsonb, `after` jsonb, `created_at`. Indexed on (entity_type, entity_id) and created_at.
- Writer: `writeAudit(tx, entry)` in `apps/api/src/services/audit.ts`, always inside the same transaction as the change (CLAUDE.md Rule 4). Data migrations insert audit rows directly from SQL.
- Entity types: broker, broker_step, onboarding_step, file, user, account_token, chapter, lesson, question, quiz_attempt, contract_document, company_signature, match, match_weights, provisioning_task.
- There is no admin screen to browse it; query it in SQL. The only reader in the app counts today's `google.password_revealed` rows (3 a day limit).

**Actions and where they are written:**

| Group | Actions | Written in |
| --- | --- | --- |
| user | `user.invite_accepted`, `user.password_reset_requested`, `user.password_reset`, `user.password_reset_sent`, `user.admin_invited`, `user.admin_invite_resent`, `user.login_email_changed` | `routes/invites.ts`, `routes/password-reset.ts`, `routes/admin/brokers.ts`, `routes/admin/admins.ts`, `services/provisioning/handlers.ts` |
| broker | `broker.created`, `broker.status_changed`, `broker.updated`, `broker.commission_changed`, `broker.persona_updated`, `broker.invite_resent`, `broker.reminded`, `broker.invite_link_created`, `broker.onboarded`, `broker.deleted`, `broker.corporate_email_set`, `broker.imported`, `broker.accounts_imported` | `routes/admin/brokers.ts`, `routes/invites.ts`, `services/invite-links.ts`, `services/steps.ts`, `services/broker-deletion.ts`, `routes/admin/accounts.ts`, `packages/db/src/import/importer.ts` |
| step | `step.submit`, `step.approve`, `step.send_back`, `step.admin_override`, `step.approved` (add-existing), `step.completed_by_bot`, `step.reset`, `step.imported`, `step.copy_updated`, `step.guidance_updated`, `step.config_updated`, `step.video_slot_added`, `step.video_renamed`, `step.video_slot_removed`, `step.video_cleared`, `step.video_set`, `step.question_added`, `step.question_updated`, `step.question_deleted` (plus migration-only `step.created`, `step.retired`, `step.position_changed`, `step.limits_added`, `step.video_moved`) | `services/steps.ts`, `services/bot.ts`, `services/contracts/service.ts`, `routes/admin/steps.ts`, `routes/admin/brokers.ts`, importer, data migrations |
| checkin | `checkin.recorded` | `services/checkins.ts` |
| file | `file.downloaded`, `file.previewed` (admin only), `file.imported` | `routes/files.ts`, importer |
| contract | `contract.viewed`, `contract.signed`, `contract.company_signed`, `contract.voided`, `contract.signed_outside`, `contract.downloaded`, `company_signature.set`, `company_signature.replaced`, `company_signature.auto_sign_on`, `company_signature.auto_sign_off` | `services/contracts/service.ts`, `packages/db/src/contracts.ts`, `routes/admin/contracts.ts` |
| training | `training.chapter_*`, `training.lesson_*`, `training.lessons_reordered`, `training.video_set`, `training.video_removed`, `training.question_*`, `training.retake_allowed`, `chapter.retired_draft_deleted` | `routes/admin/training.ts`, `packages/db/src/seed/training.ts` |
| coaching | `coaching.pulse_saved`, `coaching.cadence_changed`, `coaching.score_split_changed`, `coaching.target_changed`, `coaching.excuse_confirmed`, `coaching.excuse_rejected`, `coaching.topic_set`, `coaching.topic_cleared` | `routes/admin/coaching.ts` |
| provisioning | `provisioning.queued`, `provisioning.failed`, `provisioning.google.{created,linked,suspended,unsuspended}`, `provisioning.ghl.{created,linked,unsuspended,manual_action_needed}`, `provisioning.ai_roster.{added,suspended,unsuspended,removed}`, `integration.tested`, `google.password_revealed` | `services/provisioning/*`, `routes/admin/integrations.ts`, `routes/my-accounts.ts` |
| matching | `persona_tags.{extracted,extract_failed,cleared,overrides_updated}`, `match.choice_recorded`, `match.weights_updated` | `services/persona-tags.ts`, `services/match/engine.ts`, `services/match/weights.ts` |

Note both `step.approve` (the state machine) and `step.approved` (add-existing) exist; query both when counting approvals.

---

## 13. Email, notifications and reminders

- **Mailer** (`apps/api/src/services/mailer.ts`): with `RESEND_API_KEY` it sends through Resend from `EMAIL_FROM` (default `365 Yachts <onboarding@365yachts.org>`), plain text, PDFs as attachments. Without it, emails are logged to the console, and with `EMAIL_OUTBOX_DIR` also written as JSON files (dev and e2e only; refused in production).
- `sendSafely` skips placeholder addresses (`@invite.invalid`) and logs failures without throwing. Emails are sent after the database transaction commits, so a mail failure never undoes a change (SPEC D24).
- Templates (`apps/api/src/services/emails.ts`):

| Subject | Sent when |
| --- | --- |
| Welcome to 365 Yachts - create your account | Invite with an email; Email the invite |
| You've been added as a 365 Yachts portal admin | Admin invite / resend |
| Choose a new password for the 365 Yachts portal | Reset requested by the user or an admin |
| Please fix and resend: {step} | Admin sends a step back |
| Approved: {step} | Admin approves (not for Mark done or no-approval steps) |
| You're officially a 365 broker / {name} finished onboarding | Broker becomes active (any path, including the bot's first contact) |
| {name} asked for help: {step} | Broker picks an `alertChoices` answer (step 7 "not sure") |
| Reminder: {step} | Admin clicks Remind |
| Your signed Broker Agreement and NDA / We received your signed agreements / {name} signed their agreements: countersignature needed | Contract signing and countersigning |
| Please sign your agreements again | Commission change voided signed documents; admin void and re-issue |

- **Background work:** no cron and no Redis. `apps/api/src/services/background-tasks.ts` runs fire-and-forget jobs after a response (persona-tag extraction). The provisioning worker (2.3) is the only loop.
- **WhatsApp help:** every broker step has a "Message {SUPPORT_CONTACT_NAME} on WhatsApp" button (`SUPPORT_WHATSAPP_NUMBER`; empty hides it), built by `buildSupportMessage` / `buildWhatsAppLink` (`packages/shared/src/whatsapp.ts`, SPEC D13).
- **Reminders are manual only.** There are no scheduled reminder, digest or stuck-broker emails; check-in texts come from the 365 Yachts AI (chapter 3).

---

## 14. File storage

- **Interface:** `packages/shared/src/node/storage.ts` (`createS3Storage`, `readStorageConfig`): presigned PUT (content type and length locked), presigned GET (attachment or inline), put/head/get, `deletePrefix`, multipart upload for videos, `setCors`. Works with Railway's bucket and SeaweedFS (checksums only when required).
- **Env:** `S3_ENDPOINT`, `S3_REGION` (default us-east-1), `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `STORAGE_UPLOAD_MODE` (`direct` default, or `proxy`).
- **Files are private.** They are only ever served through 5-minute presigned links after a permission check (CLAUDE.md Rule 6): `GET /v1/files/:id/download-url` (admins or the owning broker; admin access audited), plus template, video, contract and signature link routes.
- **Keys:**
  - Step uploads: `brokers/{brokerId}/{stepKey}/{version}-{nonce}-{safeFileName}` (`packages/shared/src/files.ts`).
  - Contracts: `brokers/{brokerId}/contract_nda/contracts/{documentId}/{unsigned|broker_signed|final|outside|signature}.pdf|png`.
  - Company signature: `company/signatures/{userId}/{uuid}.png`.
  - Step videos: `onboarding/steps/{stepId}/videos/…`; lesson videos: `training/lessons/{lessonId}/…`.
- **Broker upload flow** (`apps/api/src/services/uploads.ts`, SPEC D11, D22):
  1. `POST /v1/me/steps/:key/upload-url` checks the type and size against the step (`accepted_types`, `max_size_bytes`, 10 MB max) and allows 40 links an hour per step (429).
  2. In `direct` mode it returns a presigned PUT valid 15 minutes; in `proxy` mode a signed `PUT /v1/uploads/:token` (HMAC with `BETTER_AUTH_SECRET`), which streams through web and api (Next allows 12 MB).
  3. On submit, `verifySubmittedFiles` checks each key belongs to this broker and step, is new, exists in the bucket, and has an allowed type and size. `files` rows are versioned; nothing is overwritten.
- **Limits:** 10 MB per file, 5 files per submission, per-step min/max files; videos up to 1 GB in 16 MB parts (direct mode only).
- **CORS:** `pnpm storage:cors` (`apps/api/scripts/storage-cors.ts`) allows `WEB_ORIGIN` to PUT/GET/HEAD; run once per bucket and whenever the web domain changes. If the bucket refuses CORS, use `STORAGE_UPLOAD_MODE=proxy`.
- **Local:** SeaweedFS on `:8333` with bucket `broker-files` (`docker-compose.yml`, `docker/seaweedfs/s3.json`); tests start their own SeaweedFS container with bucket `broker-files-test`.

---

## 15. Data imports and seeds

### 15.1 Seed (`pnpm db:seed`)

`packages/db/scripts/seed.ts` → `seedDatabase` (`packages/db/src/seed/index.ts`), all in one transaction:

1. **Steps:** inserts missing steps by key. `--refresh-steps` overwrites each seeded step's position, stage, titles, summary, intro, kind, approval, instructions, file rules and config (it clobbers admin title edits, but not guidance, videos or questions).
2. **Guidance:** fills bullets, callouts, full text, video slots and check questions only where `todo_items` is still null (admin edits are safe).
3. **Missing step rows:** adds a `todo` `broker_steps` row for every broker missing an active step.
4. **Contract templates** (6.2).
5. **Training chapters** (published outside production, drafts in production; `--no-training` skips).
6. **Owner** from `SEED_OWNER_*` (skipped with a warning if unset).
7. **Sample brokers** outside production unless `--no-samples`: Daniel Reyes (mid-onboarding, one step sent back, one waiting), Kevin Osei (active, with a persona), Marisol Vega (invited; her invite link is printed). Password `SEED_SAMPLE_PASSWORD` (default `sample-broker-pass`).
8. `--match-samples`: six lead-matching brokers (never in production).

### 15.2 Production release (`pnpm --filter @bp/api release`)

Railway's pre-deploy command runs `apps/api/dist/release.js` (`apps/api/src/release.ts`): migrations (`runMigrations`, `packages/db/src/migrate.ts`), then the seed with the owner (if `SEED_OWNER_EMAIL` and `SEED_OWNER_PASSWORD` are set), no samples, training as drafts, and deletion of retired untouched training drafts. Logs counts and whether contract templates were found. A failure exits 1 and Railway keeps the old deploy.

### 15.3 Importing existing brokers (`pnpm import:brokers`)

`packages/db/scripts/import-brokers.ts`, `packages/db/src/import/{csv,importer}.ts`. Reads `data/import/` (gitignored; never commit it):

- `brokers.csv` with headers `name, email, phone, level, status, joined_at, onboarded_at, left_at, commission_tier`, optional `in_house_split, self_generated_split` (`60` or `60%`), `corporate_email`, `crm_phone`. Dates `2026-03-11` or `3/11/2026`. Example: `docs/templates/brokers-import-example.csv`.
- Optional `personas/{email}.md` and `files/{email}/{stepKey}[-suffix].{pdf|jpg|jpeg|png}`.
- Validates everything first (errors list line numbers), then runs in one transaction. `--dry-run` does all the work and rolls back, so its summary is exact.
- Upserts by login or corporate email; never deletes; skips admins. Changed name, phone or split voids open contracts (no email is sent). Setting inactive deletes sessions. Imported files approve their step (`step.imported`). Active brokers get every step approved.
- `--link` queues Google and GHL `link` tasks for corporate emails (`GOOGLE_DOMAIN` marks login emails on that domain as corporate). The importer does not touch the AI roster; run `pnpm ai-roster:backfill` afterwards.
- The summary lists brokers with no login, so admins can send them their sign-in link.

### 15.4 End-to-end reset

`pnpm --filter @bp/db e2e:reset` (`packages/db/scripts/e2e-reset.ts`, run automatically by `pnpm test:e2e`): refuses unless the database name ends in `_e2e`, drops and recreates it, migrates, seeds the e2e owner, samples and published training, sets bucket CORS and empties the e2e outbox.

---

## 16. Integrations and endpoints

### 16.1 External APIs the portal calls

| Service | Code | Auth | Calls |
| --- | --- | --- | --- |
| Google Workspace Admin SDK (Directory API) | `apps/api/src/services/provisioning/google.ts` | Service account JWT (RS256) with domain-wide delegation, impersonating `GOOGLE_ADMIN_SUBJECT`, scope `admin.directory.user` (`GOOGLE_SERVICE_ACCOUNT_JSON`) | Find user, create user, suspend/unsuspend, reset password, check "still on first password", delete (verify script only) |
| GoHighLevel API v2 `https://services.leadconnectorhq.com` | `apps/api/src/services/provisioning/ghl.ts` | `Authorization: Bearer GHL_AGENCY_TOKEN`, `Version: 2021-07-28` | `POST /users/search/filter-by-email`, `POST /users/` (in `GHL_LOCATION_ID`, role user), `DELETE /users/{id}` (verify script only), `GET /locations/{id}` (test) |
| 365 Yachts AI roster | `apps/api/src/services/ai-roster.ts` | `Authorization: Bearer AI_ROSTER_API_SECRET` | `POST /api/brokers`, `PATCH /api/brokers/:phone`, `DELETE /api/brokers/:phone`, `GET /api/brokers` (3.2) |
| Anthropic (Claude) | `apps/api/src/services/match/claude.ts` | `ANTHROPIC_API_KEY` | Structured-output `messages.parse` for persona tags and background fit (model `MATCH_MODEL`) |
| Resend | `apps/api/src/services/mailer.ts` | `RESEND_API_KEY` | `POST https://api.resend.com/emails` |
| S3 bucket | `packages/shared/src/node/storage.ts` | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Presign, head, get, put, delete, multipart, CORS |
| coach-api database | `apps/api/src/services/coaching/store.ts`, `services/match/health.ts` | `COACH_DATABASE_URL` (`coach_portal` role) | SQL over `coach.*` (chapter 11) |

### 16.2 Endpoints the portal exposes

All live in `apps/api/src/routes`. Request and response shapes are the Zod schemas in `packages/shared/src/api*.ts` (browse them in Swagger at `http://localhost:4000/docs`). Auth column: **public** (no session), **session** (any signed-in user), **broker**, **admin** (admin or owner), **owner**, **match key**, **bot secret**.

**Public and health**

| Method | Path | Auth | File |
| --- | --- | --- | --- |
| GET | `/health` | public | `health.ts` (`SELECT 1`; 200 or 503) |
| GET, POST | `/api/auth/*` | public (Better Auth) | `auth.ts` |
| GET | `/v1/invites/:token` | public | `invites.ts` |
| POST | `/v1/invites/:token/accept` | public | `invites.ts` |
| POST | `/v1/password-reset/request` | public | `password-reset.ts` |
| GET, POST | `/v1/password-reset/:token` | public | `password-reset.ts` |

**Machine-to-machine**

| Method | Path | Auth | File |
| --- | --- | --- | --- |
| POST | `/api/match` | match key | `match.ts` |
| POST | `/api/match/:matchId/choice` | match key | `match.ts` |
| GET | `/v1/bot/brokers/:phone/onboarding` | bot secret | `bot.ts` |
| POST | `/v1/bot/brokers/:phone/first-contact` | bot secret | `bot.ts` |
| POST | `/v1/bot/brokers/:phone/checkins` | bot secret | `bot.ts` |

**Signed-in user and broker**

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/v1/me` | session | User, broker record, support contact, `aiAgent { smsNumber, autoCompletes }` |
| POST | `/v1/me/welcome-seen` | broker | Marks the welcome screen seen |
| GET | `/v1/me/steps`, `/v1/me/steps/:key` | broker | Checklist and step detail |
| GET | `/v1/me/steps/:key/template-url`, `/v1/me/steps/:key/videos/:videoId/url` | broker | 5-minute links |
| POST | `/v1/me/steps/:key/videos/:videoId/progress`, `/v1/me/steps/:key/check`, `/v1/me/steps/:key/upload-url`, `/v1/me/steps/:key/submit` | broker | Step actions |
| GET, POST | `/v1/me/contracts`, `/v1/me/contracts/:key/preview`, `/v1/me/contracts/sign`, `/v1/me/contracts/:id/download-url` | broker | Contract signing |
| GET, POST | `/v1/me/accounts`, `/v1/me/accounts/google/reveal-password` | broker | 365 email card on step 10 |
| GET, POST, PUT | `/v1/me/training/*` | broker (active) | Chapter 9 |
| GET | `/v1/me/coaching` | broker | Only with `COACHING_BROKER_VIEW=true` |
| GET | `/v1/files/:id/download-url` | session (owner of file or admin) | |
| PUT | `/v1/uploads/:token` | session | Proxy upload mode only |

**Admin** (every route requires admin or owner)

| Area | Routes (file) |
| --- | --- |
| Overview | `GET /v1/admin/overview`, `GET /v1/admin/reviews`, `GET /v1/admin/metrics` (`admin/overview.ts`) |
| Brokers | `GET/POST /v1/admin/brokers`, `POST /v1/admin/brokers/existing`, `GET/PATCH/DELETE /v1/admin/brokers/:id` (DELETE owner only), `POST …/:id/commission`, `…/invite-link`, `…/resend-invite`, `…/reset-password`, `…/remind`, `PUT …/:id/persona` (`admin/brokers.ts`) |
| Accounts | `GET /v1/admin/brokers/:id/accounts`, `POST …/accounts/:system/retry`, `POST …/accounts/link`, `PUT …/corporate-email` (`admin/accounts.ts`); `GET /v1/admin/integrations`, `POST /v1/admin/integrations/:system/test` (`admin/integrations.ts`) |
| Reviews | `GET /v1/admin/broker-steps/:id`, `POST …/approve`, `…/send-back`, `…/mark-done` (`admin/reviews.ts`); `POST /v1/admin/brokers/:id/steps/:key/upload-url`, `…/upload-complete` (`admin/uploads.ts`) |
| Steps editor | `GET /v1/admin/steps`, `GET/PATCH /v1/admin/steps/:key`, `POST /v1/admin/steps/:key/videos`, `PATCH/DELETE /v1/admin/step-videos/:id`, `DELETE …/:id/video`, `POST …/:id/uploads[/complete|/abort]`, `POST /v1/admin/steps/:key/questions`, `PATCH/DELETE /v1/admin/step-questions/:id` (`admin/steps.ts`) |
| Contracts | `GET/PUT/PATCH /v1/admin/company-signature`, `GET …/image-url`, `GET /v1/admin/brokers/:id/contracts`, `POST …/contracts/countersign`, `…/contracts/void`, `…/contracts/:key/outside`, `GET /v1/admin/contracts/:id/download-url` (`admin/contracts.ts`) |
| Matching | `GET/PATCH /v1/admin/brokers/:id/persona-tags`, `POST …/persona-tags/refresh`, `POST /v1/admin/persona-tags/backfill`, `GET/PUT /v1/admin/match/weights` (`admin/matching.ts`) |
| Training | `/v1/admin/training/chapters[/:id[/publish|/unpublish|/lessons|/lesson-order|/questions]]`, `/v1/admin/training/lessons/:id[/video[/embed|/uploads…]]`, `/v1/admin/training/questions/:id`, `/v1/admin/training/brokers/:id[/chapters/:chapterId/allow-retake]`, `/v1/admin/training/overview` (`admin/training.ts`) |
| Coaching | `GET /v1/admin/coaching/overview`, `GET /v1/admin/coaching/brokers/:id[/metrics/:metric]`, `POST /v1/admin/coaching/excuses/decision`, `PUT …/brokers/:id/pulse`, `PUT …/brokers/:id/topic`, `GET /v1/admin/coaching/targets`, `PUT …/targets/:metric`, `PUT …/score-split`, `PUT …/cadence/:tier` (`admin/coaching.ts`) |
| Admins | `GET/POST /v1/admin/admins`, `POST /v1/admin/admins/:id/resend-invite` (`admin/admins.ts`) |

---

## 17. Data: tables, views and migrations

Schema: `packages/db/src/schema/*.ts` (`auth.ts`, `portal.ts`, `steps.ts`, `contracts.ts`, `training.ts`, `matching.ts`, `enums.ts`, `views.ts`), exported from `@bp/db`. Every table has a UUID `id` (except `broker_persona_tags`, keyed by `broker_id`) and `created_at` / `updated_at` timestamptz columns unless noted. "W" = written by, "R" = read by (paths under `apps/api/src` unless noted).

### 17.1 Enums

| Enum | Values |
| --- | --- |
| `user_role` | broker, admin, owner |
| `broker_level` | junior, senior |
| `broker_status` | invited, onboarding, active, inactive |
| `step_status` | todo, submitted, approved, changes_requested |
| `step_kind` | upload, text, choice, confirm, checklist, admin |
| `step_stage` | start_here, paperwork, florida_license, your_tools |
| `token_purpose` | invite, password_reset |
| `provisioning_system` | google, ghl, ai_roster |
| `provisioning_action` | create, suspend, unsuspend, link, remove |
| `provisioning_task_status` | pending, running, done, failed |
| `contract_status` | pending, broker_signed, fully_signed, signed_outside, voided |
| `company_sign_method` | auto, manual, outside |
| `chapter_status` | draft, live, coming_soon |
| `retake_policy` | reread, immediate |
| `video_source` / `video_provider` | upload, embed / upload, youtube, loom, vimeo |
| `quiz_attempt_status` | in_progress, submitted |
| `question_source` | human, ai |
| `checkin_kind` | welcome_nudge, checkin_day3, checkin_day30, checkin_day60, checkin_day90 |
| `checkin_sentiment` | positive, needs_help, negative, unclassified |

Values are defined once in `packages/shared/src/constants.ts` (and `contracts.ts`) and reused by Drizzle.

### 17.2 Tables

**Auth (Better Auth, `auth.ts`)**

| Table | Key columns | W / R |
| --- | --- | --- |
| `users` | name, email (unique), email_verified, image, phone (personal phone, E.164), role | W: invites, admin brokers/admins, broker deletion, provisioning handlers, db seed/import. R: nearly everything. |
| `sessions` | user_id → users (cascade), token (unique), expires_at, ip_address, user_agent | Better Auth; deleted on inactive, password reset, delete. |
| `accounts` | user_id, account_id, provider_id (`credential`), password hash, OAuth token columns (unused) | `services/account-tokens.ts`, seed. |
| `verifications` | identifier, value, expires_at | Better Auth only. |

**Portal (`portal.ts`)**

| Table | Key columns | W / R |
| --- | --- | --- |
| `brokers` | user_id → users (unique, restrict), level, status, joined_at, onboarded_at, left_at, mailing_address, florida_license_no, corporate_email (unique), crm_phone, google_user_id, ghl_user_id, ai_roster_phone, persona_md, persona_updated_at/by, welcome_seen_at; legacy commission_tier, in_house_split, self_generated_split. Checks on split range and date order. | Most routes and services. |
| `commission_history` | broker_id (cascade), in_house_pct, self_generated_pct, effective_from, changed_by, note | `packages/db/src/commission.ts`. |
| `account_tokens` | user_id, purpose, token_hash (unique), expires_at (null for broker invites), used_at, created_by | `services/account-tokens.ts`, `invite-links.ts`. |
| `onboarding_steps` | key (unique), position (unique), stage, title, short_title, summary, intro, kind, needs_approval, instructions_md, template_file_key, video_url, accepted_types, max_size_bytes, config jsonb (`StepConfig`), todo_items, callouts, full_text_md, active | W: seed, migrations, `routes/admin/steps.ts`. R: `services/steps.ts`, step-content. |
| `broker_steps` | broker_id (cascade), step_id (restrict), status, form_data, attempts, submitted_at, reviewed_by, reviewed_at, review_note; unique (broker, step) | `services/steps.ts`, `services/bot.ts`, contracts service, db helpers. |
| `files` | broker_step_id, storage_key (unique), file_name, mime_type, size_bytes, version, uploaded_by | `services/steps.ts`, contracts, importer, `routes/files.ts`. |
| `audit_log` | actor_user_id, action, entity_type, entity_id, before, after | `services/audit.ts` (chapter 12). |
| `provisioning_tasks` | broker_id (nullable, cascade), system, action, target_phone, status, attempts, next_attempt_at, last_error, created_by; partial unique open task per (broker, system, action) | `services/provisioning/*`, importer. |
| `broker_checkins` | broker_id (cascade), kind, sent_at, reply_text, sentiment, escalated; unique (broker, kind) | W: `services/checkins.ts` (bot API). R: admin profile and list. |

**Steps content (`steps.ts`)**: `step_videos` (slot per step: position, title, uploaded MP4 key, duration), `step_questions` and `step_question_options` (knowledge checks), `step_video_progress` (per broker and video: watched_seconds, watched_at; unique).

**Contracts (`contracts.ts`)**: `contract_templates` (key, version, PDF bytes, SHA-256, field map, font), `company_signatures` (signer's stored signature, authorization record, auto_sign, revoked_at), `contract_documents` (one per broker document version with storage keys and hashes for unsigned / broker-signed / final, IPs, consent text, company sign fields, void fields, outside-signed date, final file link).

**Training (`training.ts`)**: `chapters`, `lessons`, `lesson_videos`, `lesson_progress`, `questions`, `question_options`, `quiz_attempts`, `attempt_answers` (chapter 9).

**Matching (`matching.ts`)**: `broker_persona_tags`, `match_weights`, `match_log` (chapters 7 and 8).

**Not in this repo:** the `coach.*` tables belong to coach-api (chapter 11).

### 17.3 Views

`broker_metrics` and `broker_training_metrics` (chapter 10), created by hand-written SQL and read through the `metrics_reader` role.

### 17.4 How migrations work

- Folder: `packages/db/drizzle/`, journal `drizzle/meta/_journal.json`, one snapshot per migration.
- **Schema changes:** edit the Drizzle schema, then `pnpm db:generate` (drizzle-kit writes `NNNN_name.sql` and a snapshot). Never edit generated SQL by hand (CLAUDE.md Rules 1 and 4).
- **Data migrations:** `pnpm --filter @bp/db exec drizzle-kit generate --custom --name <name>` creates an empty SQL file in the journal; write the SQL by hand with a `/* File / Purpose / Functions: none */` header and `--> statement-breakpoint` between statements.
- **Running them:** `pnpm db:migrate` locally (drizzle-kit). In production and tests, `runMigrations(url, folder)` (`packages/db/src/migrate.ts`, drizzle-orm's migrator on one connection), called by `apps/api/src/release.ts` and `startTestDatabase`.
- **Guard pattern** for data migrations, so admin edits survive and a re-run changes nothing:

```sql
WITH updated AS (
  UPDATE onboarding_steps
  SET summary = $g$New text$g$, updated_at = now()
  WHERE key = 'ai_agent' AND summary = $g$Exact old seeded text$g$
  RETURNING id
)
INSERT INTO audit_log (action, entity_type, entity_id, before, after)
SELECT 'step.copy_updated', 'onboarding_step', id,
       jsonb_build_object('summary', $g$Exact old seeded text$g$),
       jsonb_build_object('summary', $g$New text$g$)
FROM updated;
```

  Variants: arrays compared exactly; JSON config merged with `config || jsonb_build_object(...)` guarded on `config ->> 'confirmLabel' = '<old>'`; "only add if absent" with `NOT (config ?| keys)`; retiring a step with `active = false, position = position + 100` (positions are unique). Long text uses `$g$…$g$` quoting. **Update the seed files to the same new values in the same commit**: a fresh database runs every migration before the seed, so the guards find nothing there and the seed supplies the copy. Each data migration has an integration test in `packages/db/test/*-migration.int.test.ts` that restores the old state, runs the SQL, checks the result and the audit rows, and checks admin edits are kept.

| Migration | Purpose |
| --- | --- |
| 0000_init | Base schema: auth tables, brokers, tokens, steps, broker_steps, files, audit_log. |
| 0001_broker_metrics_view | `broker_metrics` view and `metrics_reader` role. |
| 0002_training | Training tables. |
| 0003_broker_training_metrics_view | `broker_training_metrics` view. |
| 0004_commission_splits | Legacy split columns on brokers. |
| 0005_retire_commission_step | Retires the commission step. |
| 0006_step_guidance | Step bullets/callouts/full text, step videos, step questions. |
| 0007_commission_history | `commission_history`. |
| 0008_commission_history_backfill | First history row per broker; view reads current split. |
| 0009_start_here_stage | Adds the `start_here` stage. |
| 0010_contracts | Contract tables, mailing address and license number. |
| 0011_contract_step_copy | Step 3 copy for in-portal signing (guarded). |
| 0012_provisioning | `provisioning_tasks`. |
| 0013_broker_metrics_crm_phone | Adds `crm_phone` to the view. |
| 0014_step_input_limits | File count, image size and bio word limits. |
| 0015_pdf_only_filings | DBPR step PDF only. |
| 0016_licensing_guides | Licensing choices and route guides. |
| 0017_start_here_ai_agent | Two-video Start here copy. |
| 0018_start_here_ai_agent_step | New step 1 `ai_agent`, later steps renumbered. |
| 0019_final_onboarding_steps | Steps 10–13 (365 email, CRM, BoatWizard, YachtCloser). |
| 0020_step_video_progress | `step_video_progress`. |
| 0021_invite_links_without_expiry | Nullable token expiry. |
| 0022_step_videos_mp4_only | Clears embed links from step video slots. |
| 0023_boatwizard_training / 0024_yachtcloser_training | Training copy for steps 12 and 13 (field-by-field guards). |
| 0025_match_engine | Persona tags, match weights, match log. |
| 0026_ai_roster_sync | `ai_roster` system, `remove` action, `brokers.ai_roster_phone`, `provisioning_tasks.target_phone`, nullable broker id. |
| 0027_broker_checkins | `broker_checkins` table and its enums. |
| 0028_ai_agent_sms_step | AI agent step copy for SMS and self-completion (guarded). |

---

## 18. Operations

### 18.1 Environment variables

Never commit values. Placeholders belong in `.env.example`. Locally everything is read from the repo-root `.env` (`loadRootEnvFile`). Validation for the api is in `apps/api/src/env.ts`; an invalid value stops start-up with "Invalid API environment: …" naming every bad variable.

**api service**

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `production` on Railway (turns on secure cookies, rate limits, production refusals). |
| `API_HOST`, `PORT` | Listen address; Railway uses `::` and `8080`. |
| `LOG_LEVEL` | Pino level, default `info`. |
| `DATABASE_URL` | Portal Postgres (`${{Postgres.DATABASE_URL}}`). |
| `WEB_ORIGIN` | The web app's public URL (https in production): links in emails, CORS for uploads, the CSRF Origin check, Better Auth's base URL. |
| `BETTER_AUTH_SECRET` | 32+ characters; also derives invite tokens and signs proxy upload tokens. Changing it breaks every open invite link. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Storage bucket. |
| `STORAGE_UPLOAD_MODE` | `direct` (presigned PUT, default) or `proxy`. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email. `EMAIL_OUTBOX_DIR` is dev/e2e only and refused in production. |
| `SUPPORT_CONTACT_NAME`, `SUPPORT_WHATSAPP_NUMBER` | WhatsApp help contact; an empty number hides the help buttons and the AI agent step's WhatsApp link. |
| `AI_AGENT_SMS_NUMBER` | E.164 number the AI agent step texts (main button). Unset hides the SMS button. |
| `PORTAL_BOT_API_SECRET` | Bearer secret for `/v1/bot`; must equal the bot's `PORTAL_BOT_API_SECRET`. Unset turns `/v1/bot` off (503) and keeps the AI agent step's confirm box. 24+ characters. |
| `SEED_OWNER_NAME`, `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD` | Owner account created by the release (first deploy). |
| `COMPANY_SIGNER_EMAIL` | The admin/owner who countersigns agreements. |
| `CONTRACT_TEMPLATES_DIR` | Optional override of `docs/templates/contracts`. |
| `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_ADMIN_SUBJECT`, `GOOGLE_DOMAIN`, `GOOGLE_ORG_UNIT`, `GOOGLE_STARTING_PASSWORD` | Google Workspace provisioning. |
| `GHL_AGENCY_TOKEN`, `GHL_COMPANY_ID`, `GHL_LOCATION_ID` | GoHighLevel provisioning (and coaching drill-down links). |
| `PROVISIONING_WORKER` | `on` (default) or `off`. |
| `PROVISIONING_MODE` | `live` (default) or `dry-run`. |
| `AI_ROSTER_SYNC_ENABLED`, `AI_ROSTER_API_URL`, `AI_ROSTER_API_SECRET` | Roster sync; the secret equals the bot's `ROSTER_API_SECRET`. |
| `MATCH_API_KEY` | Key the bot sends to `/api/match` (the bot's `PORTAL_API_KEY`). |
| `ANTHROPIC_API_KEY`, `MATCH_MODEL` | Persona tags and fit judging (default model `claude-opus-5-5`). |
| `HEALTH_SOURCE` | `none`, `mock` (not in production) or `coach`. |
| `COACH_DATABASE_URL` | coach-api's `coach_portal` role connection. |
| `COACHING_BROKER_VIEW` | `true` turns on `GET /v1/me/coaching`. |

**web service:** `NODE_ENV`, `PORT`, `API_INTERNAL_URL` (`http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}`, baked in at build time, so redeploy web after changing it), `SUPPORT_CONTACT_NAME`, `SUPPORT_WHATSAPP_NUMBER`. `NEXT_DIST_DIR` is e2e only.

**Postgres service:** provides `DATABASE_URL` and (with the TCP proxy on) `DATABASE_PUBLIC_URL` for one-off tasks from a laptop.

**Scripts only:** `METRICS_READER_USER`, `METRICS_READER_PASSWORD` (`db:metrics-user`), `SEED_SAMPLE_PASSWORD` (seed), `MATCH_API_URL` (`match:sample-leads`), `E2E_DATABASE_URL`, `E2E_CORS_ORIGINS` (e2e), `BP_SERVICE` / `RAILWAY_SERVICE_NAME` (`scripts/start.mjs` picks the app).

### 18.2 Local setup

```bash
pnpm install
cp .env.example .env            # then fill in what you need
docker compose up -d            # Postgres 16 on :5432, SeaweedFS S3 on :8333 (bucket broker-files)
pnpm db:migrate
pnpm db:seed                    # owner from SEED_OWNER_*, sample brokers, training
pnpm storage:cors
pnpm --filter @bp/web exec playwright install chromium
pnpm dev                        # web on :3000, api on :4000 (/health, Swagger at /docs)
```

Sample logins: `daniel.reyes@example.com`, `kevin.osei@example.com` (password `SEED_SAMPLE_PASSWORD`); Marisol Vega is invite-only. Reset everything with `docker compose down -v` and start again from `docker compose up -d`.

### 18.3 Tests

| Command | What it runs | Needs |
| --- | --- | --- |
| `pnpm test` | All unit and integration tests (Vitest), every package | Docker (Testcontainers starts Postgres per test file and one SeaweedFS per run) |
| `pnpm test:unit` | Unit tests only (skips `*.int.test.ts`) | Nothing |
| `pnpm test:e2e` | Playwright journeys in `apps/web/e2e` at 1280 px and 390 px | `docker compose up -d`; uses its own `broker_portal_e2e` database and ports 3100/4100 |
| `pnpm lint` | ESLint, including the Rule 1 header rules (`packages/eslint-config/rules/file-header.js`) | |
| `pnpm typecheck` | `tsc --noEmit` in every package | |

Coverage thresholds: 80% lines for `@bp/api` and `@bp/shared`. Integration test helpers: `apps/api/test/helpers/context.ts` (`createTestContext`: real Postgres, seeded owner, in-memory mailer, settable clock, provisioning stand-ins) and `packages/db/src/testing.ts`. There is no CI: run the full suite before every merge (CLAUDE.md Rule 2).

### 18.4 Deploying on Railway

Full runbook: `docs/DEPLOY.md`. Summary:

- Project `365-broker-portal` with services **web**, **api**, **Postgres** and the bucket **uploads**. No `railway.json`; settings live in the dashboard.
- **api:** build `pnpm --filter @bp/api build`, start `node scripts/start.mjs`, **pre-deploy `pnpm --filter @bp/api release`** (migrations + idempotent seed), healthcheck `/health`. Give it a public domain for the 365 Yachts AI (`/api/match`, `/v1/bot`).
- **web:** build `pnpm --filter @bp/web build`, start `node scripts/start.mjs`, healthcheck `/login`, custom domain. Proxies `/v1/*` and `/api/auth/*` to the api over the private network.
- Merging to `main` deploys (watch paths per service). After every merge confirm the deploy: `railway deployment list --service api`, `railway logs --service api` (look for "Migrations applied." and no "Invalid API environment").
- Bucket CORS once per bucket: `railway run --service api -- pnpm storage:cors`.

### 18.5 Scripts and one-off tasks

| Task | Command |
| --- | --- |
| Invite an admin | `pnpm admin:invite -- --name "Shelly Melcher" --email shelly@365yachts.org` |
| Read-only metrics login | `pnpm db:metrics-user` |
| Import brokers | `pnpm import:brokers -- --dry-run`, then without `--dry-run` (`--link` to link Google/GHL) |
| AI roster backfill (production) | `railway ssh --service api -- sh -c 'cd apps/api && node dist/ai-roster-backfill.js'` then `… --apply` |
| Persona tags backfill | `pnpm match:backfill` (`-- --force`) |
| Try matching | `pnpm match:sample-leads` |
| Verify Google/GHL credentials | `railway run --service api -- pnpm provision:verify` (Aj only) |
| Bucket CORS | `pnpm storage:cors` |

One-off tasks from a laptop against production use Postgres's `DATABASE_PUBLIC_URL` (see `docs/DEPLOY.md` section 6).

### 18.6 Logs

The api logs JSON (Pino) to stdout: `railway logs --service api`. Start-up prints one warning per integration that isn't configured (Google, GHL, AI bot). Provisioning failures show on the broker's Accounts panel and as `provisioning.failed` audit rows. Email failures are logged, never thrown.

### 18.7 Common incidents

| Symptom | Likely cause and fix |
| --- | --- |
| Deploy fails in pre-deploy | Missing `DATABASE_URL`, owner password under 8 characters, or a failing migration. Read the release log; Railway keeps the old deploy. |
| "Invalid API environment: …" | The message names each bad variable; fix it in Railway and redeploy. |
| Sign-in loops or "Could not load" | Wrong `API_INTERNAL_URL` on web (redeploy web after fixing) or `API_HOST` not `::` on the api. |
| "This request did not come from the 365 Yachts portal" | `WEB_ORIGIN` doesn't match the browser's domain. |
| Uploads fail with a CORS error | Run `pnpm storage:cors` for the current web domain, or switch to `STORAGE_UPLOAD_MODE=proxy`. |
| Accounts panel shows Failed for Google | Read the error: usually delegation or `GOOGLE_ADMIN_SUBJECT`. Fix, then Retry. |
| GHL shows Manual action | Expected after a suspend: deactivate the user by hand in GHL. |
| AI bot shows Not configured | `AI_ROSTER_SYNC_ENABLED` isn't exactly `true`, or the URL/secret is missing. |
| AI bot task failed with 401 | `AI_ROSTER_API_SECRET` differs from the bot's `ROSTER_API_SECRET`. |
| Bot reports 401 from `/v1/bot` | `PORTAL_BOT_API_SECRET` differs between the api and the bot. 503 means it isn't set on the api. |
| Step 1 never ticks off | `PORTAL_BOT_API_SECRET` set but the bot isn't reporting: check the bot's `PORTAL_API_URL`, that the broker's personal phone matches the number they texted from, and that the bot's roster entry has a `portal_broker_id` or lifecycle enabled. Admins can Mark done. |
| Brokers stuck at step 11 | The CRM training MP4 hasn't been uploaded to the step's video slot (Admin → Onboarding steps). |
| Contract signing says templates are missing | The release didn't find `docs/templates/contracts` (check `CONTRACT_TEMPLATES_DIR`). |
| Countersign fails with `no_company_signer` | Set `COMPANY_SIGNER_EMAIL` to the signer's portal email. |
| Coaching shows Not connected | `COACH_DATABASE_URL` unset or the `coach_portal` role can't connect. |

---

## 19. Known gaps and TODO

Things that are unclear, unfinished or inconsistent today. Fix them or move them out of this list when they change.

**Onboarding and admin**

- The admin status edit doesn't enforce a state machine: an admin can set an invited broker straight to active without `onboarded_at`.
- Step 7 (license situation) needs no approval and can't be reopened by the broker; a wrong pick needs an admin.
- Voiding fully signed agreements resets step 3 but doesn't move an already-active broker back to onboarding.
- Mark done on step 3 doesn't check the contract documents.
- `onboarding_steps.template_file_key` is never set by anything (the template download route 404s in practice); the W-9 uses an external link instead. `docs/DEPLOY.md` section 7 still describes the old contract template upload.
- Step config, kind, approval, position and instructions can only change through the seed or a migration (no admin UI).
- The bio instructions say 100–200 words but validation allows 250.
- Whether the 600 px headshot minimum is enforced on the server was not verified; it may be web-only.
- Reminders are manual only; there are no scheduled emails.
- Deleting a broker leaves their Google and GHL accounts; remove them by hand.
- There is no way to remove, demote or deactivate an admin, or transfer ownership, through the app.
- There is no audit log viewer.

**365 Yachts AI**

- The bot's lifecycle (check-ins) code is on the bot repo's local branch `broker-lifecycle`, not yet merged or deployed. Until it ships, no check-ins arrive and the Check-ins panel shows "Not sent yet".
- The bot reports first contact only for roster entries with `portal_broker_id` or lifecycle enabled. Brokers added to the roster before `portalBrokerId` was sent (before D41) don't have it, and the portal doesn't PATCH existing entries, so their step 1 won't tick itself off until the bot side backfills `portal_broker_id` (or they are re-added). Admins can Mark done.
- If two brokers share a personal phone, the bot API answers 409 for that phone.

**Matching and coaching**

- Availability uses only picks recorded in `match_log`; real GoHighLevel lead counts are a TODO in `apps/api/src/services/match/engine.ts`.
- There is no admin screen for match weights, the match log, or the persona-tag backfill (API and CLI only).
- No broker-facing coaching page exists although `GET /v1/me/coaching` does.
- Docs disagree on what the `coach_portal` role may do (SPEC D39 lists fewer grants than the store uses); the coaching cadence text in `COACHING_METRIC_MEASURES` is hard-coded and can drift from `coach.consistency_cadence`.
- `HEALTH_SOURCE=coach` depends on coach-api's weekly snapshot being live.

**Data and platform**

- Legacy columns `brokers.commission_tier`, `in_house_split`, `self_generated_split` are unused but still in the schema.
- The `broker_metrics` view shows placeholder emails (`@invite.invalid`) to outside readers. Docs say the metrics login reads only `broker_metrics`; it can also read `broker_training_metrics`.
- Hand-written migration headers say they were "generated from" the seed files, but there is no generator script; they are written by hand.
- Orphaned bucket objects (uploads never submitted, replaced videos) are never cleaned up; the upload-link rate limit is per process.
- Background persona-tag jobs can be cut off by a redeploy (shutdown doesn't wait for them).
- `@aws-sdk/client-s3` is a devDependency but used at runtime (works because tsup bundles it).
- Rule 1 headers are linted only for JS/TS, not SQL or CSS.
- No CI; the e2e `retries` setting assumes a `CI` variable nothing sets.
- Every Phase G training rule is still marked "confirm with Aj" in SPEC; level (junior/senior) has no defined business meaning yet (`docs/ARCHITECTURE.md` open question).
- Contract template changes in `docs/` don't trigger an api redeploy (not in the api's watch paths).
- The 2026 snapshot sections in `docs/DEPLOY.md` and the original build kit (`START_HERE.md`, `BUILD_PROMPTS.md`) are historical.
