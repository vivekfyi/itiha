import * as z from 'zod';
import { TaskIdSchema } from './run.js';

export const OwnerSchema = z.object({
  type: z.enum(['human', 'agent', 'unassigned']),
  id: z.string().optional(),
});

export const AcceptanceSchema = z.object({
  checks: z.array(z.string()).default([]),
  verify_cmd: z.string().optional(),
});

export const TaskStatusSchema = z.enum([
  'pending',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
]);

export const TaskTypeSchema = z.enum(['task', 'checkpoint']);

const BaseEventSchema = z.object({
  event_id: z.string().min(1),
  ts: z.string(),
  task_id: TaskIdSchema,
  actor: OwnerSchema,
});

export const BoardEventSchema = z.discriminatedUnion('op', [
  BaseEventSchema.extend({
    op: z.literal('create_task'),
    title: z.string().min(1),
    description: z.string().default(''),
    type: TaskTypeSchema.default('task'),
    milestone: z.string().optional(),
    owner: OwnerSchema.default({ type: 'unassigned' }),
    depends_on: z.array(z.string()).default([]),
    allowed_paths: z.array(z.string()).optional(),
    acceptance: AcceptanceSchema.default({ checks: [] }),
    parked_from_run_id: z.string().optional(),
  }),
  BaseEventSchema.extend({
    op: z.literal('set_status'),
    status: TaskStatusSchema,
    reason: z.string().optional(),
    locked_by: z.string().nullable().optional(),
    branch: z.string().nullable().optional(),
    override_human_owner: z.boolean().default(false),
  }),
  BaseEventSchema.extend({
    op: z.literal('set_owner'),
    owner: OwnerSchema,
  }),
  BaseEventSchema.extend({
    op: z.literal('link_run'),
    run_id: z.string().min(1),
  }),
  BaseEventSchema.extend({
    op: z.literal('link_adr'),
    adr_id: z.string().min(1),
  }),
  BaseEventSchema.extend({
    op: z.literal('link_postmortem'),
    postmortem_path: z.string().min(1),
  }),
  BaseEventSchema.extend({
    op: z.literal('add_note'),
    note: z.string().min(1),
    inject_next_attempt: z.boolean().default(true),
  }),
]);

export const VisionFrontmatterSchema = z.object({
  project_key: z.string().regex(/^[A-Z0-9]{2,10}$/, 'Expected 2-10 uppercase chars'),
  name: z.string().min(1),
  owner: OwnerSchema.optional(),
  goals: z.array(z.string()).default([]),
  non_goals: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
});

export type Owner = z.infer<typeof OwnerSchema>;
export type Acceptance = z.infer<typeof AcceptanceSchema>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskType = z.infer<typeof TaskTypeSchema>;
export type BoardEvent = z.infer<typeof BoardEventSchema>;
export type VisionFrontmatter = z.infer<typeof VisionFrontmatterSchema>;
