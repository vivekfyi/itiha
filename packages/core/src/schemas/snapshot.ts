import type { ErrorClass, RunStatus } from './run.js';
import type { TaskStatus, TaskType, Owner, Acceptance } from './board.js';

export interface TaskNote {
  event_id: string;
  ts: string;
  actor: Owner;
  note: string;
  inject_next_attempt: boolean;
}

export interface TaskTelemetryRollup {
  run_count: number;
  total_duration_ms: number;
  total_tokens_in: number;
  total_tokens_out: number;
  total_tokens_cached: number;
  total_cost_usd: number;
  max_attempt: number;
  agents_models: string[];
}

export interface MaterializedTask {
  task_id: string;
  title: string;
  description: string;
  type: TaskType;
  status: TaskStatus;
  milestone: string | null;
  owner: Owner;
  locked_by: string | null;
  branch: string | null;
  depends_on: string[];
  allowed_paths: string[] | null;
  acceptance: Acceptance;
  run_ids: string[];
  adr_ids: string[];
  postmortem_paths: string[];
  notes: TaskNote[];
  updated_at: string;
  is_ready: boolean;
  telemetry: TaskTelemetryRollup;
}

export interface DecisionRecord {
  adr_id: string;
  slug: string;
  title: string;
  status: string;
  domain: string | null;
  supersedes: string[];
  superseded_by: string[];
  body: string;
  path: string;
  updated_at: string;
}

export interface PostmortemRecord {
  pm_id: string;
  task_id: string | null;
  run_id: string | null;
  title: string;
  root_cause: string;
  body: string;
  path: string;
  created_at: string;
}

export interface RunSummaryRecord {
  run_id: string;
  ts_start: string;
  ts_end: string;
  duration_ms: number;
  task_id: string | null;
  agent: string;
  model: string;
  attempt: number;
  error_class: ErrorClass;
  status: RunStatus;
  verify_cmd: string | null;
  verify_exit_code: number | null;
  summary: string;
  files_changed: string[];
  commit_sha: string | null;
  branch: string | null;
  session_path: string | null;
  postmortem_path: string | null;
  tokens_in: number;
  tokens_out: number;
  tokens_cached: number;
  estimated_cost_usd: number;
}

export interface SessionEventRecord {
  seq: number;
  run_id: string;
  ts: string;
  role: string;
  tool_name: string | null;
  content: string;
  truncated: boolean;
}

export interface ProjectStateSnapshot {
  project_key: string;
  project_name: string;
  generated_at: string;
  counts: {
    pending: number;
    in_progress: number;
    blocked: number;
    done: number;
    cancelled: number;
    ready: number;
    total_tasks: number;
    total_runs: number;
    total_decisions: number;
    total_postmortems: number;
  };
  totals: {
    duration_ms: number;
    tokens_in: number;
    tokens_out: number;
    tokens_cached: number;
    cost_usd: number;
  };
  active_tasks: MaterializedTask[];
  blocked_tasks: MaterializedTask[];
  last_run: RunSummaryRecord | null;
}

export interface VisionDocument {
  project_key: string;
  name: string;
  owner: Owner | null;
  goals: string[];
  non_goals: string[];
  constraints: string[];
  body: string;
}

export interface DashboardSnapshot {
  schema_version: 1;
  generated_at: string;
  repo_name: string;
  state: ProjectStateSnapshot;
  vision: VisionDocument;
  tasks: MaterializedTask[];
  runs: RunSummaryRecord[];
  decisions: DecisionRecord[];
  postmortems: PostmortemRecord[];
  sessions: Record<string, SessionEventRecord[]>;
}

export interface SearchResultItem {
  kind: 'session' | 'decision' | 'postmortem';
  id: string;
  title: string;
  snippet: string;
  meta: Record<string, string | number | null>;
}
