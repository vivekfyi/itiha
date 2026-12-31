import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Coins,
  FileCode2,
  GitBranch,
  Globe,
  LayoutGrid,
  List,
  Lock,
  MessageSquare,
  Network,
  Pause,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  User,
  X,
} from 'lucide-react';
import { detectDataClient } from './data/clients';
import { DagView } from './components/DagView';
import { PulseView } from './components/PulseView';
import type {
  DashboardSnapshot,
  DecisionItem,
  GlobalPulseData,
  PostmortemItem,
  RunItem,
  RunnerControlData,
  SearchHit,
  SessionEventItem,
  TaskItem,
  TaskStatus,
} from './data/types';

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

const STATUS_STYLE: Record<TaskStatus, string> = {
  pending: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
  in_progress: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  blocked: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  done: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  cancelled: 'bg-zinc-700/20 text-zinc-500 border-zinc-700/40',
};

const COLUMNS: Array<{ key: TaskStatus; label: string }> = [
  { key: 'pending', label: 'Pending' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done' },
];

export function App() {
  const client = useMemo(() => detectDataClient(), []);
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [pulse, setPulse] = useState<GlobalPulseData | null>(null);
  const [runnerCtrl, setRunnerCtrl] = useState<RunnerControlData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'board' | 'ledger' | 'vision' | 'pulse'>('board');
  const [boardView, setBoardView] = useState<'kanban' | 'list' | 'dag'>('kanban');
  const [ledgerSub, setLedgerSub] = useState<'runs' | 'adrs' | 'postmortems'>('runs');

  const [milestoneFilter, setMilestoneFilter] = useState<string>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [readyOnly, setReadyOnly] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchHit[] | null>(null);

  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [selectedRun, setSelectedRun] = useState<RunItem | null>(null);
  const [sessionEvents, setSessionEvents] = useState<SessionEventItem[]>([]);
  const [selectedDecision, setSelectedDecision] = useState<DecisionItem | null>(null);
  const [selectedPm, setSelectedPm] = useState<PostmortemItem | null>(null);

  const load = useCallback(async () => {
    try {
      const [data, pulseData, ctrlData] = await Promise.all([
        client.getSnapshot(),
        client.getPulse(),
        client.getRunnerControl(),
      ]);
      setSnapshot(data);
      setPulse(pulseData);
      setRunnerCtrl(ctrlData);
      setError(null);
      if (selectedTask) {
        const refreshed = data.tasks.find((t) => t.task_id === selectedTask.task_id);
        if (refreshed) setSelectedTask(refreshed);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [client, selectedTask]);

  const handleControl = async (action: 'pause' | 'resume' | 'cancel', taskId?: string) => {
    const next = await client.controlRunner(action, taskId);
    if (next) setRunnerCtrl(next);
  };

  useEffect(() => {
    void load();
    const unsub = client.subscribe(() => void load());
    return unsub;
  }, [client]);

  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(async () => {
      const hits = await client.search(searchQuery);
      setSearchResults(hits);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchQuery, client]);

  const openSession = async (run: RunItem) => {
    setSelectedRun(run);
    setSessionEvents([]);
    try {
      const res = await client.getSession(run.run_id);
      setSessionEvents(res.events);
    } catch {
      setSessionEvents([]);
    }
  };

  const handleStatusChange = async (taskId: string, status: TaskStatus) => {
    if (!client.canMutate) return;
    await client.updateTaskStatus(taskId, status);
    await load();
  };

  const handleAddNote = async () => {
    if (!client.canMutate || !selectedTask || !noteInput.trim()) return;
    await client.addNote(selectedTask.task_id, noteInput.trim());
    setNoteInput('');
    await load();
  };

  const milestones = useMemo(() => {
    const set = new Set<string>();
    for (const t of snapshot?.tasks ?? []) if (t.milestone) set.add(t.milestone);
    return Array.from(set).sort();
  }, [snapshot]);

  const filteredTasks = useMemo(() => {
    return (snapshot?.tasks ?? []).filter((t) => {
      if (milestoneFilter !== 'all' && t.milestone !== milestoneFilter) return false;
      if (ownerFilter !== 'all' && t.owner.type !== ownerFilter) return false;
      if (readyOnly && !t.is_ready) return false;
      return true;
    });
  }, [snapshot, milestoneFilter, ownerFilter, readyOnly]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-rose-500/30 bg-[#12151d] p-6">
          <div className="flex items-center gap-2 text-rose-400 font-semibold mb-2">
            <AlertTriangle className="w-5 h-5" /> Failed to load itiha ledger
          </div>
          <p className="text-sm text-zinc-400">{error}</p>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-zinc-400">
        Loading <span className="ml-1 font-mono text-[#e5a03c]">itiha</span> ledger…
      </div>
    );
  }

  const { counts, totals } = snapshot.state;

  return (
    <div className="min-h-screen flex flex-col bg-[#0b0d12] text-[#e6eaf2]">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 border-b border-[#232836] bg-[#0b0d12]/90 backdrop-blur px-4 sm:px-6 py-2 lg:h-14 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-4">
        <div className="flex items-center gap-2 lg:gap-3 min-w-0 w-full lg:w-auto">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#e5a03c] shadow-[0_0_12px_rgba(229,160,60,0.6)]" />
            <span className="font-mono font-bold tracking-tight text-base">itiha</span>
          </div>
          <span className="hidden sm:inline text-zinc-600">/</span>
          <span className="text-sm font-medium text-zinc-300 truncate">
            {snapshot.state.project_name}
          </span>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#181c26] border border-[#2a3142] text-zinc-300">
            {snapshot.state.project_key}
          </span>
          <span
            className={`shrink-0 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${
              client.mode === 'live-http'
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : client.mode === 'mcp-app'
                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                  : 'bg-sky-500/10 text-sky-300 border-sky-500/30'
            }`}
          >
            {client.mode === 'live-http'
              ? 'Live'
              : client.mode === 'mcp-app'
                ? 'MCP App'
                : <><span className="hidden sm:inline">Read-Only </span>Snapshot</>}
          </span>
        </div>

        {/* Search */}
        <div className="relative min-w-0 flex-1 max-w-sm">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search sessions, ADRs, post-mortems…"
            className="w-full h-8 pl-8 pr-8 rounded-lg bg-[#12151d] border border-[#232836] text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-[#e5a03c]/60"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          {searchResults !== null && (
            <div className="absolute right-0 left-0 mt-1.5 rounded-xl border border-[#2a3142] bg-[#12151d] shadow-2xl max-h-80 overflow-y-auto z-40">
              {searchResults.length === 0 ? (
                <div className="p-3 text-xs text-zinc-500">No matches found.</div>
              ) : (
                searchResults.map((hit) => (
                  <button
                    key={`${hit.kind}:${hit.id}`}
                    onClick={() => {
                      setSearchQuery('');
                      if (hit.kind === 'decision') {
                        const d = snapshot.decisions.find((x) => x.adr_id === hit.id);
                        if (d) {
                          setTab('ledger');
                          setLedgerSub('adrs');
                          setSelectedDecision(d);
                        }
                      } else if (hit.kind === 'postmortem') {
                        const p = snapshot.postmortems.find((x) => x.pm_id === hit.id);
                        if (p) {
                          setTab('ledger');
                          setLedgerSub('postmortems');
                          setSelectedPm(p);
                        }
                      } else if (hit.meta.run_id) {
                        const r = snapshot.runs.find((x) => x.run_id === hit.meta.run_id);
                        if (r) void openSession(r);
                      }
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-[#1a1f2b] border-b border-[#1d222f] last:border-0"
                  >
                    <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                      <span className="uppercase text-[10px] font-mono text-[#e5a03c]">{hit.kind}</span>
                      <span className="truncate">{hit.title}</span>
                    </div>
                    <p className="text-[11px] text-zinc-400 line-clamp-2 mt-0.5">{hit.snippet}</p>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Tabs */}
        <nav className="shrink-0 flex items-center gap-1 bg-[#12151d] border border-[#232836] p-0.5 rounded-lg">
          {(
            [
              { id: 'board', label: 'Board', icon: LayoutGrid },
              { id: 'ledger', label: 'Ledger', icon: Activity },
              { id: 'vision', label: 'Vision', icon: BookOpen },
              { id: 'pulse', label: 'Pulse', icon: Globe },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-label={label}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
                tab === id
                  ? 'bg-[#202636] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{label}</span>
            </button>
          ))}
        </nav>
      </header>

      {/* KPI Strip */}
      <div className="border-b border-[#1b202c] bg-[#0e1118] px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Sparkles className="w-3.5 h-3.5 text-[#e5a03c]" />
          <span className="text-zinc-200 font-semibold">{counts.ready}</span> ready
        </div>
        <div className="flex items-center gap-1.5 text-zinc-400">
          <span className="w-2 h-2 rounded-full bg-sky-400" />
          <span className="text-zinc-200 font-semibold">{counts.in_progress}</span> active
        </div>
        <div className="flex items-center gap-1.5 text-zinc-400">
          <span className="w-2 h-2 rounded-full bg-rose-400" />
          <span className="text-zinc-200 font-semibold">{counts.blocked}</span> blocked
        </div>
        <div className="flex items-center gap-1.5 text-zinc-400">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-zinc-200 font-semibold">{counts.done}</span> done
        </div>
        <div className="h-3.5 w-px bg-[#232836] hidden sm:block" />
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Terminal className="w-3.5 h-3.5 text-zinc-500" />
          <span className="text-zinc-200 font-semibold">{counts.total_runs}</span> runs
        </div>
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Clock className="w-3.5 h-3.5 text-zinc-500" />
          <span className="text-zinc-200 font-semibold">{formatDuration(totals.duration_ms)}</span>
        </div>
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Coins className="w-3.5 h-3.5 text-zinc-500" />
          <span className="text-zinc-200 font-semibold">
            {formatTokens(totals.tokens_in + totals.tokens_out)}
          </span>{' '}
          tok · <span className="text-zinc-200 font-mono">${totals.cost_usd.toFixed(4)}</span>
        </div>
        {client.canMutate && client.mode === 'live-http' && (
          <div className="flex items-center gap-1.5 border-l border-[#232836] pl-4">
            <span className="text-[10px] font-mono uppercase text-zinc-500">
              runner:{runnerCtrl?.global ?? 'running'}
            </span>
            <button
              onClick={() => void handleControl(runnerCtrl?.global === 'paused' ? 'resume' : 'pause')}
              className="h-6 px-2 rounded border border-[#2a3142] bg-[#141822] hover:bg-[#1e2433] text-[10px] text-zinc-300 flex items-center gap-1"
              title="Pause / Resume autonomous runner"
            >
              {runnerCtrl?.global === 'paused' ? <Play className="w-2.5 h-2.5 text-emerald-400" /> : <Pause className="w-2.5 h-2.5 text-amber-400" />}
              {runnerCtrl?.global === 'paused' ? 'Resume' : 'Pause'}
            </button>
            <button
              onClick={() => void handleControl('cancel')}
              className="h-6 px-2 rounded border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-[10px] text-rose-300 flex items-center gap-1"
              title="Cancel autonomous runner"
            >
              <Square className="w-2.5 h-2.5" /> Cancel
            </button>
          </div>
        )}
        <div className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-500">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
          scrubbed locally
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto">
        {tab === 'board' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={milestoneFilter}
                  onChange={(e) => setMilestoneFilter(e.target.value)}
                  className="h-8 rounded-lg bg-[#12151d] border border-[#232836] px-2.5 text-xs text-zinc-300"
                >
                  <option value="all">All milestones</option>
                  {milestones.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  value={ownerFilter}
                  onChange={(e) => setOwnerFilter(e.target.value)}
                  className="h-8 rounded-lg bg-[#12151d] border border-[#232836] px-2.5 text-xs text-zinc-300"
                >
                  <option value="all">All owners</option>
                  <option value="human">Human</option>
                  <option value="agent">Agent</option>
                  <option value="unassigned">Unassigned</option>
                </select>
                <button
                  onClick={() => setReadyOnly((v) => !v)}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium transition ${
                    readyOnly
                      ? 'bg-[#e5a03c]/15 border-[#e5a03c]/50 text-[#e5a03c]'
                      : 'bg-[#12151d] border-[#232836] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Ready only
                </button>
              </div>
              <div className="flex items-center gap-1 bg-[#12151d] border border-[#232836] p-0.5 rounded-lg">
                <button
                  onClick={() => setBoardView('kanban')}
                  className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${boardView === 'kanban' ? 'bg-[#202636] text-white' : 'text-zinc-400'}`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" /> Kanban
                </button>
                <button
                  onClick={() => setBoardView('list')}
                  className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${boardView === 'list' ? 'bg-[#202636] text-white' : 'text-zinc-400'}`}
                >
                  <List className="w-3.5 h-3.5" /> List
                </button>
                <button
                  onClick={() => setBoardView('dag')}
                  className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${boardView === 'dag' ? 'bg-[#202636] text-white' : 'text-zinc-400'}`}
                >
                  <Network className="w-3.5 h-3.5" /> DAG
                </button>
              </div>
            </div>

            {boardView === 'dag' ? (
              <DagView tasks={filteredTasks} onSelect={setSelectedTask} />
            ) : boardView === 'kanban' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                {COLUMNS.map((col) => {
                  const colTasks = filteredTasks.filter((t) => t.status === col.key);
                  return (
                    <div
                      key={col.key}
                      className="rounded-xl border border-[#1f2432] bg-[#0f1219] p-3 flex flex-col gap-2.5 min-h-[240px]"
                    >
                      <div className="flex items-center justify-between px-1 pb-1">
                        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                          {col.label}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-500">
                          {colTasks.length}
                        </span>
                      </div>
                      {colTasks.length === 0 ? (
                        <div className="flex-1 flex items-center justify-center text-xs text-zinc-600 border border-dashed border-[#232836] rounded-lg p-4">
                          No tasks
                        </div>
                      ) : (
                        colTasks.map((task) => (
                          <button
                            key={task.task_id}
                            onClick={() => setSelectedTask(task)}
                            className="text-left rounded-lg border border-[#232836] bg-[#141822] hover:border-[#39425a] p-3 transition space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11px] text-[#e5a03c]">
                                {task.task_id}
                              </span>
                              <div className="flex items-center gap-1">
                                {task.is_ready && (
                                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    READY
                                  </span>
                                )}
                                {task.owner.type === 'human' && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 flex items-center gap-0.5">
                                    <Lock className="w-2.5 h-2.5" /> Human
                                  </span>
                                )}
                                {task.owner.type === 'agent' && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                    Agent
                                  </span>
                                )}
                              </div>
                            </div>
                            <p className="text-sm font-medium text-zinc-100 leading-snug">
                              {task.title}
                            </p>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-zinc-500 font-mono">
                              <span>
                                {task.milestone ?? '—'}
                              </span>
                              <span>
                                {formatDuration(task.telemetry.total_duration_ms)} ·{' '}
                                {formatTokens(
                                  task.telemetry.total_tokens_in + task.telemetry.total_tokens_out,
                                )}{' '}
                                · ${task.telemetry.total_cost_usd.toFixed(3)}
                              </span>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-[#232836] bg-[#12151d] overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[#232836] text-zinc-400 text-left">
                      <th className="py-2.5 px-3 font-medium">ID</th>
                      <th className="py-2.5 px-3 font-medium">Title</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                      <th className="py-2.5 px-3 font-medium">Owner</th>
                      <th className="py-2.5 px-3 font-medium">Milestone</th>
                      <th className="py-2.5 px-3 font-medium text-right">Time</th>
                      <th className="py-2.5 px-3 font-medium text-right">Tokens</th>
                      <th className="py-2.5 px-3 font-medium text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTasks.map((t) => (
                      <tr
                        key={t.task_id}
                        onClick={() => setSelectedTask(t)}
                        className="border-b border-[#1b202c] last:border-0 hover:bg-[#191e2b] cursor-pointer"
                      >
                        <td className="py-2.5 px-3 font-mono text-[#e5a03c]">{t.task_id}</td>
                        <td className="py-2.5 px-3 text-zinc-100 font-medium">{t.title}</td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${STATUS_STYLE[t.status]}`}>
                            {t.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-zinc-400">{t.owner.type}</td>
                        <td className="py-2.5 px-3 text-zinc-400">{t.milestone ?? '—'}</td>
                        <td className="py-2.5 px-3 text-right font-mono text-zinc-400">
                          {formatDuration(t.telemetry.total_duration_ms)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-zinc-400">
                          {formatTokens(t.telemetry.total_tokens_in + t.telemetry.total_tokens_out)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-zinc-300">
                          ${t.telemetry.total_cost_usd.toFixed(4)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'ledger' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-[#232836] pb-3">
              {(
                [
                  { id: 'runs', label: `Runs (${snapshot.runs.length})` },
                  { id: 'adrs', label: `ADRs (${snapshot.decisions.length})` },
                  { id: 'postmortems', label: `Post-Mortems (${snapshot.postmortems.length})` },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  onClick={() => setLedgerSub(s.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                    ledgerSub === s.id
                      ? 'bg-[#1c212e] border-[#343c52] text-white'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {ledgerSub === 'runs' && (
              <div className="space-y-2">
                {snapshot.runs.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#232836] p-8 text-center text-sm text-zinc-500">
                    No runs indexed yet. Run <code className="text-[#e5a03c]">itiha ingest</code> or append to <code className="text-zinc-300">.itiha/index.jsonl</code>.
                  </div>
                ) : (
                  snapshot.runs.map((run) => (
                    <button
                      key={run.run_id}
                      onClick={() => void openSession(run)}
                      className="w-full text-left rounded-xl border border-[#232836] bg-[#12151d] hover:border-[#39425a] p-4 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${
                              run.status === 'passed'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : run.status === 'failed'
                                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                  : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {run.status}
                          </span>
                          <span className="font-mono text-xs text-zinc-400">
                            {run.run_id.slice(0, 18)}
                          </span>
                          {run.task_id && (
                            <span className="font-mono text-xs text-[#e5a03c]">{run.task_id}</span>
                          )}
                          <span className="text-[11px] font-mono text-zinc-500">
                            {run.agent}/{run.model} · attempt {run.attempt}/3
                          </span>
                          {run.error_class !== 'none' && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                              {run.error_class}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-zinc-200 truncate">{run.summary}</p>
                      </div>
                      <div className="flex items-center gap-4 text-xs font-mono text-zinc-400 shrink-0">
                        <span>{formatDuration(run.duration_ms)}</span>
                        <span>{formatTokens(run.tokens_in + run.tokens_out)} tok</span>
                        <span className="text-zinc-200">${run.estimated_cost_usd.toFixed(4)}</span>
                        <ChevronRight className="w-4 h-4 text-zinc-600" />
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}

            {ledgerSub === 'adrs' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {snapshot.decisions.length === 0 ? (
                  <div className="col-span-full rounded-xl border border-dashed border-[#232836] p-8 text-center text-sm text-zinc-500">
                    No ADRs found in <code className="text-zinc-300">.itiha/decisions/</code>.
                  </div>
                ) : (
                  snapshot.decisions.map((d) => (
                    <button
                      key={d.adr_id}
                      onClick={() => setSelectedDecision(d)}
                      className="text-left rounded-xl border border-[#232836] bg-[#12151d] hover:border-[#39425a] p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs text-[#e5a03c]">ADR-{d.adr_id}</span>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                          {d.status}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-zinc-100">{d.title}</h3>
                      {d.domain && <span className="text-[11px] text-zinc-500">{d.domain}</span>}
                      {d.supersedes.length > 0 && (
                        <div className="text-[11px] text-amber-400/90 font-mono">
                          supersedes: {d.supersedes.join(', ')}
                        </div>
                      )}
                    </button>
                  ))
                )}
              </div>
            )}

            {ledgerSub === 'postmortems' && (
              <div className="space-y-3">
                {snapshot.postmortems.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#232836] p-8 text-center text-sm text-zinc-500">
                    No post-mortems recorded — zero tasks have hit the 3-attempt retry cap.
                  </div>
                ) : (
                  snapshot.postmortems.map((pm) => (
                    <button
                      key={pm.pm_id}
                      onClick={() => setSelectedPm(pm)}
                      className="w-full text-left rounded-xl border border-rose-500/25 bg-[#161217] hover:border-rose-500/50 p-4 space-y-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-rose-400" />
                        <span className="text-sm font-semibold text-rose-200">{pm.title}</span>
                        {pm.task_id && (
                          <span className="font-mono text-xs text-[#e5a03c]">{pm.task_id}</span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-400">{pm.root_cause}</p>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'vision' && (
          <div className="max-w-3xl space-y-6">
            <div className="rounded-xl border border-[#232836] bg-[#12151d] p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-xl font-bold text-white">{snapshot.vision.name}</h1>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Human-Owned
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                <div className="rounded-lg bg-[#0e1118] border border-[#1f2432] p-3">
                  <h3 className="text-[11px] font-mono uppercase text-emerald-400 mb-2">Goals</h3>
                  <ul className="space-y-1 text-xs text-zinc-300 list-disc list-inside">
                    {snapshot.vision.goals.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg bg-[#0e1118] border border-[#1f2432] p-3">
                  <h3 className="text-[11px] font-mono uppercase text-rose-400 mb-2">Non-Goals</h3>
                  <ul className="space-y-1 text-xs text-zinc-300 list-disc list-inside">
                    {snapshot.vision.non_goals.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg bg-[#0e1118] border border-[#1f2432] p-3">
                  <h3 className="text-[11px] font-mono uppercase text-amber-400 mb-2">Constraints</h3>
                  <ul className="space-y-1 text-xs text-zinc-300 list-disc list-inside">
                    {snapshot.vision.constraints.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </div>
              </div>
              {snapshot.vision.body && (
                <pre className="whitespace-pre-wrap text-sm text-zinc-300 leading-relaxed pt-2 border-t border-[#1f2432] font-sans">
                  {snapshot.vision.body}
                </pre>
              )}
            </div>
          </div>
        )}
        {tab === 'pulse' && <PulseView pulse={pulse} />}
      </main>

      {/* Task Detail Drawer */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]">
          <div className="w-full max-w-lg bg-[#11141c] border-l border-[#232836] h-full overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="font-mono text-xs text-[#e5a03c]">{selectedTask.task_id}</span>
                  <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${STATUS_STYLE[selectedTask.status]}`}>
                    {selectedTask.status}
                  </span>
                </div>
                <h2 className="text-lg font-semibold text-white">{selectedTask.title}</h2>
              </div>
              <button
                onClick={() => setSelectedTask(null)}
                className="p-1 text-zinc-500 hover:text-zinc-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {selectedTask.description && (
              <p className="text-sm text-zinc-300 leading-relaxed">{selectedTask.description}</p>
            )}

            {/* Rolled-up Telemetry */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-lg border border-[#232836] bg-[#0c0f15] p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Time</div>
                <div className="font-mono text-sm text-white">
                  {formatDuration(selectedTask.telemetry.total_duration_ms)}
                </div>
              </div>
              <div className="rounded-lg border border-[#232836] bg-[#0c0f15] p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Tokens</div>
                <div className="font-mono text-sm text-white">
                  {formatTokens(
                    selectedTask.telemetry.total_tokens_in +
                      selectedTask.telemetry.total_tokens_out,
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-[#232836] bg-[#0c0f15] p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Cost</div>
                <div className="font-mono text-sm text-white">
                  ${selectedTask.telemetry.total_cost_usd.toFixed(4)}
                </div>
              </div>
              <div className="rounded-lg border border-[#232836] bg-[#0c0f15] p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Runs</div>
                <div className="font-mono text-sm text-white">
                  {selectedTask.telemetry.run_count}
                </div>
              </div>
            </div>

            {selectedTask.telemetry.agents_models.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedTask.telemetry.agents_models.map((am) => (
                  <span
                    key={am}
                    className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#181d29] border border-[#283044] text-zinc-300"
                  >
                    {am}
                  </span>
                ))}
              </div>
            )}

            {/* Status Controls */}
            {client.canMutate && (
              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase text-zinc-500">Update Status</div>
                <div className="flex flex-wrap gap-1.5">
                  {(['pending', 'in_progress', 'blocked', 'done', 'cancelled'] as TaskStatus[]).map(
                    (st) => (
                      <button
                        key={st}
                        onClick={() => void handleStatusChange(selectedTask.task_id, st)}
                        className={`px-2.5 py-1 rounded border text-xs font-mono transition ${
                          selectedTask.status === st
                            ? STATUS_STYLE[st]
                            : 'border-[#232836] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {st}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )}

            {/* Acceptance Criteria */}
            {(selectedTask.acceptance.checks.length > 0 || selectedTask.acceptance.verify_cmd) && (
              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase text-zinc-500">
                  Acceptance Criteria
                </div>
                {selectedTask.acceptance.verify_cmd && (
                  <code className="block text-xs bg-[#0c0f15] border border-[#232836] rounded px-2.5 py-1.5 text-emerald-300">
                    $ {selectedTask.acceptance.verify_cmd}
                  </code>
                )}
                <ul className="space-y-1 text-xs text-zinc-300 list-disc list-inside">
                  {selectedTask.acceptance.checks.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Dependencies / Linked Provenance */}
            {selectedTask.depends_on.length > 0 && (
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <GitBranch className="w-3.5 h-3.5" />
                depends on: <span className="font-mono text-zinc-200">{selectedTask.depends_on.join(', ')}</span>
              </div>
            )}

            {selectedTask.adr_ids.length > 0 && (
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <FileCode2 className="w-3.5 h-3.5" />
                ADRs: <span className="font-mono text-[#e5a03c]">{selectedTask.adr_ids.join(', ')}</span>
              </div>
            )}

            {/* Notes (HITL Redirect) */}
            <div className="space-y-2 pt-2 border-t border-[#1f2432]">
              <div className="text-[11px] font-mono uppercase text-zinc-500 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5" /> Supervisor Notes
              </div>
              {selectedTask.notes.map((n) => (
                <div
                  key={n.event_id}
                  className="rounded-lg border border-[#232836] bg-[#0c0f15] p-2.5 text-xs space-y-1"
                >
                  <div className="flex items-center gap-1.5 text-zinc-500 font-mono text-[10px]">
                    <User className="w-3 h-3" /> {n.actor.type} · {n.ts.slice(0, 16)}
                  </div>
                  <p className="text-zinc-200">{n.note}</p>
                </div>
              ))}
              {client.canMutate && (
                <div className="flex gap-2">
                  <input
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void handleAddNote()}
                    placeholder="Add redirect note for next attempt…"
                    className="flex-1 h-8 rounded-lg bg-[#0c0f15] border border-[#232836] px-2.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-[#e5a03c]/60"
                  />
                  <button
                    onClick={() => void handleAddNote()}
                    className="h-8 px-3 rounded-lg bg-[#e5a03c] text-black text-xs font-semibold hover:bg-[#f0b052]"
                  >
                    Add
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Session Transcript Drawer */}
      {selectedRun && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]">
          <div className="w-full max-w-2xl bg-[#11141c] border-l border-[#232836] h-full overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-mono text-xs text-[#e5a03c]">{selectedRun.run_id}</div>
                <h2 className="text-base font-semibold text-white mt-0.5">{selectedRun.summary}</h2>
                <div className="text-[11px] font-mono text-zinc-400 mt-1">
                  {selectedRun.agent}/{selectedRun.model} · {formatDuration(selectedRun.duration_ms)} · ${selectedRun.estimated_cost_usd.toFixed(4)}
                </div>
              </div>
              <button onClick={() => setSelectedRun(null)} className="p-1 text-zinc-500 hover:text-zinc-200">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2">
              {sessionEvents.length === 0 ? (
                <div className="text-xs text-zinc-500 py-6 text-center">
                  No transcript events embedded for this run.
                </div>
              ) : (
                sessionEvents.map((ev) => (
                  <div
                    key={ev.seq}
                    className="rounded-lg border border-[#232836] bg-[#0c0f15] p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500">
                      <span className="uppercase text-amber-400/90">
                        {ev.role}
                        {ev.tool_name ? `:${ev.tool_name}` : ''}
                      </span>
                      <span>
                        #{ev.seq} {ev.truncated ? '· truncated' : ''}
                      </span>
                    </div>
                    <pre className="whitespace-pre-wrap break-words text-xs text-zinc-300 font-mono max-h-64 overflow-y-auto">
                      {ev.content}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ADR Modal */}
      {selectedDecision && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border border-[#2a3142] bg-[#11141c] p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="font-mono text-xs text-[#e5a03c]">ADR-{selectedDecision.adr_id} · {selectedDecision.status}</div>
                <h2 className="text-lg font-semibold text-white">{selectedDecision.title}</h2>
              </div>
              <button onClick={() => setSelectedDecision(null)} className="text-zinc-500 hover:text-zinc-200">
                <X className="w-5 h-5" />
              </button>
            </div>
            <pre className="whitespace-pre-wrap text-sm text-zinc-300 font-sans leading-relaxed">
              {selectedDecision.body}
            </pre>
          </div>
        </div>
      )}

      {/* Post-Mortem Modal */}
      {selectedPm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border border-rose-500/30 bg-[#161217] p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="font-mono text-xs text-rose-400">POST-MORTEM · {selectedPm.task_id ?? 'run'}</div>
                <h2 className="text-lg font-semibold text-white">{selectedPm.title}</h2>
              </div>
              <button onClick={() => setSelectedPm(null)} className="text-zinc-500 hover:text-zinc-200">
                <X className="w-5 h-5" />
              </button>
            </div>
            <pre className="whitespace-pre-wrap text-sm text-zinc-300 font-sans leading-relaxed">
              {selectedPm.body}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
