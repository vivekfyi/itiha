import { Flag, Lock } from 'lucide-react';
import type { TaskItem, TaskStatus } from '../data/types';

const STATUS_BORDER: Record<TaskStatus, string> = {
  pending: '#52525b',
  in_progress: '#38bdf8',
  blocked: '#fb7185',
  done: '#34d399',
  cancelled: '#3f3f46',
};

interface LayoutNode {
  task: TaskItem;
  col: number;
  row: number;
  x: number;
  y: number;
  onCriticalPath: boolean;
}

const NODE_W = 220;
const NODE_H = 74;
const COL_GAP = 72;
const ROW_GAP = 24;
const PAD = 28;

function computeLayeredDag(tasks: TaskItem[]) {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const depth = new Map<string, number>();

  const getDepth = (id: string, visiting = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0; // guard cycles gracefully
    visiting.add(id);
    const task = byId.get(id);
    if (!task) return 0;
    let maxParent = -1;
    for (const dep of task.depends_on) {
      if (byId.has(dep)) {
        maxParent = Math.max(maxParent, getDepth(dep, visiting));
      }
    }
    const d = maxParent + 1;
    depth.set(id, d);
    return d;
  };

  for (const t of tasks) getDepth(t.task_id);

  // Critical path (longest dependency chain)
  const maxDepth = Math.max(0, ...Array.from(depth.values()));
  const criticalSet = new Set<string>();
  const backtrace = (id: string) => {
    criticalSet.add(id);
    const t = byId.get(id);
    if (!t) return;
    const d = depth.get(id) ?? 0;
    for (const dep of t.depends_on) {
      if (byId.has(dep) && (depth.get(dep) ?? 0) === d - 1) {
        backtrace(dep);
        break;
      }
    }
  };
  for (const t of tasks) {
    if ((depth.get(t.task_id) ?? 0) === maxDepth && maxDepth > 0) {
      backtrace(t.task_id);
      break;
    }
  }

  const columns = new Map<number, TaskItem[]>();
  for (const t of tasks) {
    const col = depth.get(t.task_id) ?? 0;
    const arr = columns.get(col) ?? [];
    arr.push(t);
    columns.set(col, arr);
  }

  const nodes: LayoutNode[] = [];
  const nodeMap = new Map<string, LayoutNode>();
  let maxRows = 1;

  for (const [col, colTasks] of Array.from(columns.entries()).sort((a, b) => a[0] - b[0])) {
    maxRows = Math.max(maxRows, colTasks.length);
    colTasks.forEach((task, row) => {
      const node: LayoutNode = {
        task,
        col,
        row,
        x: PAD + col * (NODE_W + COL_GAP),
        y: PAD + row * (NODE_H + ROW_GAP),
        onCriticalPath: criticalSet.has(task.task_id),
      };
      nodes.push(node);
      nodeMap.set(task.task_id, node);
    });
  }

  const edges: Array<{ from: LayoutNode; to: LayoutNode; critical: boolean }> = [];
  const externalDeps: Array<{ taskId: string; dep: string }> = [];

  for (const node of nodes) {
    for (const dep of node.task.depends_on) {
      const from = nodeMap.get(dep);
      if (from) {
        edges.push({
          from,
          to: node,
          critical: from.onCriticalPath && node.onCriticalPath,
        });
      } else {
        externalDeps.push({ taskId: node.task.task_id, dep });
      }
    }
  }

  const colCount = Math.max(1, columns.size);
  const width = PAD * 2 + colCount * NODE_W + (colCount - 1) * COL_GAP;
  const height = PAD * 2 + maxRows * NODE_H + (maxRows - 1) * ROW_GAP;

  return { nodes, edges, externalDeps, width, height };
}

export function DagView({
  tasks,
  onSelect,
}: {
  tasks: TaskItem[];
  onSelect: (task: TaskItem) => void;
}) {
  if (tasks.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#232836] p-8 text-center text-sm text-zinc-500">
        No tasks to plot in the dependency graph.
      </div>
    );
  }

  const { nodes, edges, externalDeps, width, height } = computeLayeredDag(tasks);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400">
        <span className="flex items-center gap-1.5">
          <span className="w-5 h-0.5 bg-[#e5a03c]" /> Critical path
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-5 h-0.5 bg-[#3b4358]" /> Dependency
        </span>
        <span className="flex items-center gap-1.5">
          <Flag className="w-3 h-3 text-purple-400" /> Human checkpoint
        </span>
        {externalDeps.length > 0 && (
          <span className="text-amber-300/90 font-mono">
            {externalDeps.length} cross-repo edge(s)
          </span>
        )}
      </div>

      <div className="rounded-xl border border-[#232836] bg-[#0f1219] overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block min-w-full"
        >
          <defs>
            <marker id="arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
              <path d="M0,0 L8,3 L0,6 Z" fill="#475169" />
            </marker>
            <marker id="arrow-crit" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
              <path d="M0,0 L8,3 L0,6 Z" fill="#e5a03c" />
            </marker>
          </defs>

          {edges.map((e, i) => {
            const x1 = e.from.x + NODE_W;
            const y1 = e.from.y + NODE_H / 2;
            const x2 = e.to.x;
            const y2 = e.to.y + NODE_H / 2;
            const mx = (x1 + x2) / 2;
            const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
            return (
              <path
                key={i}
                d={d}
                fill="none"
                stroke={e.critical ? '#e5a03c' : '#3b4358'}
                strokeWidth={e.critical ? 2.2 : 1.4}
                markerEnd={e.critical ? 'url(#arrow-crit)' : 'url(#arrow)'}
              />
            );
          })}

          {nodes.map((n) => (
            <foreignObject key={n.task.task_id} x={n.x} y={n.y} width={NODE_W} height={NODE_H}>
              <button
                onClick={() => onSelect(n.task)}
                style={{ borderColor: n.onCriticalPath ? '#e5a03c' : STATUS_BORDER[n.task.status] }}
                className="w-full h-full text-left rounded-lg border bg-[#141822] hover:bg-[#1a2030] px-3 py-2 flex flex-col justify-between transition"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono text-[10px] text-[#e5a03c]">{n.task.task_id}</span>
                  <div className="flex items-center gap-1">
                    {n.task.type === 'checkpoint' && <Flag className="w-3 h-3 text-purple-400" />}
                    {n.task.owner.type === 'human' && <Lock className="w-2.5 h-2.5 text-purple-300" />}
                    <span className="text-[9px] font-mono uppercase text-zinc-400">
                      {n.task.status}
                    </span>
                  </div>
                </div>
                <div className="text-xs font-medium text-zinc-100 line-clamp-2 leading-tight">
                  {n.task.title}
                </div>
              </button>
            </foreignObject>
          ))}
        </svg>
      </div>
    </div>
  );
}
