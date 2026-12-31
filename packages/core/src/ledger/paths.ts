import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

export interface ItihaPaths {
  repoRoot: string;
  ledgerDir: string;
  configFile: string;
  indexFile: string;
  sessionsDir: string;
  decisionsDir: string;
  postmortemsDir: string;
  boardDir: string;
  visionFile: string;
  eventsFile: string;
  archiveDir: string;
  stateFile: string;
  exportsDir: string;
  logsDir: string;
  dbFile: string;
  lockFile: string;
  agentsFile: string;
  gitleaksFile: string;
}

export function resolveLedgerDir(repoRoot: string): string {
  const root = resolve(repoRoot);
  const primary = join(root, '.itiha');
  const legacy = join(root, '.agent-ledger');
  if (!existsSync(primary) && existsSync(legacy)) {
    return legacy;
  }
  return primary;
}

export function getItihaPaths(repoRoot: string, forcePrimary = false): ItihaPaths {
  const root = resolve(repoRoot);
  const ledgerDir = forcePrimary ? join(root, '.itiha') : resolveLedgerDir(root);
  const boardDir = join(ledgerDir, 'board');
  return {
    repoRoot: root,
    ledgerDir,
    configFile: join(ledgerDir, 'config.json'),
    indexFile: join(ledgerDir, 'index.jsonl'),
    sessionsDir: join(ledgerDir, 'sessions'),
    decisionsDir: join(ledgerDir, 'decisions'),
    postmortemsDir: join(ledgerDir, 'postmortems'),
    boardDir,
    visionFile: join(boardDir, 'vision.md'),
    eventsFile: join(boardDir, 'tasks.events.jsonl'),
    archiveDir: join(boardDir, 'archive'),
    stateFile: join(boardDir, 'state.json'),
    exportsDir: join(ledgerDir, 'exports'),
    logsDir: join(ledgerDir, 'logs'),
    dbFile: join(ledgerDir, 'ledger.db'),
    lockFile: join(ledgerDir, '.write.lock'),
    agentsFile: join(root, 'AGENTS.md'),
    gitleaksFile: join(root, '.gitleaks.toml'),
  };
}

export function getGlobalItihaDir(): string {
  return join(homedir(), '.itiha');
}

export function getGlobalWorkspaceFile(): string {
  return join(getGlobalItihaDir(), 'workspace.json');
}
