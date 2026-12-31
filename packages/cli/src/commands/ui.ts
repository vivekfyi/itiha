import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { watch as chokidarWatch } from 'chokidar';
import {
  appendJsonl,
  applyBoardEvent,
  buildDashboardSnapshot,
  buildGlobalPulse,
  exportSnapshotHtml,
  getItihaPaths,
  loadConfig,
  scrubOptions,
  scrubValue,
  getSessionEvents,
  newEventId,
  openItihaDb,
  readRunnerControl,
  searchAllFts,
  setRunnerControl,
  syncLedgerFromDisk,
  writeStateSnapshot,
  type BoardEvent,
  type SessionIncludeMode,
  type TaskStatus,
} from '@itiha/core';
import { findDistAsset } from '../mcp/server.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export function runUiExport(opts: {
  repoRoot: string;
  outPath: string;
  includeSessions?: SessionIncludeMode;
}): { path: string; bytes: number } {
  const paths = getItihaPaths(resolve(opts.repoRoot));
  const db = openItihaDb(':memory:');
  try {
    const report = syncLedgerFromDisk(paths, db, false);
    if (report.errors.length) throw new Error('Fix invalid ledger records before export.');
    const snapshot = buildDashboardSnapshot(paths, db, {
      includeSessions: opts.includeSessions ?? 'recent',
    });
    const mcpAppHtml = findDistAsset('mcp-app.html');
    const spaIndex = findDistAsset('ui/index.html');
    const templatePath = mcpAppHtml ?? spaIndex;
    if (!templatePath) {
      throw new Error('UI bundle not found. Run `pnpm build:ui` first.');
    }
    const template = readFileSync(templatePath, 'utf8');
    const config = loadConfig(paths.configFile);
    const clean = scrubValue(snapshot, scrubOptions(config)).value;
    return exportSnapshotHtml(resolve(opts.outPath), template, clean, config);
  } finally {
    db.close();
  }
}

