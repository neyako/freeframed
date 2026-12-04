# AGENTS.md — freeframed

Self-hosted media review platform (Frame.io alternative). Fork of
[FreeFrame](https://github.com/Techiebutler/freeframe).

## Project direction

freeframed targets creators/individuals self-hosting on a NAS in their home or
office — homelab-first, single-box, low-ops. The all-in-one image is the
primary deployment path. It is NOT building toward SaaS, multi-tenant, or
production-house team deployments; that work belongs upstream in mainline
FreeFrame. Weigh new features against this lens — don't drift.

People model: ONE owner (the superadmin created at setup), their editor
(invited account; project role `editor` uploads, versions, comments, approves,
shares), guests (brands/clients) reviewing via asset or folder share links, and
agent accounts (`users.is_agent`): one per preset (Claude, ChatGPT, Muse,
Gemini; `services/agent_service.py`), connected in Settings > Agents. They drive
the `ffd` CLI with an API token, act as editor on every project, and can't log
in, approve, reject or create projects (creating one would make them owner).
Project roles are only `owner` and `editor`. There are no notifications feed,
activity log, metadata fields/collections, assignments/due dates, admin panel,
public projects, direct user shares, project-wide/multi-item share links, project
branding/watermark burn-in, or Resolve integration — don't reintroduce them.

Monorepo:

- `apps/api` — FastAPI + SQLAlchemy 2 + Pydantic v2. Postgres, Redis,
  S3/MinIO (presigned multipart uploads), Celery worker (transcode via
  ffmpeg → HLS and scheduled trash cleanup), optional SMTP email. Routers in
  `routers/`, business logic in `services/`, Celery in `tasks/`, ORM in
  `models/`, Pydantic in `schemas/`.
- `apps/web` — Next.js 14 App Router + React 18 + Tailwind. Zustand for
  client state, SWR for server state, hls.js for video. Components in
  `components/`, API client in `lib/api.ts`, stores in `stores/`.
- `apps/cli` — `ffd.py`, a stdlib-only CLI for agents (upload, wait for a
  decision, read feedback, reply/resolve) plus the `freeframed-review` Claude
  Code skill. It composes existing endpoints; keep it dependency-free. Both
  Dockerfiles copy it into the API image, which serves `GET /cli/ffd` and
  `GET /cli/guide` so agents install it from the instance they talk to.
- `packages/transcoder` — Python ffmpeg pipeline (short-edge HLS ladder,
  thumbnails, hwaccel selection in `hwaccel.py`).
- `deploy/` + `Dockerfile.allinone` — single-container deployment
  (supervisord + bundled Postgres/Redis/MinIO). Deliberate tradeoff.

## Package manager: pnpm ONLY

Never run `npm install` — it creates a divergent `package-lock.json`
(gitignored for this reason). CI uses pnpm 10 + Node 20.

## Verification commands

Web (run in `apps/web/`):

- `pnpm test` — vitest, must stay green (CI-gated)
- `pnpm exec tsc --noEmit` — must be 0 errors (CI-gated)
- `pnpm lint` — warnings exist; don't add errors
- `pnpm build` — production build (CI-gated)

API:

- `python -m pytest apps/api/tests/ -v` — needs
  `pip install -r apps/api/requirements-dev.txt` (Python 3.12 in CI). No venv on
  the maintainer's machine — CI is the gate; use
  `python3 -m py_compile <files>` for a local syntax check.
- **The API test suite mocks the DB session** (`tests/conftest.py`,
  MagicMock). It exercises routing/validation/authz wiring, NOT SQL. Don't
  trust it to catch query bugs; integration tests (real Postgres) live in
  `apps/api/tests/integration/` if present.

Full stack: `docker compose -f docker-compose.dev.yml up --build`
(web :3000, api :8000, MinIO console :9001, Postgres :5433).

## Hard conventions

- **Soft delete everywhere**: every entity query must filter
  `deleted_at IS NULL`. Forgetting the filter is a bug, not a style issue.
- **Timezone-aware datetimes**: columns are `DateTime(timezone=True)`;
  compare against `datetime.now(timezone.utc)`, never naive `utcnow()`.
- Alembic migrations are append-only — never edit an applied migration; new
  migration files chain onto the current head (check with
  `grep -rn "down_revision" apps/api/alembic/versions/`).
- Commits: conventional style with scope — `fix(web): …`, `feat(share): …`,
  `docs(plans): …`, `chore: …` (see `git log --oneline`).
- Branches for plan work: `advisor/NNN-slug`. Executors never push or merge —
  the maintainer merges.
- CI has anti-gutting tripwires (critical-file existence checks, minimum test
  counts) in `.github/workflows/ci.yml`. If you intentionally delete/rename a
  listed file, update the tripwire in the same commit.

## Gotchas

- Agent review loop: a person's approve/reject on the newest version is the
  agent's hand-off signal (`ffd wait` polls approvals). Agent tokens start with
  `ffd_` and are checked in `middleware/auth.py` before JWT decoding; only the
  sha256 is stored. Drawn comments get a browser-captured JPEG of the frame plus
  drawing (`PUT /comments/{id}/snapshot`, `annotations.snapshot_s3_key`) so
  agents see what was circled.

- Share links: a link targets exactly one asset or one folder (DB check
  `ck_share_link_asset_or_folder`). Guest access flows through
  `routers/share.py` + `validate_share_link_with_session`; every new share
  sub-endpoint must call `validate_asset_in_share` and respect
  `link.permission` / `link.show_versions` / `link.allow_download`
  (`show_watermark` forces downloads off). Pick the guest-visible version
  with `resolve_share_version` (services/permissions.py). The link password
  travels in the `X-Share-Password` header, never the query string.
- Account access is `ProjectMember` or superadmin only: use
  `require_project_role(..., ProjectRole.editor)` for "any member" and
  `can_access_asset` / `require_asset_access` for asset reads and writes.
- HLS playback in the app goes through `/stream/hls/*` proxy with a JWT
  (`routers/hls_proxy.py`), not raw S3 URLs; the web player is
  `hooks/use-video-player.ts` (hls.js) — reuse it, don't add `<video src>`.
  hls.js runs only on classic MSE (`canUseHlsJs`, `preferManagedMediaSource:
  false`); iPhone has only ManagedMediaSource, which can stop fetching after a
  seek, so it gets Safari's native HLS instead.
- `NEXT_PUBLIC_API_URL` defaults to `http://localhost:8000` in the web app.
- Uploads: browser → presigned S3 multipart → `/upload/complete` → Celery
  `process_asset`. The upload UI state machine lives in
  `stores/upload-store.ts`. A new upload named `draft N - X` drops the
  prefix and, if X already exists in the same folder, becomes X's next
  version (`services/drafts.py`); `scripts/merge_draft_assets.py` folds
  drafts uploaded before that into versions.
- MinIO no longer ships binaries or images; `Dockerfile.allinone` compiles it
  from a pinned source tag (`MINIO_RELEASE`). Only ever move that tag
  forward: an older MinIO must not open data a newer one wrote.
- The Celery worker consumes only the `transcoding` queue. A new
  task needs an explicit route in `tasks/celery_app.py`, or it lands in
  `default` and never runs. Optional SMTP emails run in `services/email_service.py`
  on a small background thread pool (no-op when `SMTP_HOST` is unset).
- Presigned URLs are path-style (`/<bucket>/<key>`); in the all-in-one image
  they resolve same-origin — `S3_PUBLIC_ENDPOINT` defaults to `FRONTEND_URL`
  and nginx routes the bucket path to internal MinIO. Don't reintroduce a
  separate browser-facing S3 host.
- Copy buttons use `copyToClipboard` (`lib/utils.ts`), never
  `navigator.clipboard` directly: it does not exist on a LAN `http://` origin,
  the usual homelab URL. Presigned input URLs must never reach an error
  message, log or SSE payload (`packages/transcoder/redact.py`).
- Accounts: a password is set only through the `NewPassword` type
  (`schemas/auth.py`: 8+ characters, at most 72 UTF-8 bytes); email lookups use
  `get_user_by_email` / `get_email_owner` (case-insensitive) and new accounts
  are stored lowercase (`NewUserEmail`). Per-file upload size is capped by
  `MAX_UPLOAD_BYTES` (0 = no cap).
- Comment, reply and edit fields are textareas that grow with `useAutoGrow`
  (`hooks/use-auto-grow.ts`) and send through `isSendEnter` (`lib/utils.ts`):
  never mid-IME composition (Vietnamese Telex/VNI) and never on touch
  keyboards, where Return is a newline. Text fields are 16px on phones so iOS
  Safari doesn't zoom.
- Upstream (Techiebutler/freeframe) fixes were ported on `t3/upstream-sync`
  up to its `bfb4d19`; the commit messages cite the upstream PR numbers.
