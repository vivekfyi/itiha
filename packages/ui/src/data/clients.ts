import type {
  DashboardSnapshot,
  DataClient,
  GlobalPulseData,
  RunnerControlData,
  SearchHit,
  SessionEventItem,
  TaskStatus,
} from './types';

declare global {
  interface Window {
    __ITIHA_SNAPSHOT__?: DashboardSnapshot;
  }
}

function getUrlToken(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('token');
  } catch {
    return null;
  }
}

function authHeaders(): Record<string, string> {
  const tok = getUrlToken();
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

export function createHttpClient(): DataClient {
  return {
    mode: 'live-http',
    canMutate: true,
    async getSnapshot(): Promise<DashboardSnapshot> {
      const res = await fetch('/api/snapshot', { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as DashboardSnapshot;
    },
    async getSession(runId: string): Promise<{ events: SessionEventItem[]; total: number }> {
      const res = await fetch(`/api/sessions/${encodeURIComponent(runId)}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { events: SessionEventItem[]; total: number };
    },
    async search(query: string): Promise<SearchHit[]> {
      if (!query.trim()) return [];
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
        headers: authHeaders(),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { results: SearchHit[] };
      return data.results;
    },
    async updateTaskStatus(taskId: string, status: TaskStatus, reason?: string): Promise<void> {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ status, reason }),
      });
      if (!res.ok) throw new Error(`Failed to update status (${res.status})`);
    },
    async addNote(taskId: string, note: string): Promise<void> {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ note }),
      });
      if (!res.ok) throw new Error(`Failed to add note (${res.status})`);
    },
    async getPulse(): Promise<GlobalPulseData | null> {
      const res = await fetch('/api/pulse', { headers: authHeaders() });
      if (!res.ok) return null;
      return (await res.json()) as GlobalPulseData;
    },
    async getRunnerControl(): Promise<RunnerControlData | null> {
      const res = await fetch('/api/runner/control', { headers: authHeaders() });
      if (!res.ok) return null;
      return (await res.json()) as RunnerControlData;
    },
    async controlRunner(action: 'pause' | 'resume' | 'cancel', taskId?: string): Promise<RunnerControlData | null> {
      const res = await fetch('/api/runner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ action, task_id: taskId }),
      });
      if (!res.ok) return null;
      return (await res.json()) as RunnerControlData;
    },
    subscribe(onUpdate: () => void): () => void {
      const tok = getUrlToken();
      const url = tok ? `/api/events?token=${encodeURIComponent(tok)}` : '/api/events';
      const es = new EventSource(url);
      es.addEventListener('update', onUpdate);
      return () => es.close();
    },
  };
}

export function createSnapshotClient(snapshot: DashboardSnapshot): DataClient {
  return {
    mode: 'snapshot',
    canMutate: false,
    async getSnapshot(): Promise<DashboardSnapshot> {
      return snapshot;
    },
    async getSession(runId: string): Promise<{ events: SessionEventItem[]; total: number }> {
      const events = snapshot.sessions[runId] ?? [];
      return { events, total: events.length };
    },
    async search(query: string): Promise<SearchHit[]> {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const hits: SearchHit[] = [];
      for (const d of snapshot.decisions) {
        if (`${d.title} ${d.domain ?? ''} ${d.body}`.toLowerCase().includes(q)) {
          hits.push({
            kind: 'decision',
            id: d.adr_id,
            title: `ADR-${d.adr_id}: ${d.title}`,
            snippet: d.body.slice(0, 140),
            meta: { status: d.status },
          });
        }
      }
      for (const p of snapshot.postmortems) {
        if (`${p.title} ${p.root_cause} ${p.body}`.toLowerCase().includes(q)) {
          hits.push({
            kind: 'postmortem',
            id: p.pm_id,
            title: p.title,
            snippet: p.root_cause,
            meta: { task_id: p.task_id },
          });
        }
      }
      for (const [runId, events] of Object.entries(snapshot.sessions)) {
        for (const ev of events) {
          if (ev.content.toLowerCase().includes(q)) {
            hits.push({
              kind: 'session',
              id: `${runId}#${ev.seq}`,
              title: `Run ${runId.slice(0, 14)}… (${ev.role})`,
              snippet: ev.content.slice(0, 140),
              meta: { run_id: runId, seq: ev.seq },
            });
            break;
          }
        }
      }
      return hits.slice(0, 25);
    },
    async updateTaskStatus(): Promise<void> {
      throw new Error('Snapshot export is read-only.');
    },
    async addNote(): Promise<void> {
      throw new Error('Snapshot export is read-only.');
    },
    async getPulse(): Promise<GlobalPulseData | null> {
      return null;
    },
    async getRunnerControl(): Promise<RunnerControlData | null> {
      return null;
    },
    async controlRunner(): Promise<RunnerControlData | null> {
      return null;
    },
    subscribe(): () => void {
      return () => {};
    },
  };
}

