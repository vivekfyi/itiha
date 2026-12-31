import { inspectAgents } from './agents.js';
import { readDashboard } from './dashboard.js';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import {
  DEFAULT_ADAPTERS,
  getItihaPaths,
  openItihaDb,
  runScrubberSelfTest,
} from '@itiha/core';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export function runDoctor(repoRoot = process.cwd()): { ok: boolean; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];
  const paths = getItihaPaths(resolve(repoRoot));

  // 1. Node version
  const [major, minor] = process.versions.node.split('.').map((n) => Number.parseInt(n, 10));
  const nodeOk = (major ?? 0) > 22 || ((major ?? 0) === 22 && (minor ?? 0) >= 5);
  checks.push({
    name: 'Node.js runtime',
    ok: nodeOk,
    detail: `v${process.versions.node} (requires >=22.5.0)`,
  });

  // 2. SQLite + FTS5
  let ftsOk = false;
  let driver = 'unknown';
  try {
    const db = openItihaDb(':memory:');
    driver = db.driver;
    ftsOk = db.hasFts5();
    db.close();
  } catch (err) {
    checks.push({ name: 'SQLite & FTS5', ok: false, detail: (err as Error).message });
  }
  if (driver !== 'unknown') {
    checks.push({
      name: 'SQLite & FTS5',
      ok: ftsOk,
      detail: `${driver} (FTS5 ${ftsOk ? 'enabled' : 'MISSING'})`,
    });
  }

  // 3. Repo ledger initialized
  checks.push({
    name: 'Repository ledger',
    ok: existsSync(paths.ledgerDir),
    detail: existsSync(paths.ledgerDir)
      ? paths.ledgerDir
      : 'Not initialized (run `itiha init`)',
  });

  // 4. Native agent log directories
  const home = homedir();
  for (const adapter of DEFAULT_ADAPTERS) {
    const dirs = adapter.getDefaultDirs(home);
    const found = dirs.filter((d) => existsSync(d));
    checks.push({
      name: `${adapter.label} logs`,
      ok: true, // informative
      detail: found.length ? found.join(', ') : `not detected (${dirs.join(', ')})`,
    });
  }

  // 5. Optional gitleaks binary
  let gitleaksDetail = 'not installed (optional defense-in-depth)';
  try {
    const out = execFileSync('gitleaks', ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    gitleaksDetail = `installed (${out})`;
  } catch {
    // optional
  }
  checks.push({ name: 'gitleaks', ok: true, detail: gitleaksDetail });

  // 6. Mandatory secret scrubber self-test
  const scrub = runScrubberSelfTest();
  checks.push({
    name: 'Secret scrubber self-test',
    ok: scrub.passed,
    detail: scrub.details.join('; '),
  });

  if (existsSync(paths.configFile)) {
    const { missing, errors } = inspectAgents(paths.repoRoot);
    checks.push({ name: 'Agent configuration', ok: errors.length === 0,
      detail: errors.length ? 'Check syntax or symlinks in ' + errors.join(', ') :
        missing.length ? 'Optional: itiha init --agents auto for ' + missing.join(', ') : 'present' });
    try {
      const { data, changed } = readDashboard(repoRoot, 'check');
      checks.push({ name: 'Portable dashboard', ok: !changed.length,
        detail: changed.length ? 'Missing or stale. Run itiha dashboard --sync' : 'current' });
      let recent = false;
      if (!data.counts.total_runs) {
        try {
          recent = !!execFileSync('git', ['log', '-1', '--since=30 days ago', '--format=%H'],
            { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch { /* A new project may have no Git history. */ }
      }
      const missingResults = data.runs.filter(r => r.status !== 'running' && r.verify_exit_code == null);
      checks.push({ name: 'Run coverage', ok: true, detail: recent
        ? 'Warning: recent commits but no recorded runs'
        : missingResults.length ? 'Warning: ' + missingResults.length + ' recent runs lack verification results'
        : data.counts.total_runs + ' recorded runs' });
    } catch (err) {
      checks.push({ name: 'Portable dashboard', ok: false, detail: (err as Error).message });
    }
  }

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}
