# itiha · itiha (ITH)

## Overview

- 6 tasks · 1 pending · 0 in progress · 0 blocked · 5 done
- 5 runs · 2 decisions · 0 post-mortems

## Board

- ITH-001 · done · agent — Scaffold monorepo & Zod schemas
- ITH-002 · done · agent — Mandatory secret scrubber & SQLite FTS5
- ITH-003 · done · agent — MCP v2 stdio & HTTP server
- ITH-004 · done · agent — 4-tier cloud-compatible dashboard UI
- ITH-005 · pending · human — Dogfood M1-M3 on real repo & npm publish
- ITH-006 · done · agent — M4: Autonomous runner, multi-repo Pulse, DAG view & reliability

## Recent runs

- run\_20261231\_PORTABLE · codex · passed · no commit — Added portable dashboard exports and readable HTML fallback, agent setup, tracked run lifecycle, health checks and CI freshness validation. Build, typecheck and 27 tests passed. Tested Akara with and without scripts at four viewport widths and verified a clean tarball installation.
- run\_20261231\_SITE\_VISIBILITY · codex · passed · no commit — Restored the original hero heading and emphasized project-wide visibility in the subtitle, metadata and supporting headings.
- run\_20261231\_SITE\_MEMORY · codex · passed · no commit — Reframed the homepage and social previews around cross-agent project memory. Moved redaction guidance to the privacy FAQ. Static HTML structure, internal links, tab pairing and JavaScript syntax passed. Full pnpm gate unavailable in the site-only workspace. Verified both preview tabs live. Versioned CSS and JS URLs after observing stale layout styles.
- ITH-006 · custom · passed · no commit — Implemented Milestone 4: workspace registry & Global Pulse ATTACH federation, DAG view, board compact, autonomous git worktree runner, serial merge queue, quarantine branch, revert, error classifier, scope/budget guards, HITL Pause/Resume/Cancel, and alerts \(19/19 tests passing\).
- ITH-001 · custom · passed · no commit — Built @itiha/core, @itiha/ui \(SPA + singlefile mcp-app.html\), and itiha CLI/MCP v2 server with 14/14 passing tests.

## Decisions

- ADR-0001 · accepted — Dual-Ledger Architecture & 4-Tier Cloud-Compatible Dashboard
- ADR-0002 · accepted — Keep portable project summaries alongside the ledger

## Post-mortems

None recorded.

## Goals

- Ship reliable, well-documented increments with full provenance
