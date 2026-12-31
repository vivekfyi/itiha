import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DashboardSnapshot, ItihaConfig } from '../schemas/index.js';
import { assertNoSecrets, scrubValue } from '../scrubber/index.js';
import { withWriteLock } from '../storage/lock.js';
import type { ItihaPaths } from '../ledger/paths.js';

export function scrubOptions(config: ItihaConfig) {
  return {
    extraPatterns: config.scrubber.extra_patterns,
    base64Threshold: config.scrubber.entropy_base64_threshold,
    hexThreshold: config.scrubber.entropy_hex_threshold,
  };
}

// A positive field list keeps transcripts, notes, commands, absolute paths and
// raw payloads out of Git. Omit wall-clock generation times for stable diffs.
export function portableSnapshot(s: DashboardSnapshot, config: ItihaConfig) {
  const data = {
    schema_version: 1,
    project_key: s.state.project_key,
    project_name: s.state.project_name,
    counts: s.state.counts,
    totals: s.state.totals,
    goals: s.vision.goals,
    tasks: s.tasks.map(({ task_id, title, status, owner, depends_on, is_ready }) =>
      ({ task_id, title, status, owner: owner.type, depends_on, is_ready })),
    runs: s.runs.slice(0, 25).map(({ run_id, task_id, agent, status, summary, ts_end, commit_sha, verify_exit_code }) =>
      ({ run_id, task_id, agent, status, summary, ts_end, commit_sha, verify_exit_code })),
    decisions: s.decisions.map(({ adr_id, title, status }) => ({ adr_id, title, status })),
    postmortems: s.postmortems.map(({ pm_id, title, task_id }) => ({ pm_id, title, task_id }))
      .sort((a, b) => a.pm_id < b.pm_id ? -1 : a.pm_id > b.pm_id ? 1 : 0),
  };
  const options = scrubOptions(config);
  const { value } = scrubValue(data, options);
  assertNoSecrets(JSON.stringify(value), options);
  return value;
}

export type PortableSnapshot = ReturnType<typeof portableSnapshot>;

function count(n: number, word: string) {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

export function dashboardSections(s: PortableSnapshot) {
  const c = s.counts;
  return [
    { heading: 'Overview', rows: [
      `${count(c.total_tasks, 'task')} · ${c.pending} pending · ${c.in_progress} in progress · ${c.blocked} blocked · ${c.done} done`,
      `${count(c.total_runs, 'run')} · ${count(c.total_decisions, 'decision')} · ${count(c.total_postmortems, 'post-mortem')}`,
    ] },
    { heading: 'Board', rows: s.tasks.map(t =>
      `${t.task_id} · ${t.status.replaceAll('_', ' ')} · ${t.owner} — ${t.title}`) },
    { heading: 'Recent runs', rows: s.runs.map(r =>
      `${r.task_id ?? r.run_id} · ${r.agent} · ${r.status} · ${r.commit_sha?.slice(0, 8) ?? 'no commit'} — ${r.summary}`) },
    { heading: 'Decisions', rows: s.decisions.map(d => `ADR-${d.adr_id} · ${d.status} — ${d.title}`) },
    { heading: 'Post-mortems', rows: s.postmortems.map(p => `${p.task_id ?? p.pm_id} — ${p.title}`) },
    { heading: 'Goals', rows: s.goals },
  ];
}

function markdownText(value: string) {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()<>#!|~]/g, '\\$&');
}

export function dashboardMarkdown(s: PortableSnapshot) {
  const lines = [`# itiha · ${markdownText(s.project_name)} (${markdownText(s.project_key)})`];
  for (const { heading, rows } of dashboardSections(s)) {
    lines.push('', `## ${heading}`, '', ...rows.map(row => `- ${markdownText(row)}`));
    if (!rows.length) lines.push('None recorded.');
  }
  return lines.join('\n') + '\n';
}

export function portableFiles(paths: ItihaPaths, data: PortableSnapshot): [string, string][] {
  return [
    [join(paths.ledgerDir, 'dashboard.md'), dashboardMarkdown(data)],
    [join(paths.ledgerDir, 'snapshot.json'), JSON.stringify(data, null, 2) + '\n'],
  ];
}

export function refreshPortableFiles(paths: ItihaPaths, data: PortableSnapshot, check = false) {
  return withWriteLock(paths.lockFile, () => {
    const changed: string[] = [];
    for (const [path, content] of portableFiles(paths, data)) {
      if (existsSync(path) && readFileSync(path, 'utf8') === content) continue;
      changed.push(path);
      if (check) continue;
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, content, { flag: 'wx' });
      renameSync(tmp, path);
    }
    return changed;
  });
}

export function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function staticDashboard(s: PortableSnapshot) {
  const sections = dashboardSections(s).map(({ heading, rows }) =>
    `<section><h2>${heading}</h2>${rows.length
      ? rows.map(row => `<p>${escapeHtml(row)}</p>`).join('')
      : '<p>None recorded.</p>'}</section>`).join('');
  return `<main id="itiha-static" style="max-width:54rem;margin:auto;padding:1.2rem;font:16px/1.55 system-ui;overflow-wrap:anywhere;color:#e6eaf2;background:#0b0d12">
<style>#itiha-static h1{font-size:1.7rem;font-weight:700}#itiha-static h2{margin:1.4rem 0 .4rem;color:#f6bb58;font-weight:600}
#itiha-static p{padding:.75rem;background:#151b26;margin:.35rem 0;border-radius:.6rem}</style>
itiha / Read-only snapshot<h1>${escapeHtml(s.project_name)}</h1>${sections}</main>`;
}
