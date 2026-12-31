export type TaskStatus = 'pending' | 'in_progress' | 'blocked' | 'done' | 'cancelled';

export interface Owner {
  type: 'human' | 'agent' | 'unassigned';
  id?: string;
}

export interface TaskNote {
  event_id: string;
  ts: string;
  actor: Owner;
  note: string;
  inject_next_attempt: boolean;
}

export interface TaskTelemetry {
  run_count: number;
  total_duration_ms: number;
  total_tokens_in: number;
  total_tokens_out: number;
  total_tokens_cached: number;
  total_cost_usd: number;
  max_attempt: number;
  agents_models: string[];
}

export interface TaskItem {
  task_id: string;
  title: string;
  description: string;
  type: 'task' | 'checkpoint';
  status: TaskStatus;
  milestone: string | null;
  owner: Owner;
  locked_by: string | null;
  branch: string | null;
  depends_on: string[];
  acceptance: { checks: string[]; verify_cmd?: string };
  run_ids: string[];
  adr_ids: string[];
  postmortem_paths: string[];
  notes: TaskNote[];
  updated_at: string;
  is_ready: boolean;
  telemetry: TaskTelemetry;
}

export interface RunItem {
  run_id: string;
  ts_start: string;
  ts_end: string;
  duration_ms: number;
  task_id: string | null;
  agent: string;
  model: string;
  attempt: number;
  error_class: string;
  status: string;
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

export interface DecisionItem {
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

export interface PostmortemItem {
  pm_id: string;
  task_id: string | null;
  run_id: string | null;
  title: string;
  root_cause: string;
  body: string;
  path: string;
  created_at: string;
}

export interface SessionEventItem {
  seq: number;
  run_id: string;
  ts: string;
  role: string;
  tool_name: string | null;
  content: string;
  truncated: boolean;
}

export interface VisionDoc {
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
  state: {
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
    active_tasks: TaskItem[];
    blocked_tasks: TaskItem[];
    last_run: RunItem | null;
  };
  vision: VisionDoc;
  tasks: TaskItem[];
  runs: RunItem[];
  decisions: DecisionItem[];
  postmortems: PostmortemItem[];
  sessions: Record<string, SessionEventItem[]>;
}

export interface SearchHit {
  kind: 'session' | 'decision' | 'postmortem';
  id: string;
  title: string;
  snippet: string;
  meta: Record<string, string | number | null>;
}

export interface GlobalPulseRepo {
  project_key: string;
  name: string;
  path: string;
  ok: boolean;
  error?: string;
  state: DashboardSnapshot['state'] | null;
  recent_postmortems: PostmortemItem[];
}

export interface GlobalPulseData {
  generated_at: string;
  strategy: 'attach' | 'fanout';
  repo_count: number;
  totals: {
    ready: number;
    in_progress: number;
    blocked: number;
    done: number;
    total_tasks: number;
    total_runs: number;
    total_postmortems: number;
    duration_ms: number;
    tokens_in: number;
    tokens_out: number;
    cost_usd: number;
  };
  repos: GlobalPulseRepo[];
}

export interface RunnerControlData {
  global: 'running' | 'paused' | 'cancelled';
  tasks: Record<string, 'running' | 'paused' | 'cancelled'>;
  updated_at: string;
}

export interface DataClient {
  mode: 'live-http' | 'mcp-app' | 'snapshot';
  canMutate: boolean;
  getSnapshot(): Promise<DashboardSnapshot>;
  getSession(runId: string): Promise<{ events: SessionEventItem[]; total: number }>;
  search(query: string): Promise<SearchHit[]>;
  updateTaskStatus(taskId: string, status: TaskStatus, reason?: string): Promise<void>;
  addNote(taskId: string, note: string): Promise<void>;
  getPulse(): Promise<GlobalPulseData | null>;
  getRunnerControl(): Promise<RunnerControlData | null>;
  controlRunner(action: 'pause' | 'resume' | 'cancel', taskId?: string): Promise<RunnerControlData | null>;
  subscribe(onUpdate: () => void): () => void;
}
