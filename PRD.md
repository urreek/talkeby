# PRD: Talkeby Mobile Copilot

Antigravity CLI is a separate provider (`antigravity`, binary `agy`) with built-in
host authentication, live model discovery, streamed assistant output, token usage,
plan mode, reasoning effort, cancellation, and per-chat native conversation resume.
It uses the existing job approval lifecycle and provider registry; Gemini sessions
are not reused. Provider credentials remain outside the database and frontend.

Generated output media: save referenced project-local images and videos in each
project's Git-ignored `talkeby-previews/<job-hash>/` directory at job completion.
Copies must remain viewable/downloadable for one week by default, survive source
deletion and server restarts, and support video byte-range seeking. Expiry must
be enforced on reads as well as by periodic cleanup, without early capacity-based
eviction or deletion of original project files.

Preview reliability: normalize Windows drive links with a leading slash, accept
generated screenshots up to 16 MiB and 33,177,600 pixels, and distinguish expiry
from missing files, safety limits, decoding failures, and network errors. Keep
retry and download controls available when playback fails.

## Document Control

- Version: 1.0
- Status: Draft for implementation
- Owner: Talkeby maintainers
- Last Updated: 2026-02-19

## Product Summary

Talkeby lets developers control a home-machine AI coding agent from mobile, supporting multiple providers (OpenAI Codex, Claude Code, Gemini, Groq, OpenRouter), with an interactive approval workflow, live job progress, and secure local-first operation.

## Problem Statement

Developers want to code while away from their computer (travel, outdoors, commuting) without sacrificing safety or visibility. Current chatbot-only flows are usable but limited for approvals, status tracking, and job management.

## Goals

1. Provide a mobile-first UI for creating, approving, and monitoring coding jobs.
2. Support multiple AI coding providers (Codex, Claude Code, Gemini, Groq, OpenRouter) with a pluggable runner architecture.
   OpenAI and Claude model pickers combine live discovery with current documented fallback models; Codex defaults to `gpt-6.1-sol` when no model is configured. Explicit model selections are preserved.
   GPT-6.3 Astra remains selectable from the Codex catalog when live model discovery is unavailable.
   Reasoning effort is selectable for supported current models without live discovery. Model-specific fallback capabilities are shared by frontend and backend through the provider catalog; discovered levels and defaults take precedence.
3. Support two execution modes per user: `auto` and `interactive`.
4. Stream live job progress and status updates with low latency.
5. Keep sensitive data local-first by default.
6. Make setup easy for other developers on their own machine.
   Guided remote setup supports private Tailscale HTTPS access or a named Cloudflare Tunnel with Access protection. The selected provider/address persists locally; one startup command launches the app and connector on fixed ports, and stopping it closes both. Cloudflare domain/policy setup remains an explicit account step. Existing Tailscale Serve services must be preserved.

## Non-Goals

1. Multi-tenant SaaS in v1.
2. Native iOS/Android apps in v1.
3. Full cloud execution of Codex jobs in v1.
4. Team collaboration features in v1.

## Primary Users

1. Solo developer who wants mobile control over a home workstation.
2. Privacy-conscious developer who wants local-first execution and data storage.
3. Power user managing multiple local projects from one mobile interface.

## User Stories

1. As a developer, I can submit a coding task from my phone and see it run.
2. As a developer, I can set mode to `interactive` so no job runs without approval.
3. As a developer, I can approve/deny pending jobs from a simple UI.
4. As a developer, I can switch active project and run tasks in that project.
5. As a developer, I can remove a project from the workspace sidebar or mobile drawer after confirmation, retaining its local files and history and switching safely to another project.
6. As a developer, I can follow a live timeline to understand what the agent is doing.
7. As a developer, I can install and run the system quickly on a new machine.
8. As a subscriber, I can see Codex account-wide usage remaining, quota reset times, and the last update in the workspace panel, and open Claude's usage dashboard when live subscription data is unavailable.

## Functional Requirements

1. Job creation:

