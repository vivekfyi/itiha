import { dashboard } from './commands/dashboard.js';
import { recordCommand, recordRun } from './commands/record.js';
import { Command, Option } from 'commander';
import { runInit } from './commands/init.js';
import { runDoctor } from './commands/doctor.js';
import { runIngest, runWatch } from './commands/ingest.js';
import { runBoardCompact, runBoardCreate, runBoardList, runBoardValidate } from './commands/board.js';
import { runMcpHttp, runMcpStdio } from './commands/mcp.js';
import { runUiExport, startUiServer } from './commands/ui.js';
import { runRevertCommand, runRunnerCommand } from './commands/runner.js';
import {
  runWorkspaceAdd,
  runWorkspaceList,
  runWorkspacePulse,
  runWorkspaceRemove,
} from './commands/workspace.js';

const program = new Command();

program
  .name('itiha')
  .description('Local-first AI coding ledger, MCP server, and cloud-compatible provenance dashboard.')
  .version('0.1.0');

program
  .command('init')
  .description('Scaffold .itiha/, AGENTS.md, board/vision.md, config.json, and .gitignore entries')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('-k, --key <key>', 'Project key prefix for task IDs (e.g., ITH, APP)')
  .option('-n, --name <name>', 'Project display name')
  .option('--verify-cmd <cmd>', 'Deterministic verification command')
  .addOption(new Option('--agents <mode>', 'Merge agent instructions and MCP settings').choices(['auto']))
  .option('--force', 'Overwrite existing starter templates')
  .action((opts) => {
    const res = runInit(opts);
    console.log(`Initialized itiha at ${res.ledgerDir}`);
    if (res.created.length) {
      for (const f of res.created) console.log(`  + ${f}`);
    } else {
      console.log('  (already initialized; pass --force to overwrite templates)');
    }
  });

program
  .command('doctor')
  .description('Verify Node runtime, SQLite FTS5, repo ledger, native log paths, and secret scrubber')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .action((opts) => {
    const res = runDoctor(opts.repo);
    for (const c of res.checks) {
      console.log(`${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`);
    }
    if (!res.ok) process.exitCode = 1;
  });

program
  .command('ingest')
  .description('Backfill native Claude Code, Codex, and Cursor session logs (scrubbed)')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('--force-all', 'Ingest logs regardless of cwd repo-ownership match')
  .action((opts) => {
    const { backfill, sync } = runIngest({ repo: opts.repo, forceAll: opts.forceAll });
    console.log(
      `Synced: ${sync.runsIndexed} runs, ${sync.decisionsIndexed} ADRs, ${sync.postmortemsIndexed} postmortems, ${sync.boardEventsApplied} new board events`,
    );
    console.log(
      `Ingested: ${backfill.filesIngested}/${backfill.filesScanned} log file(s), +${backfill.eventsAdded} events (${backfill.redactions} secret redactions)`,
    );
  });

program
  .command('watch')
  .description('Watch .itiha/ and native agent logs continuously with debounced scrubbed ingestion')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .action((opts) => {
    const handle = runWatch({ repo: opts.repo });
    const stop = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });

const board = program.command('board').description('Manage the .itiha/board/ project board');

board
  .command('list')
  .description('List materialized tasks')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('-m, --milestone <name>', 'Filter by milestone')
  .option('-s, --status <status>', 'Filter by status')
  .option('--ready', 'Show only unblocked non-human pending tasks')
  .action((opts) => {
    const tasks = runBoardList(opts);
    if (tasks.length === 0) {
      console.log('No matching tasks.');
      return;
    }
    for (const t of tasks) {
      console.log(
        `${t.task_id} [${t.status}]${t.is_ready ? ' (READY)' : ''} ${t.title} — owner:${t.owner.type} | cost:$${t.telemetry.total_cost_usd.toFixed(4)}`,
      );
    }
  });

board
  .command('create <title>')
  .description('Create a new <KEY>-<NNN> task on the board')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('-d, --description <text>', 'Task description')
  .option('-m, --milestone <name>', 'Milestone tag')
  .option('-o, --owner <type>', 'human | agent | unassigned', 'unassigned')
  .option('--type <type>', 'task | checkpoint', 'task')
  .option('--depends-on <ids>', 'Comma-separated task IDs')
  .option('--verify-cmd <cmd>', 'Optional verification command')
  .action((title, opts) => {
    const ev = runBoardCreate({
      repo: opts.repo,
      title,
      description: opts.description,
      milestone: opts.milestone,
      owner: opts.owner,
      type: opts.type,
      dependsOn: opts.dependsOn ? String(opts.dependsOn).split(',').map((s) => s.trim()).filter(Boolean) : [],
      verifyCmd: opts.verifyCmd,
    });
    console.log(`Created ${ev.task_id}: ${title}`);
  });