export async function startUiServer(opts: {
  repoRoot: string;
  host?: string;
  port?: number;
  token?: string;
}): Promise<{ url: string; token: string; close: () => Promise<void> }> {
  const paths = getItihaPaths(resolve(opts.repoRoot));
  const db = openItihaDb(paths.dbFile);
  if (existsSync(paths.ledgerDir)) {
    syncLedgerFromDisk(paths, db);
  }

  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4321;
  const token =
    opts.token === 'auto'
      ? randomBytes(20).toString('base64url')
      : (opts.token ?? '');

  const uiDir = findDistAsset('ui');
  const sseClients = new Set<ServerResponse>();
  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  let watchTimer: NodeJS.Timeout | null = null;
  const watcher = chokidarWatch(
    [paths.indexFile, paths.decisionsDir, paths.postmortemsDir, paths.eventsFile, paths.visionFile],
    { ignoreInitial: true },
  );
  watcher.on('all', () => {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      try {
        syncLedgerFromDisk(paths, db);
        broadcast('update', { ts: new Date().toISOString() });
      } catch {
        // ignore transient write errors
      }
    }, 250);
  });

  const isAuthorized = (req: IncomingMessage, url: URL): boolean => {
    if (!token) return true;
    const header = req.headers.authorization;
    if (header === `Bearer ${token}`) return true;
    if (url.searchParams.get('token') === token) return true;
    return false;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    const pathname = url.pathname;

    // API routes require token if configured
    if (pathname.startsWith('/api/')) {
      if (!isAuthorized(req, url)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      try {
        if (pathname === '/api/snapshot' && req.method === 'GET') {
          syncLedgerFromDisk(paths, db);
          const snap = buildDashboardSnapshot(paths, db, { includeSessions: 'none' });
          sendJson(res, 200, snap);
          return;
        }

        if (pathname === '/api/search' && req.method === 'GET') {
          const q = url.searchParams.get('q') ?? '';
          const results = searchAllFts(db, q, 25);
          sendJson(res, 200, { results });
          return;
        }

        const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
        if (sessionMatch && req.method === 'GET') {
          const runId = decodeURIComponent(sessionMatch[1]!);
          const offset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0;
          const limit = Number.parseInt(url.searchParams.get('limit') ?? '200', 10) || 200;
          sendJson(res, 200, getSessionEvents(db, runId, offset, limit));
          return;
        }

        const statusMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/status$/);
        if (statusMatch && req.method === 'POST') {
          const taskId = decodeURIComponent(statusMatch[1]!);
          const body = await readBody(req);
          const status = String(body.status ?? '') as TaskStatus;
          const ev: BoardEvent = {
            event_id: newEventId(),
            ts: new Date().toISOString(),
            task_id: taskId,
            actor: { type: 'human' },
            op: 'set_status',
            status,
            reason: typeof body.reason === 'string' ? body.reason : undefined,
            override_human_owner: true,
          };
          appendJsonl(paths.eventsFile, ev, paths.lockFile);
          applyBoardEvent(db, ev);
          writeStateSnapshot(paths, db);
          broadcast('update', { task_id: taskId, status });
          sendJson(res, 200, { ok: true, event: ev });
          return;
        }

        const noteMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/notes$/);
        if (noteMatch && req.method === 'POST') {
          const taskId = decodeURIComponent(noteMatch[1]!);
          const body = await readBody(req);
          const note = String(body.note ?? '').trim();
          if (!note) {
            sendJson(res, 400, { error: 'Note text is required' });
            return;
          }
          const ev: BoardEvent = {
            event_id: newEventId(),
            ts: new Date().toISOString(),
            task_id: taskId,
            actor: { type: 'human' },
            op: 'add_note',
            note,
            inject_next_attempt: true,
          };
          appendJsonl(paths.eventsFile, ev, paths.lockFile);
          applyBoardEvent(db, ev);
          writeStateSnapshot(paths, db);
          broadcast('update', { task_id: taskId });
          sendJson(res, 200, { ok: true, event: ev });
          return;
        }

        if (pathname === '/api/pulse' && req.method === 'GET') {
          sendJson(res, 200, buildGlobalPulse());
          return;
        }

        if (pathname === '/api/runner/control' && req.method === 'GET') {
          sendJson(res, 200, readRunnerControl(paths));
          return;
        }

        if (pathname === '/api/runner/control' && req.method === 'POST') {
          const body = await readBody(req);
          const action = String(body.action ?? '') as 'pause' | 'resume' | 'cancel';
          if (action !== 'pause' && action !== 'resume' && action !== 'cancel') {
            sendJson(res, 400, { error: 'Expected action: pause | resume | cancel' });
            return;
          }
          const taskId = typeof body.task_id === 'string' ? body.task_id : undefined;
          const next = setRunnerControl(paths, action, taskId);
          broadcast('update', { runner_control: next });
          sendJson(res, 200, next);
          return;
        }

        if (pathname === '/api/events' && req.method === 'GET') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(': connected\n\n');
          sseClients.add(res);
          req.on('close', () => sseClients.delete(res));
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    // Static SPA serving
    if (!uiDir) {
      res.statusCode = 503;
      res.end('itiha UI bundle not built. Run `pnpm build:ui`.');
      return;
    }
    const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = join(uiDir, cleanRel);
    const target =
      existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : join(uiDir, 'index.html');
    const mime = MIME_TYPES[extname(target)] ?? 'application/octet-stream';
    res.statusCode = 200;
    res.setHeader('Content-Type', mime);
    res.end(readFileSync(target));
  });

  await new Promise<void>((res) => server.listen(port, host, res));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const displayHost = host === '0.0.0.0' ? 'localhost' : host;
  const url = `http://${displayHost}:${actualPort}${token ? `/?token=${token}` : ''}`;

  return {
    url,
    token,
    close: async () => {
      if (watchTimer) clearTimeout(watchTimer);
      for (const client of sseClients) client.end();
      await watcher.close();
      await new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res())));
      db.close();
    },
  };
}
