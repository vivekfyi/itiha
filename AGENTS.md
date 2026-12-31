# AGENTS.md — Behavioral Contract for `itiha`

> Root of *Itihāsa* — "thus it happened."

## Repository Topology
- `packages/core` (`@itiha/core`): Pure TypeScript domain logic — Zod v4 schemas, mandatory secret scrubber, SQLite WAL + FTS5 storage adapter, dual-ledger JSONL/Markdown manager, Claude Code / Codex / Cursor adapters, snapshot builder/exporter.
- `packages/ui` (`@itiha/ui`): Vite + React + Tailwind v4 SPA compiled into two targets:
  1. `packages/cli/dist/ui/` (standard SPA served by `itiha ui`)
  2. `packages/cli/dist/mcp-app.html` (single-file HTML served as `ui://itiha/dashboard.html` via MCP Apps)
- `packages/cli` (`itiha`): Single publishable `npx itiha` package — CLI commands, `@modelcontextprotocol/server` v2 MCP server (`stdio` + Streamable HTTP), and local HTTP/SSE UI server.

## Verification Gate
```bash
pnpm build && pnpm typecheck && pnpm test
```

## Non-Negotiable Architectural Invariants
1. **Mandatory Secret Scrubbing:** Every event from native agent logs or exported snapshots MUST pass through `packages/core/src/scrubber` before touching `.itiha/sessions/`, SQLite FTS5, MCP responses, or exported HTML.
2. **MCP `stdio` Stdout Hygiene:** Zero non-JSON-RPC bytes may be written to `stdout` in `itiha mcp` mode. Route all logs to `stderr` or `.itiha/logs/cli.log`.
3. **Human-Owned Protection:** Never auto-pick or mutate `owner.type === "human"` tasks or `vision.md` without explicit override.
4. **No Auto-Close on Pass:** Passing verification leaves a task `in_progress` until acceptance criteria are checked and completion is explicitly recorded.
5. **3-Attempt Retry Cap:** After 3 `code_logic` failures, halt, write a post-mortem to `.itiha/postmortems/`, set status `blocked`, and return control to the human operator.

## Mandatory 4-Phase Execution Loop
1. **Read Context:** Read `AGENTS.md`, the last 10 lines of `.itiha/index.jsonl`, and relevant ADRs in `.itiha/decisions/`.
2. **Execute & Verify:** Implement changes and validate with the verification gate (max 3 attempts).
3. **Record Provenance:** Append a summary run entry to `.itiha/index.jsonl`, save sanitized transcript to `.itiha/sessions/`, and add/supersede ADRs if architectural boundaries shift.
4. **Halt & Post-Mortem:** On the 3rd failed attempt, halt immediately, write root-cause analysis to `.itiha/postmortems/`, log `status="failed"`, and escalate.