board
  .command('validate')
  .description('Validate board DAG for circular dependencies and missing refs')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .action((opts) => {
    const res = runBoardValidate(opts.repo);
    for (const w of res.warnings) console.log(`! ${w}`);
    for (const e of res.errors) console.error(`✗ ${e}`);
    console.log(res.valid ? '✓ Board DAG valid' : '✗ Board DAG validation failed');
    if (!res.valid) process.exitCode = 1;
  });

program
  .command('mcp')
  .description('Expose the itiha MCP v2 server (stdio by default, or Streamable HTTP)')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('-t, --transport <mode>', 'stdio | http', 'stdio')
  .option('--host <host>', 'HTTP bind host', '127.0.0.1')
  .option('-p, --port <port>', 'HTTP port', '4322')
  .option('--token <token>', 'Bearer token for HTTP mode (or "auto")')
  .action(async (opts) => {
    if (opts.transport === 'http') {
      await runMcpHttp({
        repoRoot: opts.repo,
        host: opts.host,
        port: Number.parseInt(opts.port, 10),
        token: opts.token,
      });
    } else {
      await runMcpStdio(opts.repo);
    }
  });

program
  .command('dashboard')
  .description('Show portable project history without a server')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .addOption(new Option('--format <format>').choices(['auto', 'markdown', 'json', 'html', 'png']).default('auto'))
  .option('-o, --output <file>', 'Write to a file, inferring format from its extension')
  .option('--sync', 'Refresh Git-friendly dashboard.md and snapshot.json')
  .addOption(new Option('--commit', 'Refresh and commit just the two generated summaries').conflicts('check'))
  .addOption(new Option('--check', 'Fail if the checked-in summaries are stale').conflicts(['sync', 'output']))
  .action(dashboard);

