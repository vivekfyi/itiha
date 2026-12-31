# AGENTS.md — Behavioral Contract

> Managed with `itiha` (`.itiha/` provenance & project board ledger).

## Commands
- **Verify gate:** `{{VERIFY_CMD}}`

## Repository Topology
- Application code lives outside `.itiha/`.
- Provenance ledger: `.itiha/index.jsonl`, `.itiha/sessions/`, `.itiha/decisions/`, `.itiha/postmortems/`.
- Project board: `.itiha/board/vision.md`, `.itiha/board/tasks.events.jsonl` (append-only).
- Never commit `.itiha/ledger.db*`, `.itiha/board/state.json`, or `.itiha/exports/`.

## Mandatory 4-Phase Execution Loop
1. **Read Context:** Read `AGENTS.md`, the last 10 lines of `.itiha/index.jsonl`, and relevant ADRs in `.itiha/decisions/` (or use the `itiha` MCP tools `get_project_state`, `get_recent_runs`, `search_decisions`, `search_postmortems`).
2. **Execute & Verify:** Implement changes and validate against `{{VERIFY_CMD}}`. Strictly capped at **3 `code_logic` attempts**.
3. **Record Provenance:** On passing verification, record a run entry in `.itiha/index.jsonl`, ensure transcripts are scrubbed in `.itiha/sessions/`, and add/supersede an ADR if architectural boundaries changed. Passing verification does **not** auto-close a task — confirm acceptance criteria before marking `done`.
4. **Halt & Post-Mortem:** On the 3rd failed attempt, halt immediately, write a structured root-cause analysis to `.itiha/postmortems/`, set task status to `blocked`, and return control to the human operator.

## Rules
- **Human-owned protection:** `vision.md` and tasks with `owner.type === "human"` are read-only for agents unless explicitly instructed.
- **Park-don't-fix:** If you spot unrelated bugs or missing helpers mid-run, call `create_task` to park a new `{{PROJECT_KEY}}-<NNN>` item instead of expanding your current diff.
