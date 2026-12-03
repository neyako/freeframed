# AGENTS.md — freeframed

Self-hosted media review platform.

- Package manager: `pnpm` only (never `npm install`).
- Verify: `python3 -m pytest apps/api/tests/ -q`, and in `apps/web/`: `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint`.
- Never push or merge.
