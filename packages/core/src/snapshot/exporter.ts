import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { portableSnapshot, staticDashboard } from './portable.js';
import { ItihaConfigSchema, type DashboardSnapshot } from '../schemas/index.js';
import { assertNoSecrets } from '../scrubber/index.js';

/**
 * Safely embed a JSON snapshot into a standalone HTML document and run
 * the mandatory egress secret assertion before returning/writing bytes.
 */
export function renderSnapshotHtml(
  htmlTemplate: string,
  snapshot: DashboardSnapshot,
  config = ItihaConfigSchema.parse({}),
): string {
  const json = JSON.stringify(snapshot).replace(/</g, '\\u003c');
  assertNoSecrets(json);

  // React replaces these children when it mounts. File viewers that do not
  // execute scripts still display a complete, escaped ledger overview.
  const fallback = staticDashboard(portableSnapshot(snapshot, config));
  const root = '<div id="root"></div>';
  htmlTemplate = htmlTemplate.includes(root)
    ? htmlTemplate.replace(root, () => '<div id="root">' + fallback + '</div>')
    : htmlTemplate + fallback;

  const injection = `<script>window.__ITIHA_SNAPSHOT__=${json};</script>`;
  if (htmlTemplate.includes('<!--ITIHA_SNAPSHOT-->')) {
    return htmlTemplate.replace('<!--ITIHA_SNAPSHOT-->', () => injection);
  }
  if (htmlTemplate.includes('</head>')) {
    return htmlTemplate.replace('</head>', () => `${injection}\n</head>`);
  }
  return `${injection}\n${htmlTemplate}`;
}

export function exportSnapshotHtml(
  outputPath: string,
  htmlTemplate: string,
  snapshot: DashboardSnapshot,
  config = ItihaConfigSchema.parse({}),
): { path: string; bytes: number } {
  const html = renderSnapshotHtml(htmlTemplate, snapshot, config);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, html, 'utf8');
  return { path: outputPath, bytes: Buffer.byteLength(html, 'utf8') };
}
