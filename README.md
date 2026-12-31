# itiha

**Local-first AI coding ledger, MCP server, and cloud-compatible provenance dashboard.**  
*Sanskrit root of Itihāsa — “thus it happened.”*

`itiha` keeps a dual ledger beside your code inside `.itiha/`:
- **Provenance ledger:** append-only `index.jsonl`, secret-scrubbed `sessions/`, Architecture Decision Records (`decisions/`), and 3-attempt retry-cap `postmortems/`.
- **Project board:** human-owned `board/vision.md`, append-only event log `board/tasks.events.jsonl` (`<KEY>-<NNN>`), and gitignored materialized `state.json` + `ledger.db` (SQLite WAL + FTS5).

## Quick Start

```bash
npx itiha init --key APP        # Scaffold .itiha/, AGENTS.md, board/vision.md
npx itiha ingest               # Backfill Claude Code, Codex, and Cursor logs (scrubbed)
npx itiha watch                # Watch native logs & .itiha/ continuously
npx itiha doctor               # Verify Node, SQLite FTS5, log paths & scrubber self-test
npx itiha mcp                  # Run @modelcontextprotocol/server v2 over stdio
npx itiha ui                   # Launch local dashboard at http://127.0.0.1:4321
npx itiha workspace add .      # Register repo in ~/.itiha/workspace.json for Global Pulse
npx itiha workspace pulse      # Federated multi-repo summary (read-only SQLite ATTACH)
npx itiha board compact        # Archive closed milestones into .itiha/board/archive/
npx itiha run --dry-run        # Preview autonomous DAG execution plan (git worktrees)
npx itiha revert <KEY>-<NNN>   # Revert commit SHA recorded in index.jsonl for a task
```

## Portable dashboard

For an agent with Git access alone, start with [.itiha/dashboard.md](.itiha/dashboard.md) or [.itiha/snapshot.json](.itiha/snapshot.json). No Node installation, MCP connection or running server is required to read these files.

From a source checkout, run `pnpm install && pnpm build` and use `node packages/cli/dist/bin/itiha.js` in place of `npx itiha` until your installed CLI includes these commands.

```bash
npx itiha dashboard                        # Markdown on stdout
npx itiha dashboard --format json          # Compact JSON on stdout
npx itiha dashboard --format auto -o board.html
npx itiha dashboard --format png           # .itiha/exports/dashboard.png
npx itiha dashboard --sync                 # Generate or refresh both Git summaries
npx itiha dashboard --check                # Fail CI on missing or stale summaries
npx itiha dashboard --commit               # Local commit of the two summaries only
```

Auto uses the output suffix (.png, .html or .json), otherwise Markdown. HTML and PNG default to .itiha/exports/. HTML embeds a readable overview before the interactive interface starts. PNG shows up to six entries per section. The portable JSON and Markdown include the board, goals, decisions, post-mortems and up to 25 recent run summaries. They omit raw sessions, task descriptions and notes. HTML includes more project details but excludes sessions by default with the dashboard command. Review generated files for confidential information before sharing.

New projects generate both summaries at initialization. Existing projects opt in with `dashboard --sync`. Once enabled, itiha refreshes them on state writes. Use `itiha watch` or rerun sync after external ledger edits. Commit them with the underlying ledger changes. The optional `--commit` command only commits the two summaries and never pushes. Run `dashboard --check` on a clean CI checkout before running other commands that refresh the files.

## Agent setup and recording

`npx itiha init --agents auto` adds project guidance to AGENTS.md, CLAUDE.md and .cursor/rules/itiha.mdc, and adds missing itiha servers to .mcp.json, .cursor/mcp.json and .codex/config.toml. Review and trust the settings in each host. Existing server definitions are preserved. Hosts without project MCP support can read the Git summaries. Run `npx itiha doctor` to check setup, stale files and gaps in recent verification evidence.

For an assigned, non-human task, replace APP-001 with your task ID. Pick one recording method.

```bash
# A verification hook for agents or CI. Forward the actual command exit status.
npx itiha run exec --task APP-001 --agent codex -- npm test

# Or record the full work session around your own checks.
id=$(npx itiha run start --task APP-001 --agent codex)
npm test && result=0 || result=$?
status=failed
if [ "$result" -eq 0 ]; then status=passed; fi
npx itiha run finish --id "$id" --status "$status" --exit-code "$result" --verify-cmd "npm test"
```

Use `--summary` and `--commit <sha>` on finish to explain and link the change. If interrupted, finish the open run with `--status halted`. Omit the ID only when one CLI run is open. Start and finish append records under one ID. Passing verification leaves the task in progress for acceptance. The existing autonomous runner still uses `itiha run --dry-run` or `itiha run --exec-cmd ...`.

## Using the Dashboard When Running in the Cloud

When an agent runs `itiha` inside a remote container or cloud sandbox where `localhost:4321` isn't reachable:

1. **MCP Apps (`ui://itiha/dashboard.html`)** — Hosts supporting `io.modelcontextprotocol/ui` render the interactive dashboard in a sandboxed iframe when calling `open_dashboard` (with graceful Markdown fallback on text-only hosts).
2. **Self-contained HTML snapshot (`itiha ui --export .itiha/exports/dashboard.html`)** — Single offline file bundling the SPA + scrubbed read-only JSON snapshot (egress secret-scrub assertion runs before write).
3. **Token-gated remote forwarding** — `itiha ui --host 0.0.0.0 --port 4321 --token auto` for Codespaces, devcontainers, or SSH port forwarding.

## MCP Configuration

```json
{
  "mcpServers": {
    "itiha": {
      "command": "npx",
      "args": ["-y", "itiha", "mcp", "--repo", "."]
    }
  }
}
```

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## License

MIT
