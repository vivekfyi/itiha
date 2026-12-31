import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import type { StorageAdapter } from '../storage/adapter.js';
import { getMeta, setMeta } from '../storage/db.js';
import { withWriteLock } from '../storage/lock.js';
import { scrubText, scrubValue, truncatePayload } from '../scrubber/index.js';
import { appendJsonl } from '../ledger/jsonl.js';
import { loadConfig } from '../ledger/markdown.js';
import { writeStateSnapshot } from '../ledger/sync.js';
import type { ItihaPaths } from '../ledger/paths.js';
import type { RunEntry, SessionEvent } from '../schemas/index.js';
import type { NativeLogAdapter } from './types.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter } from './codex.js';
import { cursorAdapter } from './cursor.js';

export const DEFAULT_ADAPTERS: NativeLogAdapter[] = [
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
];

function normalizePathPrefix(p: string): string {
  const abs = resolve(p);
  return abs.endsWith(sep) ? abs : `${abs}${sep}`;
}

export function matchesRepoRoot(cwd: string | undefined, filePath: string, repoRoot: string): boolean {
  const target = normalizePathPrefix(repoRoot);
  if (cwd) {
    const candidate = normalizePathPrefix(cwd);
    if (candidate.startsWith(target)) return true;
  }
  // Claude Code encodes project directory path with hyphens (e.g. -home-user-repo)
  const slug = resolve(repoRoot).replace(/[^A-Za-z0-9]/g, '-');
  if (slug.length > 4 && filePath.includes(slug)) return true;
  return false;
}

export function walkFiles(dir: string, filter: (p: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile() && filter(full)) results.push(full);
    }
  }
  return results;
}

export interface IngestFileResult {
  ingested: boolean;
  runId?: string;
  eventsAdded: number;
  redactions: number;
}

/**
 * Incrementally ingest a single native agent log file into `.itiha/sessions/`
 * and SQLite. Always runs mandatory secret scrubbing + payload truncation
 * before writing any byte to disk or SQLite.
 */
