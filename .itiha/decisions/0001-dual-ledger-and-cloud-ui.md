---
id: "0001"
title: "Dual-Ledger Architecture & 4-Tier Cloud-Compatible Dashboard"
status: accepted
domain: architecture
date: "2026-12-31T08:46:00Z"
supersedes: []
superseded_by: []
---

# Dual-Ledger Architecture & 4-Tier Cloud-Compatible Dashboard

## Context
Developers need local-first provenance across Claude Code, Codex, and Cursor without uploading raw transcripts containing `.env` secrets or proprietary code. Additionally, when an agent runs `itiha` inside a cloud sandbox, `localhost:4321` is unreachable from the developer's browser.

## Decision
- Maintain committed append-only JSONL/Markdown inside `.itiha/` alongside gitignored SQLite WAL + FTS5 (`ledger.db`) and `board/state.json`.
- Enforce mandatory in-memory secret scrubbing (regex + Shannon entropy) before persistence, indexing, MCP responses, or HTML export.
- Ship one Vite + React SPA bundle across four delivery tiers: Local HTTP/SSE (`itiha ui`), MCP Apps `ui://itiha/dashboard.html` sandboxed iframe (`open_dashboard`), self-contained scrubbed HTML snapshot export (`itiha ui --export`), and token-gated remote forwarding (`--host 0.0.0.0 --token auto`).
