import * as z from 'zod';

export const SessionRoleSchema = z.enum([
  'user',
  'assistant',
  'system',
  'tool_call',
  'tool_result',
]);

export const SessionEventSchema = z.object({
  schema_version: z.literal(1).default(1),
  seq: z.number().int().nonnegative(),
  run_id: z.string().min(1),
  ts: z.string(),
  role: SessionRoleSchema,
  content: z.string(),
  truncated: z.boolean().default(false),
  original_bytes: z.number().int().nonnegative().optional(),
  tool_name: z.string().optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

export type SessionRole = z.infer<typeof SessionRoleSchema>;
export type SessionEvent = z.infer<typeof SessionEventSchema>;
