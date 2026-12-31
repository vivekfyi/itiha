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