export function ingestNativeLogFile(
  filePath: string,
  adapter: NativeLogAdapter,
  paths: ItihaPaths,
  db: StorageAdapter,
  opts: { forceRepoMatch?: boolean } = {},
): IngestFileResult {
  if (!existsSync(filePath)) return { ingested: false, eventsAdded: 0, redactions: 0 };

  const cfg = loadConfig(paths.configFile);
  const pathHash = createHash('sha256').update(resolve(filePath)).digest('hex').slice(0, 16);
  const cursorKey = `cursor:${pathHash}`;
  const stat = statSync(filePath);
  const prevOffset = Number.parseInt(getMeta(db, cursorKey) ?? '0', 10) || 0;
  if (stat.size <= prevOffset) {
    return { ingested: false, eventsAdded: 0, redactions: 0 };
  }

  const rawBuf = readFileSync(filePath);
  const slice = rawBuf.subarray(prevOffset).toString('utf8');
  const lines = slice.split(/\r?\n/);

  const parsedEvents: Array<ReturnType<NativeLogAdapter['parseLine']>> = [];
  let detectedCwd: string | undefined;
  let detectedModel: string | undefined;
  let tokensIn = 0;
  let tokensOut = 0;
  let tokensCached = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const parsed = adapter.parseLine(obj);
    if (!parsed) continue;
    if (parsed.cwd && !detectedCwd) detectedCwd = parsed.cwd;
    if (parsed.model) detectedModel = parsed.model;
    if (parsed.tokens) {
      tokensIn += parsed.tokens.input ?? 0;
      tokensOut += parsed.tokens.output ?? 0;
      tokensCached += parsed.tokens.cached ?? 0;
    }
    parsedEvents.push(parsed);
  }

  if (parsedEvents.length === 0) {
    setMeta(db, cursorKey, String(stat.size));
    return { ingested: false, eventsAdded: 0, redactions: 0 };
  }

  if (!opts.forceRepoMatch && !matchesRepoRoot(detectedCwd, filePath, paths.repoRoot)) {
    // Advance cursor so unowned logs aren't repeatedly rescanned
    setMeta(db, cursorKey, String(stat.size));
    return { ingested: false, eventsAdded: 0, redactions: 0 };
  }

  const runId = `run_${adapter.agent.replace(/[^a-z0-9]/gi, '')}_${pathHash}`;
  const sessionRelPath = `sessions/${runId}.jsonl`;
  const sessionAbsPath = join(paths.ledgerDir, sessionRelPath);

  const scrubOpts = {
    base64Threshold: cfg.scrubber.entropy_base64_threshold,
    hexThreshold: cfg.scrubber.entropy_hex_threshold,
    extraPatterns: cfg.scrubber.extra_patterns,
  };

  return withWriteLock(paths.lockFile, () => {
    const existingSeqRow = db
      .prepare(`SELECT COALESCE(MAX(seq), -1) AS m FROM session_events WHERE run_id = ?`)
      .get<{ m: number }>(runId);
    let seq = (existingSeqRow?.m ?? -1) + 1;
    let redactions = 0;
    const rulesHit = new Set<string>();
    const normalized: SessionEvent[] = [];

    for (const pe of parsedEvents) {
      if (!pe) continue;
      // 1. Scrub content + raw passthrough IN MEMORY before truncation or persistence
      const scrubbedContent = scrubText(pe.content, scrubOpts);
      redactions += scrubbedContent.redactions;
      for (const r of scrubbedContent.rulesHit) rulesHit.add(r);

      const scrubbedRaw = scrubValue(pe.raw, scrubOpts);
      redactions += scrubbedRaw.redactions;
      for (const r of scrubbedRaw.rulesHit) rulesHit.add(r);

      // 2. Truncate oversized payloads (data URIs, massive file dumps)
      const trunc = truncatePayload(scrubbedContent.text, cfg.max_payload_bytes);

      normalized.push({
        schema_version: 1,
        seq: seq++,
        run_id: runId,
        ts: pe.ts,
        role: pe.role,
        content: trunc.content,
        truncated: trunc.truncated,
        original_bytes: trunc.originalBytes,
        tool_name: pe.tool_name,
        raw: scrubbedRaw.value,
      });
    }

    mkdirSync(paths.sessionsDir, { recursive: true });
    for (const ev of normalized) {
      appendJsonl(sessionAbsPath, ev);
    }

    const firstTs = normalized[0]?.ts ?? new Date().toISOString();
    const lastTs = normalized[normalized.length - 1]?.ts ?? firstTs;
    const durationMs = Math.max(
      0,
      new Date(lastTs).getTime() - new Date(firstTs).getTime(),
    );
    const firstUser = normalized.find((e) => e.role === 'user');
    const summaryBase = firstUser?.content ?? `${adapter.label} session (${basename(filePath)})`;
    const summary = summaryBase.replace(/\s+/g, ' ').slice(0, 240);

    const runEntry: RunEntry = {
      schema_version: 1,
      run_id: runId,
      ts_start: firstTs,
      ts_end: lastTs,
      duration_ms: Number.isFinite(durationMs) ? durationMs : 0,
      agent: adapter.agent,
      model: detectedModel ?? 'unknown',
      attempt: 1,
      error_class: 'none',
      status: 'passed',
      summary,
      files_changed: [],
      session_path: sessionRelPath,
      adr_ids: [],
      tokens:
        tokensIn + tokensOut + tokensCached > 0
          ? { input: tokensIn, output: tokensOut, cached: tokensCached }
          : undefined,
      scrub_stats: {
        redactions,
        rules_hit: Array.from(rulesHit),
      },
    };

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO runs (
          run_id, ts_start, ts_end, duration_ms, task_id, agent, model, attempt,
          error_class, status, summary, files_changed_json, session_path,
          tokens_in, tokens_out, tokens_cached, estimated_cost_usd
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, 1, 'none', 'passed', ?, '[]', ?, ?, ?, ?, 0)
        ON CONFLICT(run_id) DO UPDATE SET
          ts_end = excluded.ts_end,
          duration_ms = excluded.duration_ms,
          model = CASE WHEN excluded.model != 'unknown' THEN excluded.model ELSE runs.model END,
          tokens_in = runs.tokens_in + excluded.tokens_in,
          tokens_out = runs.tokens_out + excluded.tokens_out,
          tokens_cached = runs.tokens_cached + excluded.tokens_cached`,
      ).run(
        runEntry.run_id,
        runEntry.ts_start,
        runEntry.ts_end,
        runEntry.duration_ms,
        runEntry.agent,
        runEntry.model,
        runEntry.summary,
        runEntry.session_path ?? null,
        tokensIn,
        tokensOut,
        tokensCached,
      );

      const insertEv = db.prepare(
        `INSERT OR IGNORE INTO session_events (
          run_id, seq, ts, role, tool_name, content, truncated, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ev of normalized) {
        insertEv.run(
          ev.run_id,
          ev.seq,
          ev.ts,
          ev.role,
          ev.tool_name ?? null,
          ev.content,
          ev.truncated ? 1 : 0,
          ev.raw ? JSON.stringify(ev.raw) : null,
        );
      }
      setMeta(db, cursorKey, String(stat.size));
    });
    tx();

    // Keep index.jsonl append-only on new runs (re-write avoided)
    const indexHasRun = existsSync(paths.indexFile)
      ? readFileSync(paths.indexFile, 'utf8').includes(`"${runId}"`)
      : false;
    if (!indexHasRun) {
      appendJsonl(paths.indexFile, runEntry);
    }

    writeStateSnapshot(paths, db);
    return {
      ingested: true,
      runId,
      eventsAdded: normalized.length,
      redactions,
    };
  });
}

export interface BackfillReport {
  filesScanned: number;
  filesIngested: number;
  eventsAdded: number;
  redactions: number;
}

export function ingestAllNativeLogs(
  paths: ItihaPaths,
  db: StorageAdapter,
  opts: { homeDir?: string; extraDirs?: Array<{ adapter: NativeLogAdapter; dir: string }>; forceRepoMatch?: boolean } = {},
): BackfillReport {
  const home = opts.homeDir ?? homedir();
  const report: BackfillReport = {
    filesScanned: 0,
    filesIngested: 0,
    eventsAdded: 0,
    redactions: 0,
  };

  const sources: Array<{ adapter: NativeLogAdapter; dir: string }> =
    opts.extraDirs ??
    DEFAULT_ADAPTERS.flatMap((adapter) =>
      adapter.getDefaultDirs(home).map((dir) => ({ adapter, dir })),
    );

  for (const src of sources) {
    const files = walkFiles(src.dir, (p) => src.adapter.matchesFile(p));
    for (const file of files) {
      report.filesScanned++;
      const res = ingestNativeLogFile(file, src.adapter, paths, db, {
        forceRepoMatch: opts.forceRepoMatch,
      });
      if (res.ingested) {
        report.filesIngested++;
        report.eventsAdded += res.eventsAdded;
        report.redactions += res.redactions;
      }
    }
  }

  return report;
}

export function writeFileSafe(filePath: string, content: string): void {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}
