import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import matter from 'gray-matter';
import {
  AdrFrontmatterSchema,
  VisionFrontmatterSchema,
  ItihaConfigSchema,
  type DecisionRecord,
  type PostmortemRecord,
  type VisionDocument,
  type ItihaConfig,
} from '../schemas/index.js';
import { scrubText } from '../scrubber/index.js';

function normalizeStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v));
  if (typeof val === 'string' && val.trim().length > 0) return [val.trim()];
  return [];
}

function extractHeading(body: string, fallback: string): string {
  const m = body.match(/^#\s+(.+)$/m);
  return m?.[1]?.trim() || fallback;
}

export function loadConfig(configPath: string): ItihaConfig {
  if (!existsSync(configPath)) {
    return ItihaConfigSchema.parse({});
  }
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  return ItihaConfigSchema.parse(raw);
}

export function parseVisionFile(visionPath: string, fallbackKey = 'APP', fallbackName = 'Project'): VisionDocument {
  if (!existsSync(visionPath)) {
    return {
      project_key: fallbackKey,
      name: fallbackName,
      owner: null,
      goals: [],
      non_goals: [],
      constraints: [],
      body: '',
    };
  }
  const raw = readFileSync(visionPath, 'utf8');
  const parsed = matter(raw);
  const fm = VisionFrontmatterSchema.safeParse(parsed.data);
  if (fm.success) {
    return {
      project_key: fm.data.project_key,
      name: fm.data.name,
      owner: fm.data.owner ?? null,
      goals: fm.data.goals,
      non_goals: fm.data.non_goals,
      constraints: fm.data.constraints,
      body: parsed.content.trim(),
    };
  }
  return {
    project_key: typeof parsed.data.project_key === 'string' ? parsed.data.project_key : fallbackKey,
    name: typeof parsed.data.name === 'string' ? parsed.data.name : fallbackName,
    owner: null,
    goals: normalizeStringArray(parsed.data.goals),
    non_goals: normalizeStringArray(parsed.data.non_goals),
    constraints: normalizeStringArray(parsed.data.constraints),
    body: parsed.content.trim(),
  };
}

export function parseDecisionsDir(decisionsDir: string): DecisionRecord[] {
  if (!existsSync(decisionsDir)) return [];
  const files = readdirSync(decisionsDir)
    .filter((f) => f.endsWith('.md'))
    .sort();

  const records: DecisionRecord[] = [];
  for (const file of files) {
    const full = join(decisionsDir, file);
    const stat = statSync(full);
    const raw = readFileSync(full, 'utf8');
    const parsed = matter(raw);
    const stem = basename(file, '.md');
    const match = stem.match(/^(\d{3,4})-(.+)$/);
    const adrId = typeof parsed.data.id === 'string' ? parsed.data.id : (match?.[1] ?? stem);
    const slug = match?.[2] ?? stem;

    const fm = AdrFrontmatterSchema.safeParse({
      ...parsed.data,
      supersedes: normalizeStringArray(parsed.data.supersedes),
      superseded_by: normalizeStringArray(parsed.data.superseded_by),
    });

    const data = fm.success ? fm.data : AdrFrontmatterSchema.parse({});
    const body = parsed.content.trim();
    const title = data.title ?? extractHeading(body, slug.replace(/-/g, ' '));

    records.push({
      adr_id: adrId,
      slug,
      title,
      status: data.status,
      domain: data.domain ?? null,
      supersedes: data.supersedes,
      superseded_by: data.superseded_by,
      body,
      path: `decisions/${file}`,
      updated_at: data.date ?? stat.mtime.toISOString(),
    });
  }

  return records;
}

export function parsePostmortemsDir(postmortemsDir: string): PostmortemRecord[] {
  if (!existsSync(postmortemsDir)) return [];
  const files = readdirSync(postmortemsDir)
    .filter((f) => f.endsWith('.md'))
    .sort();

  const records: PostmortemRecord[] = [];
  for (const file of files) {
    const full = join(postmortemsDir, file);
    const stat = statSync(full);
    const raw = readFileSync(full, 'utf8');
    const parsed = matter(raw);
    const pmId = basename(file, '.md');
    const body = parsed.content.trim();
    const title =
      typeof parsed.data.title === 'string'
        ? parsed.data.title
        : extractHeading(body, pmId);
    const rootCauseMatch = body.match(/##\s*Root Cause\s*\n+([^\n#]+)/i);
    const rootCause =
      typeof parsed.data.root_cause === 'string'
        ? parsed.data.root_cause
        : (rootCauseMatch?.[1]?.trim() ?? 'See post-mortem report.');

    records.push({
      pm_id: pmId,
      task_id: typeof parsed.data.task_id === 'string' ? parsed.data.task_id : null,
      run_id: typeof parsed.data.run_id === 'string' ? parsed.data.run_id : null,
      title,
      root_cause: rootCause,
      body,
      path: `postmortems/${file}`,
      created_at:
        typeof parsed.data.created_at === 'string'
          ? parsed.data.created_at
          : stat.mtime.toISOString(),
    });
  }

  return records;
}

export function writePostmortemFile(
  postmortemsDir: string,
  opts: {
    taskId?: string;
    runId: string;
    title: string;
    rootCause: string;
    attemptsSummary?: string[];
    verifyOutput?: string;
  },
): string {
  mkdirSync(postmortemsDir, { recursive: true });
  const datePart = new Date().toISOString().slice(0, 10);
  const keyPart = opts.taskId ? `${opts.taskId}_` : '';
  const fileName = `${datePart}_${keyPart}${opts.runId}.md`;
  const fullPath = join(postmortemsDir, fileName);

  const scrubbedTitle = scrubText(opts.title).text;
  const scrubbedRoot = scrubText(opts.rootCause).text;
  const scrubbedVerify = opts.verifyOutput ? scrubText(opts.verifyOutput).text : '';

  const lines = [
    '---',
    `task_id: ${opts.taskId ? JSON.stringify(opts.taskId) : 'null'}`,
    `run_id: ${JSON.stringify(opts.runId)}`,
    `title: ${JSON.stringify(scrubbedTitle)}`,
    `root_cause: ${JSON.stringify(scrubbedRoot)}`,
    `created_at: ${JSON.stringify(new Date().toISOString())}`,
    '---',
    '',
    `# Post-Mortem: ${scrubbedTitle}`,
    '',
    '## Root Cause',
    scrubbedRoot,
    '',
    '## Attempts',
    ...(opts.attemptsSummary?.length
      ? opts.attemptsSummary.map((a, i) => `${i + 1}. ${scrubText(a).text}`)
      : ['1. Hit 3-attempt verification cap; halted for human review.']),
    ...(scrubbedVerify ? ['', '## Last Verification Output', '```text', scrubbedVerify, '```'] : []),
    '',
  ];

  writeFileSync(fullPath, lines.join('\n'), 'utf8');
  return `postmortems/${fileName}`;
}
