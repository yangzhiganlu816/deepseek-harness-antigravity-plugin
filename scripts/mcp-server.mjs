#!/usr/bin/env node
/**
 * Zero-dependency Model Context Protocol (MCP) Stdio Server for commanding
 * local DeepSeek Harness (dsh) from Antigravity.
 *
 * Implements JSON-RPC 2.0 over newline-delimited stdio (MCP 2024-11-05 / 2025-03-26).
 */

import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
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

const SERVER_INFO = {
  name: 'deepseek-harness-commander',
  version: '0.2.1',
};

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

export const TOOLS = [
  {
    name: 'dsh_status',
    description:
      'Inspect the local DeepSeek Harness (dsh) installation: CLI path, Desktop version, bundled runtimes, $DSH_HOME, credential status, and available profiles.',
    inputSchema: {
      type: 'object',
      properties: {
        dshBin: {
          type: 'string',
          description: 'Optional explicit path to the dsh or dsh.cmd executable.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_run_task',
    description:
      'Dispatch an engineering task to DeepSeek Harness via `dsh --profile headless --json`. Supports stateful multi-turn delegation via sessionId, sandboxed permission presets, extra allowed directories, and runtime model/reasoning overrides.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: {
          type: 'string',
          description:
            'Clear, actionable task prompt for DeepSeek Harness (include target files, constraints, and verification expectations).',
        },
        cwd: {
          type: 'string',
          description: 'Absolute path to the workspace directory where DeepSeek Harness should run.',
        },
        sessionId: {
          type: 'string',
          description:
            'Optional existing DeepSeek Harness sessionId to resume for multi-turn supervision and follow-up instructions.',
        },
        permissionMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          default: 'workspace-write',
          description:
            'Sandbox permission preset. Use read-only for audits/reviews, workspace-write for coding, and danger-full-access only with explicit user approval.',
        },
        approvalPolicy: {
          type: 'string',
          enum: ['never', 'ask'],
          default: 'never',
          description:
            'Tool approval behavior inside headless execution. Use "never" for non-interactive headless runs.',
        },
        addDirs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional absolute directories granted under workspace-write mode.',
        },
        profile: {
          type: 'string',
          default: 'headless',
          description: 'DeepSeek Harness profile to boot (defaults to "headless").',
        },
        provider: {
          type: 'string',
          description: 'Optional model provider override injected via a temporary --patch overlay.',
        },
        model: {
          type: 'string',
          description: 'Optional model ID override injected via a temporary --patch overlay.',
        },
        reasoningEffort: {
          type: 'string',
          description: 'Optional reasoning effort override (e.g. "low", "medium", "high", "max").',
        },
        timeoutSeconds: {
          type: 'number',
          default: 300,
          description: 'Execution timeout in seconds (default: 300).',
        },
        dshBin: {
          type: 'string',
          description: 'Optional explicit path to dsh / dsh.cmd.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_batch_tasks',
    description:
      'Fan out multiple independent tasks to parallel DeepSeek Harness headless workers with bounded concurrency and return aggregated structured results.',
    inputSchema: {
      type: 'object',
      required: ['tasks'],
      properties: {
        tasks: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['task'],
            properties: {
              id: { type: 'string', description: 'Optional label for this subtask.' },
              task: { type: 'string', description: 'Prompt for this worker.' },
              cwd: { type: 'string', description: 'Optional per-task working directory override.' },
              sessionId: { type: 'string', description: 'Optional sessionId to resume.' },
              permissionMode: {
                type: 'string',
                enum: ['read-only', 'workspace-write', 'danger-full-access'],
              },
              addDirs: { type: 'array', items: { type: 'string' } },
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
              timeoutSeconds: { type: 'number' },
            },
            additionalProperties: false,
          },
          description: 'List of independent tasks to execute in parallel.',
        },
        cwd: {
          type: 'string',
          description: 'Default workspace directory for tasks that omit their own cwd.',
        },
        maxConcurrency: {
          type: 'number',
          default: 3,
          description: 'Maximum number of simultaneous DeepSeek Harness workers (1-8, default: 3).',
        },
        permissionMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          default: 'workspace-write',
        },
        approvalPolicy: {
          type: 'string',
          enum: ['never', 'ask'],
          default: 'never',
        },
        profile: { type: 'string', default: 'headless' },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoningEffort: { type: 'string' },
        timeoutSeconds: { type: 'number', default: 300 },
        dshBin: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_sessions',
    description:
      'List persisted DeepSeek Harness sessions under $DSH_HOME/sessions sorted by most recently updated, so Antigravity can inspect or resume prior sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          default: 20,
          description: 'Maximum number of sessions to return (1-100).',
        },
        workspaceFilter: {
          type: 'string',
          description: 'Optional case-insensitive substring to filter by workspace slug.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_plugins',
    description:
      'List installed plugins and active bundles in a DeepSeek Harness profile (e.g. "desktop", "web", "headless").',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          default: 'desktop',
          description: 'Profile name to inspect (default: "desktop").',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_manage_plugins',
    description:
      'Install ("add") or uninstall ("remove") DeepSeek Harness plugins in a target profile via `dsh plugin --profile <profile> <action> <packages...>`.',
    inputSchema: {
      type: 'object',
      required: ['action', 'packages'],
      properties: {
        profile: {
          type: 'string',
          default: 'desktop',
          description: 'Target DSH profile (default: "desktop").',
        },
        action: {
          type: 'string',
          enum: ['add', 'remove'],
          description: 'Whether to install ("add") or uninstall ("remove") the packages.',
        },
        packages: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
          description: 'List of npm package names or github: specs.',
        },
        timeoutSeconds: {
          type: 'number',
          default: 180,
        },
        dshBin: {
          type: 'string',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_start_task',
    description:
      'Start a DeepSeek Harness task asynchronously in a detached background worker and return a jobId immediately. Use this for medium/long tasks so Antigravity can monitor live streaming progress via dsh_get_task and update the UI in real time.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: { type: 'string', description: 'Actionable prompt for DeepSeek Harness.' },
        cwd: { type: 'string', description: 'Absolute path to the workspace directory.' },
        sessionId: { type: 'string', description: 'Optional existing sessionId to resume.' },
        permissionMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          default: 'workspace-write',
        },
        approvalPolicy: {
          type: 'string',
          enum: ['never', 'ask'],
          default: 'never',
        },
        addDirs: { type: 'array', items: { type: 'string' } },
        profile: { type: 'string', default: 'headless' },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoningEffort: { type: 'string' },
        timeoutSeconds: { type: 'number', default: 600 },
        dshBin: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_get_task',
    description:
      'Inspect live streaming progress, current phase/tool, recent NDJSON events, token usage, and output of an asynchronous job started by dsh_start_task.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string', description: 'Job ID returned by dsh_start_task.' },
        tailEvents: {
          type: 'number',
          default: 15,
          description: 'Number of most recent milestone events to include (0-50).',
        },
        includeFullText: {
          type: 'boolean',
          default: false,
          description: 'Include full accumulated response text even while still running.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_tasks',
    description:
      'List active and recent asynchronous DeepSeek Harness background jobs sorted by most recently updated.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', default: 20, description: 'Maximum jobs to return (1-100).' },
        statusFilter: {
          type: 'string',
          description: 'Optional filter: running | completed | failed | cancelled | timed_out.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cancel_task',
    description:
      'Cancel a running asynchronous DeepSeek Harness background job and terminate its process tree.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string', description: 'Job ID to cancel.' },
      },
      additionalProperties: false,
    },
  },
];

