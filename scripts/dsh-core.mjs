/**
 * Core DeepSeek Harness (dsh) discovery, execution, NDJSON parsing,
 * session inspection, and plugin management engine.
 *
 * Zero external dependencies — uses only Node.js built-in modules (>= 20).
 */

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ALLOWED_PERMISSION_MODES = new Set([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);

export const ALLOWED_APPROVAL_POLICIES = new Set(['never', 'ask']);

/**
 * Return the DeepSeek Harness home directory ($DSH_HOME or ~/.dsh).
 */
export function getDshHome() {
  if (process.env.DSH_HOME && process.env.DSH_HOME.trim()) {
    return path.resolve(process.env.DSH_HOME.trim());
  }
  return path.join(os.homedir(), '.dsh');
}

/**
 * Return the directory used to persist async job logs and status snapshots.
 */
export function getJobsRoot(explicitRoot) {
  if (explicitRoot && String(explicitRoot).trim()) {
    return path.resolve(String(explicitRoot).trim());
  }
  if (process.env.DSH_COMMANDER_JOBS_DIR && process.env.DSH_COMMANDER_JOBS_DIR.trim()) {
    return path.resolve(process.env.DSH_COMMANDER_JOBS_DIR.trim());
  }
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return path.join(path.resolve(process.env.PLUGIN_DATA.trim()), 'jobs');
  }
  return path.join(getDshHome(), 'commander-jobs');
}

/**
 * Atomically write JSON via temp file + rename to prevent partial reads.
 * Retries transient Windows EPERM/EBUSY lock errors when a reader inspects the file concurrently.
 */
export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) {
        break;
      }
      // Short synchronous backoff using Atomics.wait
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
    }
  }

  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  if (lastErr && process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes(lastErr?.code)) {
    fs.writeFileSync(filePath, serialized, 'utf8');
    return;
  }
  throw lastErr;
}

export function validateProfileName(profile) {
  const clean = String(profile || '').trim();
  if (!clean || !/^[a-zA-Z0-9._-]+$/.test(clean) || clean === '.' || clean === '..') {
    throw new Error(`Invalid profile name: "${profile}"`);
  }
  return clean;
}

export function validatePackageSpec(pkg) {
  const clean = String(pkg || '').trim();
  if (!clean || clean.startsWith('-') || /[\s\r\n\0]/.test(clean)) {
    throw new Error(`Invalid package specifier: "${pkg}"`);
  }
  return clean;
}