/**
 * MCP Apps (io.modelcontextprotocol/ui) postMessage JSON-RPC bridge.
 * Works inside sandboxed iframes in cloud-hosted agent chats with zero open ports.
 */
export function createMcpAppClient(): DataClient {
  let nextId = 1;
  let latestSnapshot: DashboardSnapshot | null = null;
  const listeners = new Set<() => void>();
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  const onMessage = (ev: MessageEvent) => {
    const msg = ev.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.jsonrpc !== '2.0') return;

    if (typeof msg.id === 'number' && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(JSON.stringify(msg.error)));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'ui/notifications/tool-result') {
      const params = (msg.params ?? {}) as Record<string, unknown>;
      const sc = (params.structuredContent ?? {}) as Record<string, unknown>;
      if (sc.snapshot) {
        latestSnapshot = sc.snapshot as DashboardSnapshot;
        for (const fn of listeners) fn();
      }
    }
  };
  window.addEventListener('message', onMessage);

  const rpc = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`MCP host RPC timeout: ${method}`));
        }
      }, 15_000);
    });

  // Perform MCP Apps initialize handshake
  void rpc('ui/initialize', {
    appInfo: { name: 'itiha-dashboard', version: '0.1.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26',
  }).catch(() => {});

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = (await rpc('tools/call', { name, arguments: args })) as {
      structuredContent?: Record<string, unknown>;
    };
    return res?.structuredContent ?? {};
  };

  return {
    mode: 'mcp-app',
    canMutate: true,
    async getSnapshot(): Promise<DashboardSnapshot> {
      if (latestSnapshot) return latestSnapshot;
      const sc = await callTool('get_dashboard_snapshot', { include_sessions: 'recent' });
      if (sc.snapshot) {
        latestSnapshot = sc.snapshot as DashboardSnapshot;
        return latestSnapshot;
      }
      throw new Error('No snapshot returned by MCP host.');
    },
    async getSession(runId: string) {
      const events = latestSnapshot?.sessions[runId] ?? [];
      return { events, total: events.length };
    },
    async search(query: string): Promise<SearchHit[]> {
      if (!query.trim()) return [];
      const sc = await callTool('search_ledger', { query, limit: 20 });
      return (sc.results as SearchHit[]) ?? [];
    },
    async updateTaskStatus(taskId: string, status: TaskStatus, reason?: string): Promise<void> {
      await callTool('update_task_status', {
        task_id: taskId,
        status,
        reason,
        override_human_owner: true,
      });
      latestSnapshot = null;
    },
    async addNote(taskId: string, note: string): Promise<void> {
      await callTool('add_task_note', { task_id: taskId, note });
      latestSnapshot = null;
    },
    async getPulse(): Promise<GlobalPulseData | null> {
      return null;
    },
    async getRunnerControl(): Promise<RunnerControlData | null> {
      return null;
    },
    async controlRunner(): Promise<RunnerControlData | null> {
      return null;
    },
    subscribe(onUpdate: () => void): () => void {
      listeners.add(onUpdate);
      return () => {
        listeners.delete(onUpdate);
      };
    },
  };
}

export function detectDataClient(): DataClient {
  if (typeof window !== 'undefined' && window.__ITIHA_SNAPSHOT__) {
    return createSnapshotClient(window.__ITIHA_SNAPSHOT__);
  }
  // Inside a sandboxed iframe (MCP Apps host)
  if (typeof window !== 'undefined' && window.self !== window.top && !window.location.pathname.startsWith('/')) {
    return createMcpAppClient();
  }
  if (typeof window !== 'undefined' && (window.location.protocol === 'about:' || window.location.protocol === 'data:' || window.origin === 'null')) {
    return createMcpAppClient();
  }
  return createHttpClient();
}
