import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import * as z from 'zod';
import {
  appendJsonl,
  applyBoardEvent,
  assertNoSecrets,
  buildDashboardSnapshot,
  dashboardMarkdown,
  portableSnapshot,
  computeProjectState,
  formatTaskId,
  getItihaPaths,
  getNextTaskSeq,
  getSessionEvents,
  getTaskById,
  listDecisions,
  listMaterializedTasks,
  listPostmortems,
  listRuns,
  loadConfig,
  newEventId,
  openItihaDb,
  parseVisionFile,
  searchAllFts,
  searchDecisionsFts,
  searchPostmortemsFts,
  syncLedgerFromDisk,
  writePostmortemFile,
  writeStateSnapshot,
  type BoardEvent,
  type ItihaPaths,
  type ProjectStateSnapshot,
  type StorageAdapter,
} from '@itiha/core';

export const MCP_APP_RESOURCE_URI = 'ui://itiha/dashboard.html';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

export function findDistAsset(relPath: string): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, `../${relPath}`),
    resolve(here, `../../dist/${relPath}`),
    resolve(here, `../../../dist/${relPath}`),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function formatMarkdownDashboardSummary(state: ProjectStateSnapshot): string {
  const lines = [
    `# itiha — ${state.project_name} (${state.project_key})`,
    '',
    `- **Tasks:** ${state.counts.total_tasks} total | ${state.counts.ready} ready | ${state.counts.in_progress} in progress | ${state.counts.blocked} blocked | ${state.counts.done} done`,
    `- **Ledger:** ${state.counts.total_runs} runs | ${state.counts.total_decisions} ADRs | ${state.counts.total_postmortems} post-mortems`,
    `- **Telemetry:** $${state.totals.cost_usd.toFixed(4)} est. cost | ${state.totals.tokens_in + state.totals.tokens_out} tokens | ${(state.totals.duration_ms / 1000).toFixed(1)}s`,
  ];
  if (state.blocked_tasks.length > 0) {
    lines.push('', '## Blocked');
    for (const t of state.blocked_tasks) lines.push(`- **${t.task_id}** ${t.title}`);
  }
  if (state.active_tasks.length > 0) {
    lines.push('', '## In Progress');
    for (const t of state.active_tasks) lines.push(`- **${t.task_id}** ${t.title}`);
  }
  if (state.last_run) {
    lines.push(
      '',
      `## Last Run`,
      `- \`${state.last_run.run_id}\` (${state.last_run.agent}/${state.last_run.model}) — **${state.last_run.status}** (attempt ${state.last_run.attempt}/3): ${state.last_run.summary}`,
    );
  }
  lines.push('', '*Tip: run `itiha ui --export .itiha/exports/dashboard.html` for a portable offline UI artifact.*');
  return lines.join('\n');
}

