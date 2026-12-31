import * as z from 'zod';

export const AdrStatusSchema = z.enum(['accepted', 'superseded', 'draft', 'proposed', 'deprecated']);

export const AdrFrontmatterSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  status: AdrStatusSchema.default('accepted'),
  domain: z.string().optional(),
  date: z.string().optional(),
  supersedes: z.array(z.string()).default([]),
  superseded_by: z.array(z.string()).default([]),
});

export const ItihaConfigSchema = z.object({
  schema_version: z.literal(1).default(1),
  project_key: z.string().regex(/^[A-Z0-9]{2,10}$/).default('APP'),
  project_name: z.string().default('Project'),
  verify_cmd: z.string().optional(),
  max_attempts: z.number().int().min(1).max(3).default(3),
  max_payload_bytes: z.number().int().min(1024).default(16 * 1024),
  budgets: z
    .object({
      max_cost_per_task_usd: z.number().nonnegative().optional(),
      max_cost_per_project_usd: z.number().nonnegative().optional(),
      max_duration_per_task_ms: z.number().int().nonnegative().optional(),
    })
    .default({}),
  allowed_paths: z.array(z.string()).optional(),
  branch_prefix: z.string().default('itiha'),
  alerts: z
    .object({
      webhook_url: z.string().url().optional(),
      desktop_notify: z.boolean().default(false),
    })
    .default({ desktop_notify: false }),
  scrubber: z
    .object({
      entropy_base64_threshold: z.number().default(4.5),
      entropy_hex_threshold: z.number().default(3.3),
      extra_patterns: z.array(z.string()).default([]),
    })
    .default({
      entropy_base64_threshold: 4.5,
      entropy_hex_threshold: 3.3,
      extra_patterns: [],
    }),
});

export const WorkspaceEntrySchema = z.object({
  project_key: z.string().regex(/^[A-Z0-9]{2,10}$/),
  name: z.string().optional(),
  path: z.string().min(1),
  added_at: z.string(),
});

export const WorkspaceRegistrySchema = z.object({
  schema_version: z.literal(1).default(1),
  repos: z.array(WorkspaceEntrySchema).default([]),
});

export type AdrStatus = z.infer<typeof AdrStatusSchema>;
export type AdrFrontmatter = z.infer<typeof AdrFrontmatterSchema>;
export type ItihaConfig = z.infer<typeof ItihaConfigSchema>;
export type WorkspaceEntry = z.infer<typeof WorkspaceEntrySchema>;
export type WorkspaceRegistry = z.infer<typeof WorkspaceRegistrySchema>;
