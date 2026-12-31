import { inspectAgents } from './agents.js';
import { readDashboard } from './dashboard.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getItihaPaths, openItihaDb, syncLedgerFromDisk } from '@itiha/core';

const GITIGNORE_ENTRIES = [
  '.itiha/ledger.db*',
  '.itiha/board/state.json',
  '.itiha/exports/',
  '.itiha/logs/',
  '.itiha/.write.lock',
];

function getTemplatesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../templates'),
    resolve(here, '../templates'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]!;
}

function renderTemplate(name: string, vars: Record<string, string>): string {
  const full = join(getTemplatesDir(), name);
  let text = readFileSync(full, 'utf8');
  for (const [k, v] of Object.entries(vars)) {
    text = text.replaceAll(`{{${k}}}`, v);
  }
  return text;
}

function detectVerifyCmd(repoRoot: string): string {
  const pkgPath = join(repoRoot, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      if (pkg.scripts?.verify) return 'npm run verify';
      if (pkg.scripts?.test) return 'npm test';
    } catch {
      // ignore
    }
  }
  if (existsSync(join(repoRoot, 'pyproject.toml'))) return 'pytest';
  if (existsSync(join(repoRoot, 'go.mod'))) return 'go test ./...';
  if (existsSync(join(repoRoot, 'Cargo.toml'))) return 'cargo test';
  return 'npm run verify';
}

function deriveProjectKey(repoRoot: string): string {
  const clean = basename(resolve(repoRoot)).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length >= 3) return clean.slice(0, 3);
  return (clean + 'APP').slice(0, 3);
}

export interface InitOptions {
  repo?: string;
  key?: string;
  name?: string;
  verifyCmd?: string;
  force?: boolean;
  agents?: 'auto';
}

export function runInit(opts: InitOptions = {}): { ledgerDir: string; created: string[] } {
  const repoRoot = resolve(opts.repo ?? process.cwd());
  const paths = getItihaPaths(repoRoot, true);
  const projectKey = (opts.key ?? deriveProjectKey(repoRoot)).toUpperCase();
  const projectName = opts.name ?? basename(repoRoot);
  const verifyCmd = opts.verifyCmd ?? detectVerifyCmd(repoRoot);
  const created: string[] = [];
  if (opts.agents && opts.force) throw new Error('Use --agents auto without --force to preserve existing files.');

  for (const dir of [
    paths.ledgerDir,
    paths.sessionsDir,
    paths.decisionsDir,
    paths.postmortemsDir,
    paths.boardDir,
    paths.archiveDir,
    paths.exportsDir,
    paths.logsDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  const writeIfMissing = (filePath: string, content: string, label: string) => {
    if (!existsSync(filePath) || opts.force) {
      writeFileSync(filePath, content, 'utf8');
      created.push(label);
    }
  };

  writeIfMissing(
    paths.configFile,
    JSON.stringify(
      {
        schema_version: 1,
        project_key: projectKey,
        project_name: projectName,
        verify_cmd: verifyCmd,
        max_attempts: 3,
        max_payload_bytes: 16384,
        budgets: {},
        scrubber: {
          entropy_base64_threshold: 4.5,
          entropy_hex_threshold: 3.3,
          extra_patterns: [],
        },
      },
      null,
      2,
    ) + '\n',
    '.itiha/config.json',
  );

  writeIfMissing(paths.indexFile, '', '.itiha/index.jsonl');
  writeIfMissing(paths.eventsFile, '', '.itiha/board/tasks.events.jsonl');

  const vars = {
    PROJECT_KEY: projectKey,
    PROJECT_NAME: projectName,
    VERIFY_CMD: verifyCmd,
  };
  writeIfMissing(paths.visionFile, renderTemplate('vision.md', vars), '.itiha/board/vision.md');
  writeIfMissing(paths.agentsFile, renderTemplate('AGENTS.md', vars), 'AGENTS.md');
  writeIfMissing(paths.gitleaksFile, renderTemplate('gitleaks.toml', vars), '.gitleaks.toml');

  // Ensure .gitignore excludes local materialized artifacts
  const gitignorePath = join(repoRoot, '.gitignore');
  const existingGi = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
  const missingEntries = GITIGNORE_ENTRIES.filter((entry) => !existingGi.includes(entry));
  if (missingEntries.length > 0) {
    const block = `${existingGi && !existingGi.endsWith('\n') ? '\n' : ''}\n# itiha local artifacts\n${missingEntries.join('\n')}\n`;
    appendFileSync(gitignorePath, block, 'utf8');
    created.push('.gitignore (updated)');
  }

  // Initialize SQLite index + state.json snapshot
  const db = openItihaDb(paths.dbFile);
  try {
    syncLedgerFromDisk(paths, db);
  } finally {
    db.close();
  }

  if (opts.agents === 'auto') created.push(...inspectAgents(repoRoot, true).missing);
  created.push(...readDashboard(repoRoot, 'sync').changed);

  return { ledgerDir: paths.ledgerDir, created: [...new Set(created)] };
}