function formatEventMessage(evt, snapshot) {
  if (evt.type === 'session') return `DSH session ${snapshot.sessionId || ''}`.trim();
  if (evt.type === 'tool_call' || evt.type === 'tool_use') {
    return `DSH calling tool: ${evt.name || evt.tool || 'unknown'}`;
  }
  if (evt.type === 'tool_result') {
    const ok = evt.ok ?? !evt.isError;
    return `DSH tool ${evt.name || evt.tool || 'result'} ${ok ? 'ok' : 'failed'}`;
  }
  if (evt.type === 'status') {
    if (evt.phase === 'step_end') {
      return `DSH step ${evt.step ?? snapshot.steps} done (${snapshot.usage.totalTokens} tokens)`;
    }
    return `DSH ${evt.phase || 'working'} (turn ${snapshot.turns || 1}, step ${snapshot.steps || 0})`;
  }
  if (evt.type === 'final') return `DSH finished (${snapshot.reason?.kind || 'completed'})`;
  return `DSH streaming (${snapshot.text.length} chars)`;
}

export async function handleToolCall(name, args = {}, context = {}) {
  const { progressToken = null, notify = null } = context;

  switch (name) {
    case 'dsh_status':
      return inspectDshStatus(args.dshBin);
    case 'dsh_run_task': {
      let progressStep = 0;
      let lastDeltaNotifyMs = 0;
      return await runDshTask({
        ...args,
        onEvent: (evt, snapshot) => {
          if (typeof notify !== 'function') return;
          const isMilestone =
            evt.type === 'session' ||
            evt.type === 'status' ||
            evt.type === 'tool_call' ||
            evt.type === 'tool_use' ||
            evt.type === 'tool_result' ||
            evt.type === 'final';
          const now = Date.now();
          if (!isMilestone && now - lastDeltaNotifyMs < 1000) return;
          if (!isMilestone) lastDeltaNotifyMs = now;

          progressStep += 1;
          const message = formatEventMessage(evt, snapshot);
          if (progressToken !== undefined && progressToken !== null) {
            notify('notifications/progress', {
              progressToken,
              progress: progressStep,
              message,
            });
          }
          notify('notifications/message', {
            level: 'info',
            logger: SERVER_INFO.name,
            data: {
              phase: snapshot.phase,
              sessionId: snapshot.sessionId,
              turns: snapshot.turns,
              steps: snapshot.steps,
              currentTool: snapshot.currentTool,
              usage: snapshot.usage,
              message,
            },
          });
        },
      });
    }
    case 'dsh_batch_tasks':
      return await runDshBatchTasks(args.tasks, {
        ...args,
        onTaskDone: (_idx, taskResult, completedCount, total) => {
          if (typeof notify !== 'function') return;
          const message = `Batch ${completedCount}/${total}: ${taskResult.id} ${taskResult.ok ? 'succeeded' : 'failed'}`;
          if (progressToken !== undefined && progressToken !== null) {
            notify('notifications/progress', {
              progressToken,
              progress: completedCount,
              total,
              message,
            });
          }
          notify('notifications/message', {
            level: 'info',
            logger: SERVER_INFO.name,
            data: { completedCount, total, taskId: taskResult.id, ok: taskResult.ok, message },
          });
        },
      });
    case 'dsh_start_task':
      return startDshJob(args);
    case 'dsh_get_task':
      return getDshJobStatus(args);
    case 'dsh_list_tasks':
      return listDshJobs(args);
    case 'dsh_cancel_task':
      return cancelDshJob(args);
    case 'dsh_list_sessions':
      return listDshSessions({
        limit: args.limit,
        workspaceFilter: args.workspaceFilter,
      });
    case 'dsh_list_plugins':
      return listProfilePlugins(args.profile || 'desktop');
    case 'dsh_manage_plugins':
      return await manageDshPlugins(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleJsonRpcMessage(msg, options = {}) {
  const { notify = null } = options;
  if (!msg || typeof msg !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const { id, method, params } = msg;

  // Notifications carry no `id` and expect no response.
  if (id === undefined || id === null) {
    return null;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            logging: {},
          },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const progressToken = params?._meta?.progressToken ?? null;
      try {
        const result = await handleToolCall(toolName, toolArgs, {
          progressToken,
          notify,
        });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
            isError: result?.ok === false,
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ok: false, error: err instanceof Error ? err.message : String(err) },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

function startStdioServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', async (line) => {
    try {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          })}\n`
        );
        return;
      }

      const notify = (method, params) => {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      };

      const response = await handleJsonRpcMessage(parsed, { notify });
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (err) {
      process.stderr.write(
        `[deepseek-harness-commander] unhandled line error: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  });
}

// Start server only when executed directly (allows unit testing via import).
const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  startStdioServer();
}