- Create job from mobile UI.
- Include task text, selected project, mode, metadata.
- Codex image attachments are validated at the service boundary and stored with the job. Chat history exposes metadata without embedding base64 payloads; approval and retry preserve attachments.
- Referenced assistant images are available for persisted jobs and native Codex history, subject to owner authentication and workspace containment. Native transcript identifiers remain stable when other turns are persisted.
- Retrying a generated continuation recovers its originating task. Temporary-file cleanup failures emit an actionable job event and still release all worker resources.
- Resume from error persists its source job link on creation, continues saved sessions, and recovers the original task when no native session was created.
- Codex session continuation resumes the saved thread. If another client owns its active writer, continue from a native fork of saved history, persist the fork id, and report the branch in live output. Never replace history with a fresh session on other failures.

2. Execution modes:

- `auto`: queue and execute immediately.
- `interactive`: create `pending_approval` job; execute only after explicit approval.

3. Approval actions:

- Approve by job ID.
- Deny by job ID.
- Approve/Deny latest pending job for the user.

4. Job lifecycle:

- Supported states: `pending_approval`, `queued`, `running`, `completed`, `failed`, `denied`.
- Fresh and resumed Codex CLI jobs use explicit approval (`on-request`) and configured sandbox settings instead of the removed `--full-auto` shortcut.
- Reasoning effort defaults to `medium` when supported; explicit chat selections are preserved.
- Persist all state transitions with timestamps.

5. Live updates:

- Stream updates to UI using SSE.
- Include queue position, started, periodic progress, completed/failed events.

6. Project routing:

- Support one or many project directories.
- Allow project selection per user/session.

7. AI execution:

- Support pluggable AI providers: Codex (`codex exec`), Claude Code (`claude -p`), Gemini (`gemini`), Groq/OpenRouter via Aider (`aider --model ...`).
- Select provider globally via settings or `AI_PROVIDER` env var.
- Each provider has its own binary and model configuration.
- Pass configured model when provided.

8. Status and history:

- Show latest job and filter by status.
- Show status for specific job ID.

9. Security:

- Restrict API access with authenticated sessions.

10. Setup:

- Simple install/start instructions.
- After cloning, `npm run quickstart` installs locked backend/frontend dependencies, creates local configuration with a generated access key and interactive execution, installs Codex when missing, checks sign-in and SQLite, and starts both servers. Repeated setup preserves configured values; missing prerequisites and incompatible settings return actionable errors on Windows, macOS, and Linux.
- Background service support (`launchd` first).

## Non-Functional Requirements

1. Performance:

- P95 API response for non-execution endpoints under 300ms on local network.
- UI receives live status update within 2 seconds of backend event emission.

2. Reliability:

- Jobs survive process restart (persistent storage).
- No duplicate execution of approved jobs.

3. Security:

- No secrets in logs.
- Token/session handling follows secure defaults.

4. Maintainability:

- Modular code boundaries and typed contracts.
- Small, focused components and services.

## Technical Stack (Implementation Target)

1. Backend:

- Node.js (latest stable LTS in CI and docs)
- Fastify
- SQLite + Drizzle ORM
- SSE for real-time updates

2. Frontend:

- Vite + React + TypeScript
- TanStack Router + TanStack Query (without TanStack starter template)
- Tailwind CSS
- shadcn/ui component library
- `vite-plugin-pwa` + Workbox

3. Worker:

- Local AI runner process via pluggable runners (`codex exec`, `claude -p`, `gemini`)
- Runner registry pattern: `src/runners/{codex,claude,gemini,groq,openrouter}.mjs`

4. Source control and distribution:

- Git repository as the single source of truth
- Remote Git host for sync between development and deployment environments

## Data Model (v1)

1. `users`

- `id`, `created_at`, `updated_at`

2. `projects`

- `id`, `name`, `path`, `is_default`, `created_at`, `updated_at`

3. `settings`

- `id`, `user_id`, `execution_mode`, `progress_updates_enabled`, `progress_interval_seconds`

4. `jobs`

- `id`, `user_id`, `project_id`, `task`, `status`, `queue_position`, `created_at`, `queued_at`, `pending_approval_at`, `approved_at`, `started_at`, `completed_at`, `failed_at`, `denied_at`

5. `job_events`

- `id`, `job_id`, `event_type`, `message`, `payload_json`, `created_at`

## API Requirements (v1)

