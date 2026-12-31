import { Command } from 'commander';
import { runInit } from './commands/init.js';
import { runDoctor } from './commands/doctor.js';
import { runIngest, runWatch } from './commands/ingest.js';
import { runBoardCreate, runBoardList, runBoardValidate } from './commands/board.js';
import { runMcpHttp, runMcpStdio } from './commands/mcp.js';
import { runUiExport, startUiServer } from './commands/ui.js';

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

await program.parseAsync(process.argv);
