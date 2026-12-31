import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import {
  buildDashboardSnapshot, dashboardMarkdown, dashboardSections, escapeHtml, getItihaPaths,
  loadConfig, openItihaDb, portableSnapshot, refreshPortableFiles, syncLedgerFromDisk,
  withWriteLock, type PortableSnapshot,
} from '@itiha/core';
import { runUiExport } from './ui.js';

export function readDashboard(repo: string, mode: 'read' | 'check' | 'sync' = 'read') {
  const paths = getItihaPaths(repo);
  if (!existsSync(paths.configFile)) throw new Error('Run itiha init first.');
  return withWriteLock(paths.lockFile, () => {
    // Never repair files or trust an old SQLite cache while checking CI.
    const db = openItihaDb(':memory:');
    try {
      const report = syncLedgerFromDisk(paths, db, false);
      if (report.errors.length) throw new Error(`Invalid ledger (${report.errors.length} errors)`);
      const snapshot = buildDashboardSnapshot(paths, db, { includeSessions: 'none' });
      const data = portableSnapshot(snapshot, loadConfig(paths.configFile));
      const changed = mode === 'read' ? [] : refreshPortableFiles(paths, data, mode === 'check');
      return { data, changed };
    } finally {
      db.close();
    }
  });
}

async function renderPng(data: PortableSnapshot) {
  const { Resvg } = await import('@resvg/resvg-js');
  const require = createRequire(import.meta.url);
  const fontFiles = ['DejaVuSans', 'DejaVuSans-Bold'].map(name =>
    require.resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`));
  let y = 48;
  const labels: string[] = [];
  function line(value: string, size: number, color: string, bold = false) {
    const clean = value.replace(/[\u0000-\u001f]/g, ' ');
    const chars = Array.from(clean);
    const text = chars.length > 44 ? chars.slice(0, 43).join('') + '…' : clean;
    labels.push(`<text x="30" y="${y}" fill="${color}" font-size="${size}" font-weight="${bold ? 700 : 400}">${escapeHtml(text)}</text>`);
    y += size + 14;
  }
  line('itiha / ' + data.project_name, 26, '#f7b955', true);
  for (const section of dashboardSections(data)) {
    y += 16;
    line(section.heading, 22, '#a6b9d6', true);
    for (const row of section.rows.slice(0, 6)) {
      const parts = row.match(/.{1,43}(?:\s|$)|.{1,43}/gu) ?? [];
      for (const [index, part] of parts.slice(0, 3).entries()) {
        line(index === 2 && parts.length > 3 ? part + '…' : part, 19, '#eff3fa');
      }
      y += 6;
    }
    if (!section.rows.length) line('None recorded.', 18, '#93a3bb');
    if (section.rows.length > 6) line(`+ ${section.rows.length - 6} more`, 18, '#93a3bb');
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${y + 12}" font-family="DejaVu Sans"><rect width="100%" height="100%" fill="#0b101b"/>${labels.join('')}</svg>`;
  return new Resvg(svg, { font: { fontFiles, loadSystemFonts: false }, fitTo: { mode: 'zoom', value: 2 } }).render().asPng();
}

export async function dashboard(opts: {
  repo: string; format: string; output?: string; check?: boolean; sync?: boolean; commit?: boolean;
}) {
  const { data, changed } = readDashboard(opts.repo, opts.check ? 'check' : opts.sync || opts.commit ? 'sync' : 'read');
  if (opts.check) {
    if (changed.length) throw new Error('Portable dashboard missing or stale. Run itiha dashboard --sync.');
    return;
  }
  if (opts.commit) {
    const cwd = getItihaPaths(opts.repo).ledgerDir;
    const files = ['dashboard.md', 'snapshot.json'];
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git('add', '--', ...files);
    if (git('diff', '--cached', '--name-only', '--', ...files).trim()) {
      git('commit', '--only', '-m', 'Refresh itiha dashboard summaries', '--', ...files);
    }
  }
  const ext = opts.output?.split('.').pop()?.toLowerCase();
  const format = opts.format !== 'auto' ? opts.format :
    ext && ['json', 'html', 'png'].includes(ext) ? ext : 'markdown';
  const path = opts.output ? resolve(opts.output) :
    join(getItihaPaths(opts.repo).exportsDir, 'dashboard.' + format);
  if (format === 'html') {
    runUiExport({ repoRoot: opts.repo, outPath: path, includeSessions: 'none' });
  } else {
    const content = format === 'png' ? await renderPng(data) :
      format === 'json' ? JSON.stringify(data, null, 2) + '\n' : dashboardMarkdown(data);
    if (!opts.output && format !== 'png') {
      process.stdout.write(content);
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  console.log(path);
}
