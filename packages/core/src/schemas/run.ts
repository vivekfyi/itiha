import * as z from 'zod';

export const TokenUsageSchema = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cached: z.number().int().nonnegative().default(0),
});

export const AgentKindSchema = z.enum(['claude-code', 'codex', 'cursor', 'custom']);
export const ErrorClassSchema = z.enum([
  'none',
  'code_logic',
  'infra_transient',
  'scope_violation',
  'budget_exceeded',
]);
export const RunStatusSchema = z.enum(['passed', 'failed', 'halted', 'running']);

export const ScrubStatsSchema = z.object({
  redactions: z.number().int().nonnegative(),
  rules_hit: z.array(z.string()),
});

export const TaskIdSchema = z.string().regex(/^[A-Z0-9]+-\d{3,}$/, 'Expected <KEY>-<NNN> format');

export const RunEntrySchema = z.object({
  schema_version: z.literal(1).default(1),
  run_id: z.string().min(1),
  ts_start: z.string(),
  ts_end: z.string(),
  duration_ms: z.number().int().nonnegative(),
  task_id: TaskIdSchema.optional(),
  agent: AgentKindSchema,
  model: z.string().default('unknown'),
  attempt: z.number().int().min(1).max(3).default(1),
  error_class: ErrorClassSchema.default('none'),
  status: RunStatusSchema,
  verify_cmd: z.string().optional(),
  verify_exit_code: z.number().int().nullable().optional(),
  summary: z.string().max(2000),
  files_changed: z.array(z.string()).default([]),
  commit_sha: z.string().optional(),
  branch: z.string().optional(),
  worktree_path: z.string().optional(),
  session_path: z.string().optional(),
  adr_ids: z.array(z.string()).default([]),
  postmortem_path: z.string().optional(),
  tokens: TokenUsageSchema.optional(),
  estimated_cost_usd: z.number().nonnegative().optional(),
  scrub_stats: ScrubStatsSchema.optional(),
  raw_meta: z.record(z.string(), z.unknown()).optional(),
});

export type TokenUsage = z.infer<typeof TokenUsageSchema>;
export type AgentKind = z.infer<typeof AgentKindSchema>;
export type ErrorClass = z.infer<typeof ErrorClassSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type ScrubStats = z.infer<typeof ScrubStatsSchema>;
export type RunEntry = z.infer<typeof RunEntrySchema>;
