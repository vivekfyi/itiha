import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInit } from '../src/commands/init.js';
import { runDoctor } from '../src/commands/doctor.js';
import { runUiExport } from '../src/commands/ui.js';

describe('itiha CLI & MCP stdio server', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'itiha-cli-'));
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('initializes .itiha/ and passes doctor checks', () => {
    const res = runInit({ repo, key: 'TST', name: 'SampleRepo' });
    expect(existsSync(res.ledgerDir)).toBe(true);
    expect(existsSync(join(repo, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(repo, '.itiha', 'board', 'vision.md'))).toBe(true);
    expect(existsSync(join(repo, '.itiha', 'ledger.db'))).toBe(true);
    expect(existsSync(join(repo, '.gitignore'))).toBe(true);

    const doc = runDoctor(repo);
    expect(doc.ok).toBe(true);
  });

  it('exports a self-contained HTML snapshot when UI bundle exists', () => {
    runInit({ repo, key: 'EXP', name: 'ExportDemo' });
    const distMcpApp = join(process.cwd(), 'packages/cli/dist/mcp-app.html');
    if (!existsSync(distMcpApp)) return; // skip only if running tests before build

    const out = join(repo, '.itiha/exports/dashboard.html');
    const exp = runUiExport({ repoRoot: repo, outPath: out });
    expect(exp.bytes).toBeGreaterThan(1000);
    const html = readFileSync(out, 'utf8');
    expect(html).toContain('window.__ITIHA_SNAPSHOT__=');
    expect(html).toContain('ExportDemo');
  });

  it('serves clean JSON-RPC over stdio with zero stdout pollution', async () => {
    runInit({ repo, key: 'MCP', name: 'McpTest' });
    const bin = join(process.cwd(), 'packages/cli/dist/bin/itiha.js');
    if (!existsSync(bin)) return; // skip only if running tests before build

    const proc = spawn(process.execPath, [bin, 'mcp', '--repo', repo], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses: Record<string, unknown>[] = [];
    let buffer = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        // Every single line on stdout MUST parse as valid JSON-RPC
        responses.push(JSON.parse(line) as Record<string, unknown>);
      }
    });

    const send = (msg: object) => {
      proc.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'vitest', version: '1.0.0' },
      },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'create_task',
        arguments: { title: 'Test human lock', owner_type: 'human' },
      },
    });
    send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'update_task_status',
        arguments: { task_id: 'MCP-001', status: 'in_progress' },
      },
    });
    send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'open_dashboard', arguments: { tab: 'board' } },
    });

    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (responses.length >= 5) {
          clearInterval(check);
          resolve();
        }
      }, 50);
      setTimeout(() => {
        clearInterval(check);
        resolve();
      }, 5000);
    });

    proc.kill('SIGTERM');

    const byId = new Map(responses.map((r) => [r.id, r]));
    expect(byId.has(1)).toBe(true);
    expect(byId.has(2)).toBe(true);

    const toolsList = (byId.get(2)?.result as { tools?: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }> })?.tools ?? [];
    const openDash = toolsList.find((t) => t.name === 'open_dashboard');
    expect(openDash?._meta?.ui?.resourceUri).toBe('ui://itiha/dashboard.html');

    // Human-owned task must refuse agent mutation
    const lockRes = byId.get(4)?.result as { isError?: boolean } | undefined;
    expect(lockRes?.isError).toBe(true);

    // open_dashboard returns meaningful markdown fallback + snapshot
    const dashRes = byId.get(5)?.result as { content?: Array<{ text: string }> } | undefined;
    expect(dashRes?.content?.[0]?.text).toContain('McpTest');
  });
});
