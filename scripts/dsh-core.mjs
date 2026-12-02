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
  const profile = options.profile || 'headless';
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
 * Parse newline-delimited JSON events emitted by `dsh --profile headless --json`.
 */
export function parseDshNdjson(rawStdout) {
  const lines = String(rawStdout || '').split(/\r?\n/);
  const events = [];
  const textChunks = [];
  const thinkingChunks = [];
  const toolCalls = [];
  const nonJsonLines = [];
  let sessionId = null;
  let sessionCwd = null;
  let finalText = null;
  let finalReason = null;
  let turns = 0;
  let steps = 0;
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      nonJsonLines.push(line);
      continue;
    }
    events.push(evt);

    switch (evt.type) {
      case 'session':
        if (evt.sessionId) sessionId = evt.sessionId;
        if (evt.cwd) sessionCwd = evt.cwd;
        break;
      case 'text':
      case 'delta':
        if (typeof evt.text === 'string') textChunks.push(evt.text);
        break;
      case 'thinking':
      case 'reasoning':
        if (typeof evt.text === 'string' && evt.text.length > 0) {
          thinkingChunks.push(evt.text);
        }
        break;
      case 'tool_call':
      case 'tool_use':
        toolCalls.push({
          id: evt.id || evt.callId || null,
          name: evt.name || evt.tool || 'unknown',
          input: evt.input ?? evt.args ?? evt.arguments ?? null,
        });
        break;
      case 'tool_result':
        toolCalls.push({
          id: evt.id || evt.callId || null,
          name: evt.name || evt.tool || 'tool_result',
          isResult: true,
          ok: evt.ok ?? !evt.isError,
          preview:
            typeof evt.output === 'string'
              ? evt.output.slice(0, 400)
              : typeof evt.text === 'string'
                ? evt.text.slice(0, 400)
                : null,
        });
        break;
      case 'status':
        if (evt.phase === 'turn_start' && typeof evt.turn === 'number') {
          turns = Math.max(turns, evt.turn);
        }
        if (evt.phase === 'step_start' && typeof evt.step === 'number') {
          steps += 1;
        }
        if (evt.phase === 'step_end' && evt.usage && typeof evt.usage === 'object') {
          usage.inputTokens += Number(evt.usage.inputTokens || 0);
          usage.outputTokens += Number(evt.usage.outputTokens || 0);
          usage.cacheReadTokens += Number(evt.usage.cacheReadTokens || 0);
          usage.cacheWriteTokens += Number(evt.usage.cacheWriteTokens || 0);
          usage.totalTokens += Number(evt.usage.totalTokens || 0);
        }
        if (evt.phase === 'turn_end' && evt.reason) {
          finalReason = evt.reason;
        }
        break;
      case 'final':
        if (evt.sessionId) sessionId = evt.sessionId;
        if (typeof evt.text === 'string') finalText = evt.text;
        if (evt.reason) finalReason = evt.reason;
        break;
      default:
        break;
    }
  }

  const combinedText = finalText !== null ? finalText : textChunks.join('');
  const combinedThinking = thinkingChunks.join('');

  return {
    sessionId,
    cwd: sessionCwd,
    text: combinedText,
    thinkingLength: combinedThinking.length,
    thinkingPreview: combinedThinking ? combinedThinking.slice(0, 500) : '',
    turns,
    steps,
    toolCalls,
    usage,
    reason: finalReason,
    eventCount: events.length,
    nonJsonLines,
  };
}

/**
 * Spawn `dsh` cleanly on Windows (.cmd requires cmd.exe or shell) and POSIX.
 */
function spawnDsh(binPath, args, spawnOptions = {}) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', binPath, ...args], {
      ...spawnOptions,
      windowsHide: true,
    });
  }
  return spawn(binPath, args, {
    ...spawnOptions,
    windowsHide: true,
  });
}

/**
 * Execute a task in DeepSeek Harness headless mode and return structured JSON results.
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

  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawnDsh(resolved.bin, args, {
        cwd: workDir,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }, 3000);
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stdout, stderr, timedOut });
      });

      // Write prompt to stdin and close stdin cleanly
      child.stdin.write(String(task), 'utf8');
      child.stdin.end();
    });

    const durationMs = Date.now() - startedAt;
    const parsed = parseDshNdjson(result.stdout);
    const ok =
      !result.timedOut &&
      result.code === 0 &&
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
  const profileDir = path.join(dshHome, 'profiles', profile);
  const pkgPath = path.join(profileDir, 'package.json');
  if (!isExistingFile(pkgPath)) {
    return {
      profile,
      exists: false,
      profileDir,
      dependencies: {},
      bundles: [],
    };
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return {
    profile,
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
  if (!['add', 'remove'].includes(action)) {
    throw new Error('`action` must be "add" or "remove".');
  }
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('`packages` must be a non-empty array of package names or specs.');
  }
  const resolved = resolveDshBinary(dshBin);
  if (!resolved) {
    throw new Error('Could not locate DeepSeek Harness CLI (`dsh` / `dsh.cmd`).');
  }

  const args = ['plugin', '--profile', profile, action, ...packages.map(String)];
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
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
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