export function createItihaMcpServer(repoRoot: string): {
  server: McpServer;
  db: StorageAdapter;
  paths: ItihaPaths;
  close: () => void;
} {
  const paths = getItihaPaths(resolve(repoRoot));
  const db = openItihaDb(paths.dbFile);
  if (existsSync(paths.ledgerDir)) {
    syncLedgerFromDisk(paths, db);
  }

  const refresh = () => {
    if (existsSync(paths.ledgerDir)) syncLedgerFromDisk(paths, db);
  };

  const server = new McpServer(
    { name: 'itiha', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {} } },
  );

  // --- Ledger Tools ---

  server.registerTool(
    'search_decisions',
    {
      title: 'Search ADRs',
      description: 'Search Architecture Decision Records (.itiha/decisions/) using SQLite FTS5.',
      inputSchema: z.object({
        query: z.string().default(''),
        domain: z.string().optional(),
        limit: z.number().int().min(1).max(30).default(8),
      }),
    },
    async ({ query, domain, limit }) => {
      refresh();
      const hits = searchDecisionsFts(db, query, domain, limit).map((d) => ({
        adr_id: d.adr_id,
        title: d.title,
        status: d.status,
        domain: d.domain,
        supersedes: d.supersedes,
        superseded_by: d.superseded_by,
        excerpt: d.body.slice(0, 400),
      }));
      const text = hits.length
        ? hits.map((h) => `[ADR-${h.adr_id}] ${h.title} (${h.status})\n${h.excerpt}`).join('\n\n---\n\n')
        : 'No matching ADRs found.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { decisions: hits },
      };
    },
  );

  server.registerTool(
    'get_recent_runs',
    {
      title: 'Get Recent Runs',
      description: 'Retrieve structured summaries and verification outcomes from recent agent runs.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(10),
        task_id: z.string().optional(),
        status: z.enum(['passed', 'failed', 'halted', 'running']).optional(),
        agent: z.enum(['claude-code', 'codex', 'cursor', 'custom']).optional(),
      }),
    },
    async ({ limit, task_id, status, agent }) => {
      refresh();
      const runs = listRuns(db, { taskId: task_id, status, agent, limit });
      const text = runs.length
        ? runs
            .map(
              (r) =>
                `${r.run_id} | ${r.task_id ?? '-'} | ${r.status} (attempt ${r.attempt}/3, ${r.error_class}) | ${r.agent}/${r.model}\n  ${r.summary}`,
            )
            .join('\n')
        : 'No runs recorded yet.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { runs },
      };
    },
  );

  server.registerTool(
    'search_postmortems',
    {
      title: 'Search Post-Mortems',
      description: 'Surface historical failure modes and 3-attempt retry-cap post-mortems before retrying.',
      inputSchema: z.object({
        query: z.string().default(''),
        limit: z.number().int().min(1).max(20).default(5),
      }),
    },
    async ({ query, limit }) => {
      refresh();
      const pms = searchPostmortemsFts(db, query, limit).map((p) => ({
        pm_id: p.pm_id,
        task_id: p.task_id,
        run_id: p.run_id,
        title: p.title,
        root_cause: p.root_cause,
        path: p.path,
      }));
      const text = pms.length
        ? pms.map((p) => `[${p.pm_id}] ${p.title} (task: ${p.task_id ?? '-'})\n  Root cause: ${p.root_cause}`).join('\n\n')
        : 'No matching post-mortems found.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { postmortems: pms },
      };
    },
  );

  server.registerTool(
    'search_ledger',
    {
      title: 'Search Entire Ledger',
      description: 'Full-text FTS5 search across scrubbed session transcripts, ADRs, and post-mortems.',
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(40).default(15),
      }),
    },
    async ({ query, limit }) => {
      refresh();
      const results = searchAllFts(db, query, limit);
      const text = results.length
        ? results.map((r) => `[${r.kind}] ${r.title}: ${r.snippet}`).join('\n')
        : 'No matches.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { results },
      };
    },
  );

  // --- Board Tools ---

  server.registerTool(
    'get_project_state',
    {
      title: 'Get Project State',
      description: 'Compute live project snapshot (task counts, active/blocked items, telemetry rollup, last run).',
      inputSchema: z.object({}),
    },
    async () => {
      refresh();
      const cfg = loadConfig(paths.configFile);
      const vision = parseVisionFile(paths.visionFile, cfg.project_key, cfg.project_name);
      const state = computeProjectState(db, vision.project_key, vision.name);
      return {
        content: [{ type: 'text', text: formatMarkdownDashboardSummary(state) }],
        structuredContent: { state },
      };
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List Board Tasks',
      description: 'Filter tasks materialized from .itiha/board/tasks.events.jsonl.',
      inputSchema: z.object({
        milestone: z.string().optional(),
        status: z.enum(['pending', 'in_progress', 'blocked', 'done', 'cancelled']).optional(),
        owner: z.enum(['human', 'agent', 'unassigned']).optional(),
        ready: z.boolean().optional(),
      }),
    },
    async ({ milestone, status, owner, ready }) => {
      refresh();
      const tasks = listMaterializedTasks(db, { milestone, status, owner, ready });
      const text = tasks.length
        ? tasks
            .map(
              (t) =>
                `${t.task_id} [${t.status}]${t.is_ready ? ' (READY)' : ''} ${t.title} — owner:${t.owner.type} | cost:$${t.telemetry.total_cost_usd.toFixed(4)}`,
            )
            .join('\n')
        : 'No matching tasks.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { tasks },
      };
    },
  );

  server.registerTool(
    'create_task',
    {
      title: 'Create Board Task',
      description: 'Append a new <KEY>-<NNN> task event (also used for the park-don\'t-fix rule).',
      inputSchema: z.object({
        title: z.string().min(1),
        description: z.string().default(''),
        type: z.enum(['task', 'checkpoint']).default('task'),
        milestone: z.string().optional(),
        owner_type: z.enum(['human', 'agent', 'unassigned']).default('unassigned'),
        owner_id: z.string().optional(),
        depends_on: z.array(z.string()).default([]),
        allowed_paths: z.array(z.string()).optional(),
        checks: z.array(z.string()).default([]),
        verify_cmd: z.string().optional(),
        parked_from_run_id: z.string().optional(),
      }),
    },
    async (args) => {
      refresh();
      const cfg = loadConfig(paths.configFile);
      const taskId = formatTaskId(cfg.project_key, getNextTaskSeq(db, cfg.project_key));
      const ev: BoardEvent = {
        event_id: newEventId(),
        ts: new Date().toISOString(),
        task_id: taskId,
        actor: { type: 'agent' },
        op: 'create_task',
        title: args.title,
        description: args.description,
        type: args.type,
        milestone: args.milestone,
        owner: args.owner_id ? { type: args.owner_type, id: args.owner_id } : { type: args.owner_type },
        depends_on: args.depends_on,
        allowed_paths: args.allowed_paths,
        acceptance: { checks: args.checks, verify_cmd: args.verify_cmd },
        parked_from_run_id: args.parked_from_run_id,
      };
      appendJsonl(paths.eventsFile, ev, paths.lockFile);
      applyBoardEvent(db, ev);
      writeStateSnapshot(paths, db);
      return {
        content: [{ type: 'text', text: `Created task ${taskId}: ${args.title}` }],
        structuredContent: { task_id: taskId, event: ev },
      };
    },
  );

  server.registerTool(
    'update_task_status',
    {
      title: 'Update Task Status',
      description:
        'Append a set_status event and optional run/ADR/post-mortem links. Enforces human-owner protection.',
      inputSchema: z.object({
        task_id: z.string().min(1),
        status: z.enum(['pending', 'in_progress', 'blocked', 'done', 'cancelled']),
        reason: z.string().optional(),
        run_id: z.string().optional(),
        adr_id: z.string().optional(),
        postmortem_path: z.string().optional(),
        locked_by: z.string().nullable().optional(),
        branch: z.string().nullable().optional(),
        attempt: z.number().int().min(1).max(3).optional(),
        error_class: z.enum(['none', 'code_logic', 'infra_transient', 'scope_violation', 'budget_exceeded']).optional(),
        verify_output: z.string().optional(),
        override_human_owner: z.boolean().default(false),
      }),
    },
    async (args) => {
      refresh();
      const existing = getTaskById(db, args.task_id);
      if (!existing) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Task ${args.task_id} not found.` }],
        };
      }
      if (existing.owner.type === 'human' && !args.override_human_owner) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Refused: ${args.task_id} is human-owned (read-only for agents unless override_human_owner=true).`,
            },
          ],
        };
      }

      const now = new Date().toISOString();
      let effectiveStatus = args.status;
      let autoPmPath = args.postmortem_path;

      // Auto-block & write post-mortem on 3-attempt code_logic retry cap
      if (args.attempt === 3 && args.error_class === 'code_logic' && !autoPmPath) {
        effectiveStatus = 'blocked';
        autoPmPath = writePostmortemFile(paths.postmortemsDir, {
          taskId: args.task_id,
          runId: args.run_id ?? `manual_${Date.now()}`,
          title: `${args.task_id} hit 3-attempt retry cap`,
          rootCause: args.reason ?? 'Failed verification on attempt 3/3.',
          verifyOutput: args.verify_output,
        });
      }

      const statusEv: BoardEvent = {
        event_id: newEventId(),
        ts: now,
        task_id: args.task_id,
        actor: args.override_human_owner ? { type: 'human' } : { type: 'agent' },
        op: 'set_status',
        status: effectiveStatus,
        reason: args.reason,
        locked_by: args.locked_by,
        branch: args.branch,
        override_human_owner: args.override_human_owner,
      };
      appendJsonl(paths.eventsFile, statusEv, paths.lockFile);
      applyBoardEvent(db, statusEv);

      if (args.run_id) {
        const linkRun: BoardEvent = {
          event_id: newEventId(),
          ts: now,
          task_id: args.task_id,
          actor: { type: 'agent' },
          op: 'link_run',
          run_id: args.run_id,
        };
        appendJsonl(paths.eventsFile, linkRun, paths.lockFile);
        applyBoardEvent(db, linkRun);
      }
      if (args.adr_id) {
        const linkAdr: BoardEvent = {
          event_id: newEventId(),
          ts: now,
          task_id: args.task_id,
          actor: { type: 'agent' },
          op: 'link_adr',
          adr_id: args.adr_id,
        };
        appendJsonl(paths.eventsFile, linkAdr, paths.lockFile);
        applyBoardEvent(db, linkAdr);
      }
      if (autoPmPath) {
        const linkPm: BoardEvent = {
          event_id: newEventId(),
          ts: now,
          task_id: args.task_id,
          actor: { type: 'agent' },
          op: 'link_postmortem',
          postmortem_path: autoPmPath,
        };
        appendJsonl(paths.eventsFile, linkPm, paths.lockFile);
        applyBoardEvent(db, linkPm);
      }

      writeStateSnapshot(paths, db);
      return {
        content: [
          {
            type: 'text',
            text: `Updated ${args.task_id} -> ${effectiveStatus}${autoPmPath ? ` (post-mortem: ${autoPmPath})` : ''}`,
          },
        ],
        structuredContent: {
          task_id: args.task_id,
          status: effectiveStatus,
          postmortem_path: autoPmPath ?? null,
        },
      };
    },
  );

  server.registerTool(
    'add_task_note',
    {
      title: 'Add Task Note',
      description: 'Append a human/supervisor note to tasks.events.jsonl for next-attempt guidance.',
      inputSchema: z.object({
        task_id: z.string().min(1),
        note: z.string().min(1),
        inject_next_attempt: z.boolean().default(true),
      }),
    },
    async ({ task_id, note, inject_next_attempt }) => {
      refresh();
      const ev: BoardEvent = {
        event_id: newEventId(),
        ts: new Date().toISOString(),
        task_id,
        actor: { type: 'human' },
        op: 'add_note',
        note,
        inject_next_attempt,
      };
      appendJsonl(paths.eventsFile, ev, paths.lockFile);
      applyBoardEvent(db, ev);
      writeStateSnapshot(paths, db);
      return {
        content: [{ type: 'text', text: `Added note to ${task_id}.` }],
        structuredContent: { event: ev },
      };
    },
  );

  // --- Cloud-Compatible UI / Snapshot Tools ---

  server.registerTool(
    'get_dashboard_snapshot',
    {
      title: 'Get Dashboard Snapshot',
      description: 'Return the scrubbed JSON snapshot powering the itiha dashboard UI and MCP App.',
      inputSchema: z.object({
        include_sessions: z.enum(['recent', 'all', 'none']).default('recent'),
      }),
    },
    async ({ include_sessions }) => {
      refresh();
      const snapshot = buildDashboardSnapshot(paths, db, { includeSessions: include_sessions });
      assertNoSecrets(JSON.stringify(snapshot));
      return {
        content: [{ type: 'text', text: dashboardMarkdown(portableSnapshot(snapshot, loadConfig(paths.configFile))) }],
        structuredContent: { snapshot },
      };
    },
  );

  server.registerTool(
    'open_dashboard',
    {
      title: 'Open itiha Dashboard',
      description:
        'Open the interactive itiha provenance & board dashboard inline in MCP Apps-capable cloud chat hosts (falls back to a concise Markdown summary on text-only clients).',
      inputSchema: z.object({
        tab: z.enum(['board', 'ledger', 'vision']).default('board'),
      }),
      _meta: {
        ui: {
          resourceUri: MCP_APP_RESOURCE_URI,
        },
      },
    },
    async ({ tab }) => {
      refresh();
      const snapshot = buildDashboardSnapshot(paths, db, { includeSessions: 'recent' });
      assertNoSecrets(JSON.stringify(snapshot));
      return {
        content: [{ type: 'text', text: dashboardMarkdown(portableSnapshot(snapshot, loadConfig(paths.configFile))) }],
        structuredContent: { tab, snapshot },
      };
    },
  );

  // --- Resources ---

  server.registerResource(
    'dashboard-app',
    MCP_APP_RESOURCE_URI,
    {
      title: 'itiha Interactive Dashboard',
      description: 'Sandboxed single-file HTML MCP App rendering the itiha Board & Ledger UI.',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: {
        ui: {
          csp: {
            connectDomains: [],
            resourceDomains: [],
          },
        },
      },
    },
    async () => {
      const htmlPath = findDistAsset('mcp-app.html');
      const html = htmlPath
        ? readFileSync(htmlPath, 'utf8')
        : '<!doctype html><html><body><p>itiha MCP App bundle not built. Run <code>pnpm build:ui</code>.</p></body></html>';
      return {
        contents: [{ uri: MCP_APP_RESOURCE_URI, mimeType: MCP_APP_MIME_TYPE, text: html }],
      };
    },
  );

  server.registerResource(
    'vision',
    'itiha://vision',
    { title: 'Project Vision', description: 'Human-owned vision.md scope document.', mimeType: 'text/markdown' },
    async () => {
      const raw = existsSync(paths.visionFile) ? readFileSync(paths.visionFile, 'utf8') : '';
      return {
        contents: [{ uri: 'itiha://vision', mimeType: 'text/markdown', text: raw }],
      };
    },
  );

  server.registerResource(
    'decision',
    new ResourceTemplate('itiha://decisions/{adr_id}', {
      list: async () => ({
        resources: listDecisions(db).map((d) => ({
          uri: `itiha://decisions/${d.adr_id}`,
          name: `ADR-${d.adr_id}: ${d.title}`,
          mimeType: 'text/markdown',
        })),
      }),
    }),
    { title: 'ADR Document', description: 'Architecture Decision Record Markdown.', mimeType: 'text/markdown' },
    async (uri, vars) => {
      refresh();
      const adrId = String(vars.adr_id ?? '');
      const dec = listDecisions(db).find((d) => d.adr_id === adrId);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'text/markdown',
            text: dec ? `# ${dec.title}\n\n${dec.body}` : `ADR ${adrId} not found.`,
          },
        ],
      };
    },
  );

  server.registerResource(
    'postmortem',
    new ResourceTemplate('itiha://postmortems/{pm_id}', {
      list: async () => ({
        resources: listPostmortems(db).map((p) => ({
          uri: `itiha://postmortems/${p.pm_id}`,
          name: p.title,
          mimeType: 'text/markdown',
        })),
      }),
    }),
    { title: 'Post-Mortem Report', description: 'Retry-cap failure RCA Markdown.', mimeType: 'text/markdown' },
    async (uri, vars) => {
      refresh();
      const pmId = String(vars.pm_id ?? '');
      const pm = listPostmortems(db).find((p) => p.pm_id === pmId);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'text/markdown',
            text: pm ? pm.body : `Post-mortem ${pmId} not found.`,
          },
        ],
      };
    },
  );

  server.registerResource(
    'session',
    new ResourceTemplate('itiha://sessions/{run_id}', {
      list: async () => ({
        resources: listRuns(db, { limit: 50 }).map((r) => ({
          uri: `itiha://sessions/${r.run_id}`,
          name: `${r.run_id} (${r.agent})`,
          mimeType: 'application/json',
        })),
      }),
    }),
    { title: 'Scrubbed Session', description: 'Normalized secret-scrubbed session events.', mimeType: 'application/json' },
    async (uri, vars) => {
      refresh();
      const runId = String(vars.run_id ?? '');
      const page = getSessionEvents(db, runId, 0, 200);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify(page),
          },
        ],
      };
    },
  );

  return {
    server,
    db,
    paths,
    close: () => {
      db.close();
    },
  };
}
