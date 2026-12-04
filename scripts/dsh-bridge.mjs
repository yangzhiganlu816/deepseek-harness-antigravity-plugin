#!/usr/bin/env node
/**
 * Standalone CLI bridge for commanding DeepSeek Harness (dsh) from Antigravity
 * skills, scripts, or terminal workflows.
 *
 * Usage:
 *   node scripts/dsh-bridge.mjs status
 *   node scripts/dsh-bridge.mjs run --task "..." [--cwd <dir>] [--session-id <id>]
 *                                   [--permission-mode workspace-write] [--approval-policy never]
 *                                   [--add-dir <dir>] [--profile headless]
 *                                   [--provider <p>] [--model <m>] [--reasoning-effort high]
 *                                   [--timeout 300]
 *   node scripts/dsh-bridge.mjs sessions [--limit 20] [--filter <substr>]
 *   node scripts/dsh-bridge.mjs plugins [--profile desktop]
 *   node scripts/dsh-bridge.mjs plugin-add --profile desktop <pkg1> [pkg2...]
 *   node scripts/dsh-bridge.mjs plugin-remove --profile desktop <pkg1> [pkg2...]
 */

import fs from 'node:fs';
import {
  cancelDshJob,
  getDshJobStatus,
  inspectDshStatus,
  listDshJobs,
  listDshSessions,
  listProfilePlugins,
  manageDshPlugins,
  runDshBatchTasks,
  runDshTask,
  startDshJob,
} from './dsh-core.mjs';

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        if (key === 'add-dir') {
          flags[key] = flags[key] || [];
          flags[key].push(next);
        } else {
          flags[key] = next;
        }
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function printHelp() {
  console.log(`dsh-bridge — Command DeepSeek Harness (dsh) with structured JSON output

Commands:
  status                         Inspect local DeepSeek Harness installation and profiles
  run                            Dispatch a single task to DeepSeek Harness headless mode
  start                          Start a task asynchronously in the background and return jobId
  job --job-id <id>              Check live streaming progress and recent events for a background job
  jobs                           List active and recent background jobs
  cancel --job-id <id>           Cancel a running background job
  batch --file <tasks.json>      Run multiple tasks in parallel with bounded concurrency
  sessions                       List recent DeepSeek Harness sessions under $DSH_HOME/sessions
  plugins                        List installed plugins for a profile
  plugin-add <pkgs...>           Install plugins into a DeepSeek Harness profile
  plugin-remove <pkgs...>        Remove plugins from a DeepSeek Harness profile

Options for 'run' / 'start':
  --task <text>                  Task prompt (or pass --task-file <path> / pipe via stdin)
  --task-file <path>             Read task prompt from a UTF-8 file
  --cwd <path>                   Target workspace directory (default: current directory)
  --session-id <id>              Resume an existing DeepSeek Harness session
  --permission-mode <mode>       read-only | workspace-write | danger-full-access (default: workspace-write)
  --approval-policy <policy>     never | ask (default: never)
  --add-dir <path>               Grant additional directory under workspace-write (repeatable)
  --profile <name>               Profile to run (default: headless)
  --provider <id>                Override default model provider via runtime patch
  --model <id>                   Override default model via runtime patch
  --reasoning-effort <level>     Override reasoning effort (e.g. low | medium | high | max)
  --timeout <seconds>            Timeout in seconds (default: 300)
  --dsh-bin <path>               Explicit path to dsh / dsh.cmd binary
`);
}

async function readStdinIfPiped() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    printHelp();
    process.exit(0);
  }

  const { flags, positionals } = parseArgs(rest);

  try {
    let output;
    if (command === 'status') {
      output = inspectDshStatus(flags['dsh-bin']);
    } else if (command === 'sessions') {
      output = listDshSessions({
        limit: flags.limit ? Number(flags.limit) : 20,
        workspaceFilter: flags.filter || '',
      });
    } else if (command === 'plugins') {
      output = listProfilePlugins(flags.profile || 'desktop');
    } else if (command === 'plugin-add' || command === 'plugin-remove') {
      output = await manageDshPlugins({
        profile: flags.profile || 'desktop',
        action: command === 'plugin-add' ? 'add' : 'remove',
        packages: positionals,
        dshBin: flags['dsh-bin'],
        timeoutSeconds: flags.timeout ? Number(flags.timeout) : 180,
      });
    } else if (command === 'run' || command === 'start') {
      let taskText = flags.task;
      if (!taskText && flags['task-file']) {
        taskText = fs.readFileSync(flags['task-file'], 'utf8');
      }
      if (!taskText && positionals.length > 0) {
        taskText = positionals.join(' ');
      }
      if (!taskText) {
        taskText = await readStdinIfPiped();
      }
      const taskOptions = {
        task: taskText,
        cwd: flags.cwd,
        sessionId: flags['session-id'],
        permissionMode: flags['permission-mode'] || 'workspace-write',
        approvalPolicy: flags['approval-policy'] || 'never',
        addDirs: flags['add-dir'] || [],
        profile: flags.profile || 'headless',
        provider: flags.provider,
        model: flags.model,
        reasoningEffort: flags['reasoning-effort'],
        timeoutSeconds: flags.timeout ? Number(flags.timeout) : command === 'start' ? 600 : 300,
        dshBin: flags['dsh-bin'],
      };
      output = command === 'start' ? startDshJob(taskOptions) : await runDshTask(taskOptions);
    } else if (command === 'job') {
      output = getDshJobStatus({
        jobId: flags['job-id'] || positionals[0],
        tailEvents: flags.tail ? Number(flags.tail) : 15,
        includeFullText: Boolean(flags.full),
      });
    } else if (command === 'jobs') {
      output = listDshJobs({
        limit: flags.limit ? Number(flags.limit) : 20,
        statusFilter: flags.status || '',
      });
    } else if (command === 'cancel') {
      output = cancelDshJob({
        jobId: flags['job-id'] || positionals[0],
      });
    } else if (command === 'batch') {
      if (!flags.file) {
        throw new Error('`batch` requires --file <tasks.json>');
      }
      const raw = JSON.parse(fs.readFileSync(flags.file, 'utf8'));
      const tasks = Array.isArray(raw) ? raw : raw.tasks;
      output = await runDshBatchTasks(tasks, {
        cwd: flags.cwd,
        maxConcurrency: flags.concurrency ? Number(flags.concurrency) : 3,
        permissionMode: flags['permission-mode'] || 'workspace-write',
        approvalPolicy: flags['approval-policy'] || 'never',
        profile: flags.profile || 'headless',
        provider: flags.provider,
        model: flags.model,
        reasoningEffort: flags['reasoning-effort'],
        timeoutSeconds: flags.timeout ? Number(flags.timeout) : 300,
        dshBin: flags['dsh-bin'],
      });
    } else {
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
    }

    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    if (output && output.ok === false) {
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`
    );
    process.exit(1);
  }
}

main();