1. `GET /api/health`
2. `GET /api/jobs`
3. `GET /api/jobs/:id`
4. `POST /api/jobs`
5. `POST /api/jobs/:id/approve`
6. `POST /api/jobs/:id/deny`
7. `GET /api/mode`
8. `POST /api/mode`
9. `GET /api/projects`
10. `POST /api/projects/select`
11. `GET /api/events` (SSE)
12. `GET /api/provider`
13. `POST /api/provider`

## Mobile UI Requirements (v1)

- Web dev and preview servers use a fixed configured port across restarts, defaulting to 5173, and reject an occupied port instead of choosing another address.

1. Jobs screen:

- New task composer
- Creating a chat selects it immediately. Chat lists show newest-created chats first, above older running or pending chats.
- Latest status card
- Pending approvals list

2. Timeline screen:

- Live event stream for selected job

3. Settings screen:

- AI provider selector (OpenAI Codex / Claude Code / Gemini / Groq / OpenRouter)
- Mode selector (`auto`/`interactive`)
- Progress interval settings
- Active project selector

4. PWA:

- Installable on iOS/Android home screen
- App icon + manifest + service worker caching

5. UI component policy:

- Use shadcn/ui components as the default base components.
- Style and layout with Tailwind utility classes.
- Do not modify generated shadcn component source files directly; extend via wrappers/composition.

## Setup & Distribution Requirements

1. Quickstart in under 10 minutes for a new developer.
2. One-command local start script.
3. Background-run instructions for macOS (`launchd`) and Linux (`systemd`) documented.
4. Environment validation command (`doctor`) for common failures.
5. Git-first deployment flow documented and supported.

- Commit and push from development environment.
- Pull the same branch or tag on deployment environment before restart.
- Do not rely on manual file copy between machines.

6. Branch and release guidance documented for contributors.

- Feature branches for active work.
- `main` (or designated release branch) as stable deployment target.

## Git Workflow Requirements

1. Canonical workflow:

- Work is authored on development machine, committed, and pushed to remote Git.
- Deployment target updates are done via `git pull` of an explicit branch or tag.

2. Reproducibility:

- Dependency lockfiles must be committed.
- Runtime secrets and local DB/state files must not be committed.

3. Release safety:

- Deployment should target reviewed commits only.
- Rollback path is `git checkout <previous-tag-or-commit>` plus service restart.

## Success Metrics

1. Time-to-first-successful-job < 10 minutes for a new setup.
2. > 95% of approved jobs start within 5 seconds of approval.
3. > 90% of users can complete approve/deny flow without docs after first use.
4. Zero plaintext secret leakage in logs during acceptance tests.

## Milestones

1. M1: Persistent backend foundation (Fastify + DB + job states + SSE).
2. M2: Mobile PWA with create/approve/deny/status.
3. M3: Installer + doctor + production-hardening pass.

## Risks & Mitigations

1. Risk: Job duplication after restart.

- Mitigation: explicit lease/lock fields and idempotent transitions.

2. Risk: Sensitive content exposure in logs/events.

- Mitigation: redact rules and configurable retention.

3. Risk: Overly large modules reducing maintainability.

- Mitigation: strict modularity and file size limits in AGENTS rules.

## Acceptance Criteria

1. User can set `interactive` mode and see jobs remain pending until approved.
2. Approved jobs execute and stream progress updates to mobile UI.
3. Denied jobs never execute.
4. Project switching works and reflects in execution path.
5. AI provider switching works and new jobs use the selected provider.
6. Setup doc produces a working local install on a clean machine.

Antigravity unattended execution: all Talkeby-launched runs pass `--dangerously-skip-permissions` to auto-approve CLI tools without changing host settings. Plan mode remains explicit, and Talkeby job approval follows the selected execution mode.

Antigravity failure recovery: persist validated native conversation IDs as soon as the CLI reports them, even if a tool is denied or the response is empty. Surface tool permission denials as failed jobs with host-side resume guidance; never treat streamed progress as successful completion after a denied tool.

Antigravity live visibility: show CLI-reported startup, tool transitions, checkpoint and response status in the running chat feed. Persist structured job activity events in order. Deduplicate repeated step states and keep progress summaries separate from assistant responses and token estimates. Do not expose raw reasoning, tool arguments or output through activity messages.
