import { AlertTriangle, CheckCircle2, FolderGit2, Layers, Sparkles } from 'lucide-react';
import type { GlobalPulseData } from '../data/types';

export function PulseView({ pulse }: { pulse: GlobalPulseData | null }) {
  if (!pulse || pulse.repo_count === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#232836] bg-[#0f1219] p-10 text-center space-y-2">
        <FolderGit2 className="w-6 h-6 text-zinc-500 mx-auto" />
        <p className="text-sm text-zinc-300 font-medium">No repositories registered in Global Pulse</p>
        <p className="text-xs text-zinc-500">
          Register repos with <code className="text-[#e5a03c]">itiha workspace add &lt;path&gt;</code> to federate them via read-only SQLite ATTACH.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">Global Pulse</h2>
          <p className="text-xs text-zinc-500">
            {pulse.repo_count} registered repo(s) · federation strategy:{' '}
            <code className="text-[#e5a03c]">{pulse.strategy}</code>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-zinc-300">
          <span className="flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-[#e5a03c]" /> {pulse.totals.ready} ready
          </span>
          <span className="text-sky-300">{pulse.totals.in_progress} active</span>
          <span className="text-rose-300">{pulse.totals.blocked} blocked</span>
          <span className="flex items-center gap-1 text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5" /> {pulse.totals.done} done
          </span>
          <span>${pulse.totals.cost_usd.toFixed(4)}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {pulse.repos.map((r) => (
          <div
            key={r.path}
            className="rounded-xl border border-[#232836] bg-[#12151d] p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-[#181c26] border border-[#2a3142] text-[#e5a03c]">
                    {r.project_key}
                  </span>
                  <h3 className="text-sm font-semibold text-white truncate">{r.name}</h3>
                </div>
                <p className="text-[11px] font-mono text-zinc-500 truncate mt-1">{r.path}</p>
              </div>
              <Layers className="w-4 h-4 text-zinc-600 shrink-0" />
            </div>

            {!r.ok || !r.state ? (
              <div className="text-xs text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> {r.error ?? 'Unavailable'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="rounded bg-[#0c0f15] border border-[#1f2432] py-1.5">
                    <div className="text-sm font-mono text-[#e5a03c]">{r.state.counts.ready}</div>
                    <div className="text-[9px] uppercase text-zinc-500">Ready</div>
                  </div>
                  <div className="rounded bg-[#0c0f15] border border-[#1f2432] py-1.5">
                    <div className="text-sm font-mono text-sky-300">{r.state.counts.in_progress}</div>
                    <div className="text-[9px] uppercase text-zinc-500">Active</div>
                  </div>
                  <div className="rounded bg-[#0c0f15] border border-[#1f2432] py-1.5">
                    <div className="text-sm font-mono text-rose-300">{r.state.counts.blocked}</div>
                    <div className="text-[9px] uppercase text-zinc-500">Blocked</div>
                  </div>
                  <div className="rounded bg-[#0c0f15] border border-[#1f2432] py-1.5">
                    <div className="text-sm font-mono text-emerald-300">{r.state.counts.done}</div>
                    <div className="text-[9px] uppercase text-zinc-500">Done</div>
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
                  <span>{r.state.counts.total_runs} runs</span>
                  <span>${r.state.totals.cost_usd.toFixed(4)}</span>
                </div>
                {r.recent_postmortems.length > 0 && (
                  <div className="text-[11px] text-rose-300/90 border-t border-[#1f2432] pt-2">
                    {r.recent_postmortems.length} recent post-mortem(s)
                  </div>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