function isExistingFile(p) {
  try {
    return Boolean(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExistingDir(p) {
  try {
    return Boolean(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findExecutableOnPath(names) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExistingFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function findDshViaWindowsRegistry() {
  if (process.platform !== 'win32') return null;
  try {
    const res = spawnSync(
      'reg',
      ['query', 'HKCU\\Software\\DeepSeekHarness\\Command', '/v', 'Directory'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true }
    );
    if (res.status === 0 && res.stdout) {
      const match = res.stdout.match(/Directory\s+REG_\w+\s+(.+)/i);
      if (match && match[1]) {
        const dir = match[1].trim();
        const cmd = path.join(dir, 'dsh.cmd');
        if (isExistingFile(cmd)) return cmd;
      }
    }
  } catch {
    // Ignore registry read failures
  }
  return null;
}

function findDshViaWindowsShortcut() {
  if (process.platform !== 'win32') return null;
  const shortcuts = [
    path.join(os.homedir(), 'Desktop', 'DeepSeek Harness.lnk'),
    path.join(
      process.env.APPDATA || '',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'DeepSeek Harness.lnk'
    ),
  ];
  for (const lnk of shortcuts) {
    if (!isExistingFile(lnk)) continue;
    try {
      const psScript = `$sh = New-Object -ComObject WScript.Shell; ($sh.CreateShortcut('${lnk.replace(/'/g, "''")}')).TargetPath`;
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { encoding: 'utf8', timeout: 4000, windowsHide: true }
      );
      const targetExe = (res.stdout || '').trim();
      if (targetExe) {
        const installDir = path.dirname(targetExe);
        const cmd = path.join(installDir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
        if (isExistingFile(cmd)) return cmd;
      }
    } catch {
      // Ignore shortcut lookup failures
    }
  }
  return null;
}

/**
 * Locate the local DeepSeek Harness CLI executable across Windows, macOS, and Linux.
 */
export function resolveDshBinary(explicitBin) {
  if (explicitBin && isExistingFile(explicitBin)) {
    return { bin: path.resolve(explicitBin), source: 'explicit' };
  }
  if (process.env.DSH_BIN && isExistingFile(process.env.DSH_BIN)) {
    return { bin: path.resolve(process.env.DSH_BIN), source: 'env:DSH_BIN' };
  }

  const pathNames = process.platform === 'win32' ? ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh'] : ['dsh'];
  const onPath = findExecutableOnPath(pathNames);
  if (onPath) {
    return { bin: onPath, source: 'PATH' };
  }

  if (process.platform === 'win32') {
    const fromReg = findDshViaWindowsRegistry();
    if (fromReg) return { bin: fromReg, source: 'windows-registry' };

    const fromLnk = findDshViaWindowsShortcut();
    if (fromLnk) return { bin: fromLnk, source: 'windows-shortcut' };

    const winCandidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'dsh-desktop', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd',
      'D:\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd',
      'C:\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd',
    ];
    for (const candidate of winCandidates) {
      if (isExistingFile(candidate)) {
        return { bin: candidate, source: 'well-known-path' };
      }
    }
  } else if (process.platform === 'darwin') {
    const macCandidates = [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
      '/usr/local/bin/dsh',
      '/opt/homebrew/bin/dsh',
      path.join(os.homedir(), '.local', 'bin', 'dsh'),
    ];
    for (const candidate of macCandidates) {
      if (isExistingFile(candidate)) {
        return { bin: candidate, source: 'well-known-path' };
      }
    }
  } else {
    const linuxCandidates = [
      '/usr/local/bin/dsh',
      '/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh',
      path.join(os.homedir(), '.local', 'bin', 'dsh'),
    ];
    for (const candidate of linuxCandidates) {
      if (isExistingFile(candidate)) {
        return { bin: candidate, source: 'well-known-path' };
      }
    }
  }

  return null;
}

/**
 * Quote a scalar value safely for YAML.
 */
function yamlQuote(value) {
  return JSON.stringify(String(value));
}

/**
 * Build a temporary Cordis patch YAML overlay when model/provider/reasoningEffort overrides are requested.
 */
export function buildOverridePatchYaml({ provider, model, reasoningEffort } = {}) {
  const entries = [];
  if (provider || model || reasoningEffort) {
    const configLines = [];
    if (provider) configLines.push(`    provider: ${yamlQuote(provider)}`);
    if (model) configLines.push(`    model: ${yamlQuote(model)}`);
    if (reasoningEffort) configLines.push(`    reasoningEffort: ${yamlQuote(reasoningEffort)}`);
    entries.push(
      [
        '- id: agent-default-model',
        '  name: "@deepseek-ai/dsh-agent-default-model"',
        '  config:',
        ...configLines,
      ].join('\n')
    );
  }
  return entries.length > 0 ? `${entries.join('\n')}\n` : null;
}

/**
 * Build CLI arguments for `dsh --profile <profile> ...`.
 */
export function buildDshRunArgs(options = {}) {
  const profile = validateProfileName(options.profile || 'headless');
  const args = ['--profile', profile];

  if (options.patchPath) {
    args.push('--patch', options.patchPath);
  }
  if (options.json !== false) {
    args.push('--json');
  }
  if (options.sessionId) {
    args.push('--session-id', options.sessionId);
  }
  if (options.permissionMode) {
    if (!ALLOWED_PERMISSION_MODES.has(options.permissionMode)) {
      throw new Error(
        `Invalid permissionMode "${options.permissionMode}". Expected one of: ${[...ALLOWED_PERMISSION_MODES].join(', ')}`
      );
    }
    args.push('--permission-mode', options.permissionMode);
  }
  if (options.approvalPolicy) {
    if (!ALLOWED_APPROVAL_POLICIES.has(options.approvalPolicy)) {
      throw new Error(
        `Invalid approvalPolicy "${options.approvalPolicy}". Expected one of: ${[...ALLOWED_APPROVAL_POLICIES].join(', ')}`
      );
    }
    args.push('--approval-policy', options.approvalPolicy);
  }
  if (Array.isArray(options.addDirs)) {
    for (const dir of options.addDirs) {
      if (dir && String(dir).trim()) {
        args.push('--add-dir', path.resolve(String(dir).trim()));
      }
    }
  }

  // Pass task via stdin ("-") so arbitrary multiline prompts, quotes, and special characters never break cmd.exe/shell parsing.
  args.push('-');
  return args;
}

/**
 * Create an incremental NDJSON event-stream tracker for `dsh --profile headless --json`.
 * Processes incoming stdout chunks line-by-line in real time and invokes `onEvent(evt, snapshot)`.
 */
export function createDshStreamTracker({ onEvent, onRawLine, maxRecentEvents = 25 } = {}) {
  let buffer = '';
  const events = [];
  const textChunks = [];
  const thinkingChunks = [];
  const toolCalls = [];
  const nonJsonLines = [];
  const recentEvents = [];
  let sessionId = null;
  let sessionCwd = null;
  let finalText = null;
  let finalReason = null;
  let phase = 'initializing';
  let currentTool = null;
  let turns = 0;
  let steps = 0;
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };

  function recordMilestone(type, eventPhase, summary) {
    recentEvents.push({
      at: new Date().toISOString(),
      type,
      phase: eventPhase || type,
      summary,
    });
    if (recentEvents.length > maxRecentEvents) {
      recentEvents.shift();
    }
  }

  function getSnapshot() {
    const combinedText = finalText !== null ? finalText : textChunks.join('');
    const combinedThinking = thinkingChunks.join('');
    return {
      sessionId,
      cwd: sessionCwd,
      phase,
      currentTool,
      text: combinedText,
      thinkingLength: combinedThinking.length,
      thinkingPreview: combinedThinking ? combinedThinking.slice(0, 500) : '',
      turns,
      steps,
      toolCalls,
      recentEvents: [...recentEvents],
      usage: { ...usage },
      reason: finalReason,
      eventCount: events.length,
      nonJsonLines,
    };
  }

  function processLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return;
    if (typeof onRawLine === 'function') {
      try {
        onRawLine(line);
      } catch {
        // ignore observer errors
      }
    }

    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      nonJsonLines.push(line);
      return;
    }
    events.push(evt);

    switch (evt.type) {
      case 'session':
        phase = 'session';
        if (evt.sessionId) sessionId = evt.sessionId;
        if (evt.cwd) sessionCwd = evt.cwd;
        recordMilestone('session', 'session', `Session started (${sessionId || 'pending'})`);
        break;
      case 'text':
      case 'delta':
        phase = 'text';
        if (typeof evt.text === 'string') textChunks.push(evt.text);
        break;
      case 'thinking':
      case 'reasoning':
        phase = 'thinking';
        if (typeof evt.text === 'string' && evt.text.length > 0) {
          thinkingChunks.push(evt.text);
        }
        break;
      case 'tool_call':
      case 'tool_use': {
        phase = 'tool_call';
        const toolName = evt.name || evt.tool || 'unknown';
        currentTool = toolName;
        toolCalls.push({
          id: evt.id || evt.callId || null,
          name: toolName,
          input: evt.input ?? evt.args ?? evt.arguments ?? null,
        });
        recordMilestone('tool_call', 'tool_call', `Calling tool: ${toolName}`);
        break;
      }
      case 'tool_result': {
        phase = 'tool_result';
        const toolName = evt.name || evt.tool || currentTool || 'tool_result';
        const ok = evt.ok ?? !evt.isError;
        currentTool = null;
        toolCalls.push({
          id: evt.id || evt.callId || null,
          name: toolName,
          isResult: true,
          ok,
          preview:
            typeof evt.output === 'string'
              ? evt.output.slice(0, 400)
              : typeof evt.text === 'string'
                ? evt.text.slice(0, 400)
                : null,
        });
        recordMilestone('tool_result', 'tool_result', `Tool ${toolName} ${ok ? 'succeeded' : 'failed'}`);
        break;
      }
      case 'status':
        if (evt.phase) phase = evt.phase;
        if (evt.phase === 'turn_start' && typeof evt.turn === 'number') {
          turns = Math.max(turns, evt.turn);
          recordMilestone('status', 'turn_start', `Turn ${evt.turn} started`);
        } else if (evt.phase === 'step_start' && typeof evt.step === 'number') {
          steps += 1;
          recordMilestone('status', 'step_start', `Turn ${turns || 1} step ${evt.step} started`);
        } else if (evt.phase === 'step_end' && evt.usage && typeof evt.usage === 'object') {
          usage.inputTokens += Number(evt.usage.inputTokens || 0);
          usage.outputTokens += Number(evt.usage.outputTokens || 0);
          usage.cacheReadTokens += Number(evt.usage.cacheReadTokens || 0);
          usage.cacheWriteTokens += Number(evt.usage.cacheWriteTokens || 0);
          usage.totalTokens += Number(evt.usage.totalTokens || 0);
          recordMilestone(
            'status',
            'step_end',
            `Step ${evt.step ?? steps} ended (${usage.totalTokens} total tokens)`
          );
        } else if (evt.phase === 'turn_end' && evt.reason) {
          finalReason = evt.reason;
          currentTool = null;
          recordMilestone('status', 'turn_end', `Turn ended (${evt.reason.kind || 'done'})`);
        }
        break;
      case 'final':
        phase = 'final';
        currentTool = null;
        if (evt.sessionId) sessionId = evt.sessionId;
        if (typeof evt.text === 'string') finalText = evt.text;
        if (evt.reason) finalReason = evt.reason;
        recordMilestone(
          'final',
          'final',
          finalReason?.kind === 'error'
            ? `Error: ${finalReason?.error?.message || 'failed'}`
            : `Completed (${finalReason?.kind || 'done'})`
        );
        break;
      default:
        break;
    }

    if (typeof onEvent === 'function') {
      try {
        onEvent(evt, getSnapshot());
      } catch {
        // ignore callback errors
      }
    }
  }

  return {
    pushChunk(chunk) {
      buffer += String(chunk || '');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    },
    flush() {
      if (buffer.trim()) {
        processLine(buffer);
      }
      buffer = '';
      return getSnapshot();
    },
    getSnapshot,
  };
}

/**
 * Parse newline-delimited JSON events emitted by `dsh --profile headless --json`.
 */
export function parseDshNdjson(rawStdout) {
  const tracker = createDshStreamTracker();
  tracker.pushChunk(rawStdout);
  return tracker.flush();
}

/**
 * Quote an argument safely for Windows `cmd.exe /d /s /c "..."` with `windowsVerbatimArguments: true`.
 */
function quoteWinCmdArg(arg) {
  const str = String(arg);
  if (/[\r\n\0]/.test(str)) {
    throw new Error('Arguments passed to Windows batch launcher cannot contain newlines or NUL bytes.');
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Spawn `dsh` cleanly on Windows (.cmd/.bat requires cmd.exe with verbatim outer quotes so spaces
 * in both the binary path and arguments are preserved) and POSIX.
 */
function spawnDsh(binPath, args, spawnOptions = {}) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
    const cmdLine = `"${[binPath, ...args].map(quoteWinCmdArg).join(' ')}"`;
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
      ...spawnOptions,
      windowsVerbatimArguments: true,
      windowsHide: true,
    });
  }
  return spawn(binPath, args, {
    ...spawnOptions,
    windowsHide: true,
  });
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 4000,
      });
      return;
    } catch {
      // fall back to process.kill
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ignore
  }
}