program
  .command('ui')
  .description('Serve the local React provenance dashboard or export a cloud-safe HTML snapshot')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('--host <host>', 'Bind host (use 0.0.0.0 for Codespaces/devcontainer forwarding)', '127.0.0.1')
  .option('-p, --port <port>', 'Bind port', '4321')
  .option('--token <token>', 'Bearer token (or "auto") for authenticated remote access')
  .option('--export <file>', 'Export self-contained read-only HTML snapshot instead of starting a server')
  .option('--include-sessions <mode>', 'recent | all | none (with --export)', 'recent')
  .action(async (opts) => {
    if (opts.export) {
      const res = runUiExport({
        repoRoot: opts.repo,
        outPath: opts.export,
        includeSessions: opts.includeSessions,
      });
      console.log(`Exported scrubbed snapshot to ${res.path} (${(res.bytes / 1024).toFixed(1)} KB)`);
      return;
    }
    const srv = await startUiServer({
      repoRoot: opts.repo,
      host: opts.host,
      port: Number.parseInt(opts.port, 10),
      token: opts.token,
    });
    console.log(`itiha dashboard running at ${srv.url}`);
    if (srv.token) console.log(`Bearer token: ${srv.token}`);
    const stop = async () => {
      await srv.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });

board
  .command('compact')
  .description('Archive closed milestones into .itiha/board/archive/ while preserving Git/SQLite history')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('-m, --milestone <name>', 'Compact a specific closed milestone')
  .action((opts) => {
    const rep = runBoardCompact({ repo: opts.repo, milestone: opts.milestone });
    if (rep.archivedMilestones.length === 0) {
      console.log('No closed milestones eligible for compaction.');
      return;
    }
    console.log(
      `Archived ${rep.archivedMilestones.join(', ')}: ${rep.archivedTasks} task(s), ${rep.archivedEvents} event(s) -> ${rep.archiveFiles.join(', ')} (${rep.remainingEvents} active event(s) remaining)`,
    );
  });

const ws = program.command('workspace').description('Manage ~/.itiha/workspace.json multi-repo registry');

ws.command('add [path]')
  .description('Register a local repository in the global workspace registry')
  .action((path) => {
    const entry = runWorkspaceAdd(path ?? process.cwd());
    console.log(`Registered ${entry.project_key} (${entry.name}) -> ${entry.path}`);
  });

ws.command('list')
  .description('List registered repositories')
  .action(() => {
    const reg = runWorkspaceList();
    if (reg.repos.length === 0) {
      console.log('No repositories registered. Run `itiha workspace add <path>`.');
      return;
    }
    for (const r of reg.repos) {
      console.log(`${r.project_key}\t${r.name ?? '-'}\t${r.path}`);
    }
  });

ws.command('remove <keyOrPath>')
  .description('Unregister a repository by project key or path')
  .action((keyOrPath) => {
    const removed = runWorkspaceRemove(keyOrPath);
    console.log(removed ? `Removed ${keyOrPath}` : `Not found: ${keyOrPath}`);
  });

ws.command('pulse')
  .description('Show federated Global Pulse summary across registered repositories')
  .action(() => {
    const pulse = runWorkspacePulse();
    console.log(
      `Global Pulse (${pulse.repo_count} repo(s), strategy=${pulse.strategy}): ${pulse.totals.ready} ready | ${pulse.totals.in_progress} active | ${pulse.totals.blocked} blocked | ${pulse.totals.done} done | $${pulse.totals.cost_usd.toFixed(4)}`,
    );
    for (const r of pulse.repos) {
      console.log(
        r.ok && r.state
          ? `  ${r.project_key} (${r.name}): ${r.state.counts.ready} ready, ${r.state.counts.blocked} blocked, ${r.state.counts.done} done`
          : `  ${r.project_key} (${r.name}): ERROR ${r.error}`,
      );
    }
  });

const run = program
  .command('run')
  .description('Autonomous DAG runner using isolated git worktrees, circuit breakers, and serial merge queue')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .option('--dry-run', 'Show execution plan without modifying branches or files')
  .option('--exec-cmd <cmd>', 'Agent executor command invoked inside each task worktree')
  .option('--max-tasks <n>', 'Maximum tasks to process in this run', (v) => Number.parseInt(v, 10))
  .option('--max-cost <usd>', 'Override max project cost cap in USD', (v) => Number.parseFloat(v))
  .option('--base-branch <branch>', 'Base branch to branch from and rebase onto')
  .action(async (opts) => {
    const rep = await runRunnerCommand({
      repo: opts.repo,
      dryRun: Boolean(opts.dryRun),
      execCmd: opts.execCmd,
      maxTasks: opts.maxTasks,
      maxCostUsd: opts.maxCost,
      baseBranch: opts.baseBranch,
    });
    if (opts.dryRun) {
      console.log(`Dry run plan (${rep.dryRunPlan.length} ready task(s)):`);
      for (const item of rep.dryRunPlan) {
        console.log(`  - ${item.task_id}: ${item.title}${item.verify_cmd ? ` [${item.verify_cmd}]` : ''}`);
      }
      return;
    }
    console.log(
      `Runner complete: ${rep.completed.length} merged, ${rep.blocked.length} blocked, ${rep.paused.length} paused, ${rep.waitingCheckpoints.length} awaiting checkpoint`,
    );
  });

for (const action of ['start', 'exec'] as const) {
  const cmd = run.command(action)
    .description(action === 'start' ? 'Begin recording an assigned task' : 'Record a verification command and its exit status')
    .requiredOption('--task <id>', 'Assigned task ID')
    .addOption(new Option('--agent <agent>').choices(['claude-code', 'codex', 'cursor', 'custom']));
  if (action === 'exec') {
    cmd.argument('<argv...>').option('--summary <text>').action((argv, opts) => {
      process.exitCode = recordCommand({ ...opts, repo: run.opts().repo }, argv);
    });
  } else {
    cmd.action(opts => { console.log(recordRun('start', { ...opts, repo: run.opts().repo }).run_id); });
  }
}

run.command('finish')
  .description('Record the outcome of one open run without closing its task')
  .option('--id <id>', 'Run ID (required when more than one is open)')
  .addOption(new Option('--status <status>').choices(['passed', 'failed', 'halted']).makeOptionMandatory())
  .option('--exit-code <number>', 'Actual verification exit code', Number)
  .option('--verify-cmd <name>', 'Verification command label')
  .option('--commit <sha>', 'Associated commit SHA')
  .option('--summary <text>', 'What changed')
  .action(opts => { console.log(recordRun('finish', { ...opts, repo: run.opts().repo }).run_id); });

program
  .command('revert <taskId>')
  .description('Revert the commit SHA recorded in index.jsonl for a completed task')
  .option('-r, --repo <path>', 'Target repository root', process.cwd())
  .action((taskId, opts) => {
    const res = runRevertCommand({ repo: opts.repo, taskId });
    console.log(
      `Reverted ${res.taskId}: ${res.revertedSha.slice(0, 7)} -> ${res.revertSha?.slice(0, 7)} (status reset to pending)`,
    );
  });

await program.parseAsync(process.argv);