/**
 * Execute a task in DeepSeek Harness headless mode and return structured JSON results.
 * Supports optional `onEvent(evt, snapshot)`, `onRawLine(line)`, and `onStderrChunk(chunk)` hooks.
 */
export async function runDshTask(options = {}) {
  const {
    task,
    cwd,
    sessionId,
    permissionMode = 'workspace-write',
    approvalPolicy = 'never',
    addDirs = [],
    profile = 'headless',
    provider,
    model,
    reasoningEffort,
    timeoutSeconds = 300,
    dshBin,
    onEvent,
    onRawLine,
    onStderrChunk,
  } = options;

  if (!task || !String(task).trim()) {
    throw new Error('`task` is required and cannot be empty.');
  }

  const resolved = resolveDshBinary(dshBin);
  if (!resolved) {
    throw new Error(
      'Could not locate DeepSeek Harness CLI (`dsh` / `dsh.cmd`). Install DeepSeek Harness or set the DSH_BIN environment variable.'
    );
  }

  const workDir = cwd ? path.resolve(cwd) : process.cwd();
  if (!isExistingDir(workDir)) {
    throw new Error(`Working directory does not exist: ${workDir}`);
  }

  let tempPatchPath = null;
  const patchYaml = buildOverridePatchYaml({ provider, model, reasoningEffort });
  if (patchYaml) {
    tempPatchPath = path.join(
      os.tmpdir(),
      `dsh-commander-patch-${crypto.randomBytes(6).toString('hex')}.yml`
    );
    fs.writeFileSync(tempPatchPath, patchYaml, 'utf8');
  }

  const args = buildDshRunArgs({
    profile,
    patchPath: tempPatchPath,
    json: true,
    sessionId,
    permissionMode,
    approvalPolicy,
    addDirs,
  });

  const startedAt = Date.now();
  const timeoutMs = Math.max(5, Number(timeoutSeconds || 300)) * 1000;
  const tracker = createDshStreamTracker({ onEvent, onRawLine });

  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawnDsh(resolved.bin, args, {
        cwd: workDir,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
      }, timeoutMs);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        tracker.pushChunk(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
        if (typeof onStderrChunk === 'function') {
          try {
            onStderrChunk(chunk);
          } catch {
            // ignore
          }
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stderr, timedOut });
      });

      // Write prompt to stdin and close stdin cleanly
      child.stdin.write(String(task), 'utf8');
      child.stdin.end();
    });

    const durationMs = Date.now() - startedAt;
    const parsed = tracker.flush();
    const ok =
      !result.timedOut &&
      result.code === 0 &&
      parsed.reason?.kind !== 'error' &&
      (parsed.reason?.kind === 'completed' || Boolean(parsed.text));

    return {
      ok,
      timedOut: result.timedOut,
      exitCode: result.code,
      signal: result.signal,
      durationMs,
      dshBin: resolved.bin,
      profile,
      permissionMode,
      approvalPolicy,
      sessionId: parsed.sessionId || sessionId || null,
      cwd: parsed.cwd || workDir,
      text: parsed.text,
      thinkingLength: parsed.thinkingLength,
      thinkingPreview: parsed.thinkingPreview,
      turns: parsed.turns,
      steps: parsed.steps,
      toolCalls: parsed.toolCalls,
      recentEvents: parsed.recentEvents,
      usage: parsed.usage,
      reason: parsed.reason,
      diagnostics: result.stderr.trim().slice(0, 4000),
    };
  } finally {
    if (tempPatchPath) {
      try {
        fs.unlinkSync(tempPatchPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

/**
 * Run multiple independent DeepSeek Harness tasks concurrently with bounded parallelism.
 */
export async function runDshBatchTasks(tasks, options = {}) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error('`tasks` must be a non-empty array.');
  }
  const maxConcurrency = Math.max(1, Math.min(8, Number(options.maxConcurrency || 3)));
  const results = new Array(tasks.length);
  let nextIndex = 0;
  let completedCount = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= tasks.length) break;
      const item = tasks[idx];
      const merged = {
        cwd: options.cwd,
        permissionMode: options.permissionMode || 'workspace-write',
        approvalPolicy: options.approvalPolicy || 'never',
        profile: options.profile || 'headless',
        provider: options.provider,
        model: options.model,
        reasoningEffort: options.reasoningEffort,
        timeoutSeconds: options.timeoutSeconds || 300,
        dshBin: options.dshBin,
        ...item,
      };
      try {
        const res = await runDshTask(merged);
        results[idx] = { id: item.id || `task-${idx + 1}`, ...res };
      } catch (err) {
        results[idx] = {
          id: item.id || `task-${idx + 1}`,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      completedCount += 1;
      if (typeof options.onTaskDone === 'function') {
        try {
          options.onTaskDone(idx, results[idx], completedCount, tasks.length);
        } catch {
          // ignore callback errors
        }
      }
    }
  }

  const workerCount = Math.min(maxConcurrency, tasks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const succeeded = results.filter((r) => r.ok).length;
  return {
    ok: succeeded === results.length,
    total: results.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

/**
 * Read installed plugins from a specific DeepSeek Harness profile's package.json.
 */
export function listProfilePlugins(profile = 'desktop', dshHome = getDshHome()) {
  const safeProfile = validateProfileName(profile);
  const profileDir = path.join(dshHome, 'profiles', safeProfile);
  const pkgPath = path.join(profileDir, 'package.json');
  if (!isExistingFile(pkgPath)) {
    return {
      profile: safeProfile,
      exists: false,
      profileDir,
      dependencies: {},
      bundles: [],
    };
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return {
    profile: safeProfile,
    exists: true,
    profileDir,
    dependencies: pkg.dependencies || {},
    bundles: pkg.dsh?.profile?.bundles || [],
  };
}

/**
 * Inspect local DeepSeek Harness installation, version, profiles, and plugins.
 */
export function inspectDshStatus(explicitBin) {
  const resolved = resolveDshBinary(explicitBin);
  const dshHome = getDshHome();
  const profilesDir = path.join(dshHome, 'profiles');

  let desktopVersion = null;
  let runtimeInfo = null;
  if (resolved) {
    // Check sibling primary-runtime/runtime.json relative to cli/bin/dsh(.cmd)
    const runtimeJsonPath = path.resolve(
      path.dirname(resolved.bin),
      '..',
      '..',
      'primary-runtime',
      'runtime.json'
    );
    if (isExistingFile(runtimeJsonPath)) {
      try {
        runtimeInfo = JSON.parse(fs.readFileSync(runtimeJsonPath, 'utf8'));
        desktopVersion = runtimeInfo.desktopVersion || null;
      } catch {
        // ignore
      }
    }
  }

  const profiles = [];
  if (isExistingDir(profilesDir)) {
    for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const info = listProfilePlugins(entry.name, dshHome);
      profiles.push({
        name: entry.name,
        pluginCount: Object.keys(info.dependencies).length,
        bundleCount: info.bundles.length,
      });
    }
  }

  return {
    installed: Boolean(resolved),
    dshBin: resolved?.bin || null,
    discoverySource: resolved?.source || null,
    desktopVersion,
    runtime: runtimeInfo
      ? {
          node: runtimeInfo.node || null,
          pnpm: runtimeInfo.pnpm || null,
          python: runtimeInfo.python || null,
        }
      : null,
    dshHome,
    dshHomeExists: isExistingDir(dshHome),
    hasCredentialsFile: isExistingFile(path.join(dshHome, '.credentials.yaml')),
    profiles,
  };
}

/**
 * List recent DeepSeek Harness sessions stored under $DSH_HOME/sessions.
 */
export function listDshSessions({ limit = 20, workspaceFilter = '', dshHome = getDshHome() } = {}) {
  const sessionsRoot = path.join(dshHome, 'sessions');
  if (!isExistingDir(sessionsRoot)) {
    return { sessionsRoot, total: 0, sessions: [] };
  }

  const filterLower = String(workspaceFilter || '').toLowerCase();
  const items = [];

  for (const wsEntry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!wsEntry.isDirectory()) continue;
    if (filterLower && !wsEntry.name.toLowerCase().includes(filterLower)) continue;
    const wsPath = path.join(sessionsRoot, wsEntry.name);
    for (const sessEntry of fs.readdirSync(wsPath, { withFileTypes: true })) {
      if (!sessEntry.isDirectory()) continue;
      const sessPath = path.join(wsPath, sessEntry.name);
      try {
        const stat = fs.statSync(sessPath);
        const files = fs.readdirSync(sessPath);
        let latestMtimeMs = stat.mtimeMs;
        let sizeBytes = 0;
        for (const f of files) {
          try {
            const fst = fs.statSync(path.join(sessPath, f));
            if (fst.mtimeMs > latestMtimeMs) latestMtimeMs = fst.mtimeMs;
            sizeBytes += fst.size;
          } catch {
            // ignore
          }
        }
        items.push({
          sessionId: sessEntry.name,
          workspaceSlug: wsEntry.name,
          updatedAt: new Date(latestMtimeMs).toISOString(),
          updatedAtMs: latestMtimeMs,
          sizeBytes,
          files,
        });
      } catch {
        // ignore
      }
    }
  }

  items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const clampedLimit = Math.max(1, Math.min(100, Number(limit || 20)));
  return {
    sessionsRoot,
    total: items.length,
    sessions: items.slice(0, clampedLimit).map(({ updatedAtMs, ...rest }) => rest),
  };
}

/**
 * Install or remove plugins in a DeepSeek Harness profile via `dsh plugin --profile <profile> <action> <packages...>`.
 */
export async function manageDshPlugins({
  profile = 'desktop',
  action,
  packages = [],
  dshBin,
  timeoutSeconds = 180,
} = {}) {
  const safeProfile = validateProfileName(profile);
  if (!['add', 'remove'].includes(action)) {
    throw new Error('`action` must be "add" or "remove".');
  }
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('`packages` must be a non-empty array of package names or specs.');
  }
  const safePackages = packages.map(validatePackageSpec);
  const resolved = resolveDshBinary(dshBin);
  if (!resolved) {
    throw new Error('Could not locate DeepSeek Harness CLI (`dsh` / `dsh.cmd`).');
  }

  const args = ['plugin', '--profile', safeProfile, action, ...safePackages];
  const startedAt = Date.now();
  const timeoutMs = Math.max(10, Number(timeoutSeconds || 180)) * 1000;

  const res = await new Promise((resolve, reject) => {
    const child = spawnDsh(resolved.bin, args, {
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });

  return {
    ok: !res.timedOut && res.code === 0,
    exitCode: res.code,
    timedOut: res.timedOut,
    durationMs: Date.now() - startedAt,
    profile,
    action,
    packages,
    stdout: res.stdout.trim().slice(0, 6000),
    stderr: res.stderr.trim().slice(0, 4000),
  };
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function validateJobId(jobId) {
  const clean = String(jobId || '').trim();
  if (!clean || !/^[a-zA-Z0-9._-]+$/.test(clean)) {
    throw new Error(`Invalid jobId: "${jobId}"`);
  }
  return clean;
}

/**
 * Start a DeepSeek Harness task asynchronously in a detached background worker.
 * Returns immediately with a `jobId` and paths to live `status.json` / `events.ndjson`.
 */
export function startDshJob(options = {}) {
  const {
    task,
    cwd,
    sessionId,
    permissionMode = 'workspace-write',
    approvalPolicy = 'never',
    addDirs = [],
    profile = 'headless',
    provider,
    model,
    reasoningEffort,
    timeoutSeconds = 600,
    dshBin,
    jobsRoot,
  } = options;

  if (!task || !String(task).trim()) {
    throw new Error('`task` is required and cannot be empty.');
  }
  if (!ALLOWED_PERMISSION_MODES.has(permissionMode)) {
    throw new Error(
      `Invalid permissionMode "${permissionMode}". Expected one of: ${[...ALLOWED_PERMISSION_MODES].join(', ')}`
    );
  }
  if (!ALLOWED_APPROVAL_POLICIES.has(approvalPolicy)) {
    throw new Error(
      `Invalid approvalPolicy "${approvalPolicy}". Expected one of: ${[...ALLOWED_APPROVAL_POLICIES].join(', ')}`
    );
  }

  const safeProfile = validateProfileName(profile);
  const resolved = resolveDshBinary(dshBin);
  if (!resolved) {
    throw new Error(
      'Could not locate DeepSeek Harness CLI (`dsh` / `dsh.cmd`). Install DeepSeek Harness or set the DSH_BIN environment variable.'
    );
  }

  const workDir = cwd ? path.resolve(cwd) : process.cwd();
  if (!isExistingDir(workDir)) {
    throw new Error(`Working directory does not exist: ${workDir}`);
  }

  const root = getJobsRoot(jobsRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const jobId = `job-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
  const jobDir = path.join(root, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const startedAt = new Date().toISOString();
  const requestPayload = {
    jobId,
    startedAt,
    task: String(task),
    cwd: workDir,
    sessionId: sessionId || null,
    permissionMode,
    approvalPolicy,
    addDirs,
    profile: safeProfile,
    provider: provider || null,
    model: model || null,
    reasoningEffort: reasoningEffort || null,
    timeoutSeconds: Number(timeoutSeconds || 600),
    dshBin: resolved.bin,
  };

  const requestPath = path.join(jobDir, 'request.json');
  const statusPath = path.join(jobDir, 'status.json');
  const eventsPath = path.join(jobDir, 'events.ndjson');
  const stderrPath = path.join(jobDir, 'stderr.log');
  const pidPath = path.join(jobDir, 'pid');

  writeJsonAtomic(requestPath, requestPayload);
  writeJsonAtomic(statusPath, {
    jobId,
    status: 'starting',
    phase: 'queued',
    startedAt,
    updatedAt: startedAt,
    cwd: workDir,
    profile: safeProfile,
    permissionMode,
    sessionId: sessionId || null,
    turns: 0,
    steps: 0,
    currentTool: null,
    toolCallsCount: 0,
    recentEvents: [],
    textPreview: '',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
  });
  fs.writeFileSync(eventsPath, '', 'utf8');
  fs.writeFileSync(stderrPath, '', 'utf8');

  const workerPath = path.join(__dirname, 'dsh-job-worker.mjs');
  const workerEnv = { ...process.env };
  // Preserve Electron-as-Node mode when launched via agy-node or Electron binaries.
  if (/(antigravity|deepseek harness)\.exe$/i.test(process.execPath)) {
    workerEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  const child = spawn(process.execPath, [workerPath, jobDir], {
    cwd: workDir,
    env: workerEnv,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  if (child.pid) {
    fs.writeFileSync(pidPath, String(child.pid), 'utf8');
  }
  child.unref();

  return {
    ok: true,
    jobId,
    status: 'running',
    pid: child.pid,
    startedAt,
    cwd: workDir,
    profile: safeProfile,
    permissionMode,
    jobDir,
    statusFile: statusPath,
    eventsFile: eventsPath,
  };
}

function readJobPid(jobDir, statusData) {
  if (statusData?.pid && Number.isInteger(statusData.pid)) return statusData.pid;
  const pidPath = path.join(jobDir, 'pid');
  if (isExistingFile(pidPath)) {
    const parsed = Number(fs.readFileSync(pidPath, 'utf8').trim());
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Inspect live progress and recent streaming events for an asynchronous DeepSeek Harness job.
 */
export function getDshJobStatus({
  jobId,
  jobsRoot,
  tailEvents = 15,
  includeFullText = false,
} = {}) {
  const cleanId = validateJobId(jobId);
  const root = getJobsRoot(jobsRoot);
  const jobDir = path.join(root, cleanId);
  const statusPath = path.join(jobDir, 'status.json');
  const eventsPath = path.join(jobDir, 'events.ndjson');
  const outputPath = path.join(jobDir, 'output.txt');

  if (!isExistingFile(statusPath)) {
    return {
      ok: false,
      jobId: cleanId,
      error: `Job "${cleanId}" not found under ${root}`,
    };
  }

  const statusData = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  const pid = readJobPid(jobDir, statusData);

  // Detect unexpected worker termination after startup grace period.
  if (
    (statusData.status === 'running' || statusData.status === 'starting') &&
    pid &&
    !isPidAlive(pid) &&
    Date.now() - Date.parse(statusData.startedAt || 0) > 2500
  ) {
    statusData.status = 'exited_unexpectedly';
    statusData.ok = false;
    statusData.currentTool = null;
    writeJsonAtomic(statusPath, statusData);
  }

  const clampedTail = Math.max(0, Math.min(50, Number(tailEvents ?? 15)));
  const recentEvents = Array.isArray(statusData.recentEvents)
    ? statusData.recentEvents.slice(-clampedTail)
    : [];

  const elapsedMs = statusData.durationMs
    ? statusData.durationMs
    : statusData.startedAt
      ? Math.max(0, Date.now() - Date.parse(statusData.startedAt))
      : 0;

  const isTerminal = ['completed', 'failed', 'timed_out', 'cancelled', 'exited_unexpectedly'].includes(
    statusData.status
  );

  const ok =
    statusData.status === 'completed'
      ? Boolean(statusData.ok)
      : statusData.status === 'running' || statusData.status === 'starting';

  const response = {
    ok,
    jobId: cleanId,
    status: statusData.status,
    isTerminal,
    phase: statusData.phase || null,
    pid,
    elapsedMs,
    startedAt: statusData.startedAt || null,
    updatedAt: statusData.updatedAt || null,
    finishedAt: statusData.finishedAt || null,
    sessionId: statusData.sessionId || null,
    cwd: statusData.cwd || null,
    turns: statusData.turns || 0,
    steps: statusData.steps || 0,
    currentTool: statusData.currentTool || null,
    toolCallsCount: statusData.toolCallsCount || 0,
    recentEvents,
    textPreview: statusData.textPreview || '',
    usage: statusData.usage || null,
    statusFile: statusPath,
    eventsFile: eventsPath,
  };

  if (isTerminal || includeFullText) {
    if (typeof statusData.text === 'string') {
      response.text = statusData.text;
    } else if (includeFullText && isExistingFile(outputPath)) {
      response.text = fs.readFileSync(outputPath, 'utf8');
    }
    if (Array.isArray(statusData.toolCalls)) {
      response.toolCalls = statusData.toolCalls;
    }
    if (statusData.diagnostics) {
      response.diagnostics = statusData.diagnostics;
    }
    if (statusData.error) {
      response.error = statusData.error;
    }
    if (statusData.reason) {
      response.reason = statusData.reason;
    }
  }

  return response;
}

/**
 * List active and recent asynchronous DeepSeek Harness jobs.
 */
export function listDshJobs({ limit = 20, statusFilter = '', jobsRoot } = {}) {
  const root = getJobsRoot(jobsRoot);
  if (!isExistingDir(root)) {
    return { jobsRoot: root, total: 0, jobs: [] };
  }

  const filterLower = String(statusFilter || '').trim().toLowerCase();
  const items = [];

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const statusPath = path.join(root, entry.name, 'status.json');
    if (!isExistingFile(statusPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
      if (filterLower && String(data.status || '').toLowerCase() !== filterLower) continue;
      items.push({
        jobId: data.jobId || entry.name,
        status: data.status || 'unknown',
        phase: data.phase || null,
        sessionId: data.sessionId || null,
        cwd: data.cwd || null,
        turns: data.turns || 0,
        steps: data.steps || 0,
        currentTool: data.currentTool || null,
        startedAt: data.startedAt || null,
        updatedAt: data.updatedAt || null,
        totalTokens: data.usage?.totalTokens || 0,
      });
    } catch {
      // ignore corrupted status files
    }
  }

  items.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
  const clampedLimit = Math.max(1, Math.min(100, Number(limit || 20)));
  return {
    jobsRoot: root,
    total: items.length,
    jobs: items.slice(0, clampedLimit),
  };
}

/**
 * Cancel a running asynchronous DeepSeek Harness job and terminate its process tree.
 */
export function cancelDshJob({ jobId, jobsRoot } = {}) {
  const cleanId = validateJobId(jobId);
  const root = getJobsRoot(jobsRoot);
  const jobDir = path.join(root, cleanId);
  const statusPath = path.join(jobDir, 'status.json');
  if (!isExistingFile(statusPath)) {
    return {
      ok: false,
      jobId: cleanId,
      error: `Job "${cleanId}" not found under ${root}`,
    };
  }

  const statusData = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  const wasRunning = statusData.status === 'running' || statusData.status === 'starting';
  const pid = readJobPid(jobDir, statusData);

  if (wasRunning && pid) {
    killProcessTree(pid);
  }

  const updated = {
    ...statusData,
    status: wasRunning ? 'cancelled' : statusData.status,
    phase: wasRunning ? 'cancelled' : statusData.phase,
    ok: false,
    currentTool: null,
    finishedAt: statusData.finishedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(statusPath, updated);

  return {
    ok: true,
    jobId: cleanId,
    cancelled: wasRunning,
    status: updated.status,
    sessionId: updated.sessionId || null,
  };
}
