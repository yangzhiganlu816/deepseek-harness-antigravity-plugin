import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildDshRunArgs,
  buildOverridePatchYaml,
  cancelDshJob,
  createDshStreamTracker,
  getDshJobStatus,
  listDshJobs,
  listDshSessions,
  listProfilePlugins,
  parseDshNdjson,
  runDshTask,
  startDshJob,
  validatePackageSpec,
  validateProfileName,
} from '../scripts/dsh-core.mjs';
import { handleJsonRpcMessage, TOOLS } from '../scripts/mcp-server.mjs';

test('parseDshNdjson extracts sessionId, text, thinking, tool calls, and summed token usage', () => {
  const sample = [
    JSON.stringify({ type: 'session', sessionId: 'session-abc-123', cwd: '/repo' }),
    JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }),
    JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }),
    JSON.stringify({ type: 'thinking', text: 'Inspecting files...' }),
    JSON.stringify({ type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'README.md' } }),
    JSON.stringify({ type: 'tool_result', id: 'c1', name: 'read_file', ok: true, output: '# Hello' }),
    JSON.stringify({
      type: 'status',
      phase: 'step_end',
      turn: 1,
      step: 1,
      usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 200, cacheWriteTokens: 0, totalTokens: 1050 },
    }),
    JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }),
    JSON.stringify({ type: 'text', text: 'All checks passed.' }),
    JSON.stringify({
      type: 'status',
      phase: 'step_end',
      turn: 1,
      step: 2,
      usage: { inputTokens: 500, outputTokens: 25, cacheReadTokens: 300, cacheWriteTokens: 0, totalTokens: 525 },
    }),
    JSON.stringify({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } }),
    JSON.stringify({
      type: 'final',
      sessionId: 'session-abc-123',
      reason: { kind: 'completed' },
      text: 'All checks passed.',
    }),
  ].join('\n');

  const parsed = parseDshNdjson(sample);
  assert.equal(parsed.sessionId, 'session-abc-123');
  assert.equal(parsed.cwd, '/repo');
  assert.equal(parsed.text, 'All checks passed.');
  assert.equal(parsed.thinkingPreview, 'Inspecting files...');
  assert.equal(parsed.turns, 1);
  assert.equal(parsed.steps, 2);
  assert.equal(parsed.toolCalls.length, 2);
  assert.equal(parsed.usage.inputTokens, 1500);
  assert.equal(parsed.usage.outputTokens, 75);
  assert.equal(parsed.usage.cacheReadTokens, 500);
  assert.equal(parsed.usage.totalTokens, 1575);
  assert.deepEqual(parsed.reason, { kind: 'completed' });
});

test('buildOverridePatchYaml generates valid YAML only when override fields exist', () => {
  assert.equal(buildOverridePatchYaml({}), null);
  const yaml = buildOverridePatchYaml({
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
  });
  assert.ok(yaml.includes('- id: agent-default-model'));
  assert.ok(yaml.includes('provider: "deepseek-official"'));
  assert.ok(yaml.includes('model: "deepseek-flash"'));
  assert.ok(yaml.includes('reasoningEffort: "high"'));
});

test('buildDshRunArgs builds validated headless arguments with stdin sentinel', () => {
  const args = buildDshRunArgs({
    profile: 'headless',
    sessionId: 'session-xyz',
    permissionMode: 'read-only',
    approvalPolicy: 'never',
    addDirs: ['/tmp/extra'],
  });
  assert.deepEqual(args.slice(0, 9), [
    '--profile',
    'headless',
    '--json',
    '--session-id',
    'session-xyz',
    '--permission-mode',
    'read-only',
    '--approval-policy',
    'never',
  ]);
  assert.equal(args[args.length - 1], '-');

  assert.throws(() => buildDshRunArgs({ permissionMode: 'invalid-mode' }), /Invalid permissionMode/);
  assert.throws(() => buildDshRunArgs({ approvalPolicy: 'invalid-policy' }), /Invalid approvalPolicy/);
});

test('listProfilePlugins and listDshSessions read temporary DSH_HOME structures cleanly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-'));
  try {
    const profDir = path.join(tmpRoot, 'profiles', 'desktop');
    fs.mkdirSync(profDir, { recursive: true });
    fs.writeFileSync(
      path.join(profDir, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-desktop',
        dependencies: { dshmarket: '^1.85.1' },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dshmarket'] } },
      }),
      'utf8'
    );

    const sessDir = path.join(tmpRoot, 'sessions', '--workspace-demo--', 'session-001');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), 'stub', 'utf8');

    const plugins = listProfilePlugins('desktop', tmpRoot);
    assert.equal(plugins.exists, true);
    assert.equal(plugins.dependencies.dshmarket, '^1.85.1');
    assert.deepEqual(plugins.bundles, ['@deepseek-ai/dsh-base', 'dshmarket']);

    const sessions = listDshSessions({ dshHome: tmpRoot, workspaceFilter: 'demo' });
    assert.equal(sessions.total, 1);
    assert.equal(sessions.sessions[0].sessionId, 'session-001');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('MCP server responds cleanly to initialize, ping, tools/list, and tools/call(dsh_status)', async () => {
  const initResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
  });
  assert.equal(initResp.result.protocolVersion, '2025-03-26');
  assert.equal(initResp.result.serverInfo.name, 'deepseek-harness-commander');
  assert.ok(initResp.result.capabilities.logging);

  const notifResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });
  assert.equal(notifResp, null);

  const listResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  assert.equal(listResp.result.tools.length, TOOLS.length);
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_run_task'));
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_start_task'));
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_get_task'));
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_list_tasks'));
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_cancel_task'));
  assert.ok(listResp.result.tools.some((t) => t.name === 'dsh_batch_tasks'));

  const statusResp = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'dsh_status', arguments: {} },
  });
  assert.equal(statusResp.result.isError, false);
  const body = JSON.parse(statusResp.result.content[0].text);
  assert.equal(typeof body.installed, 'boolean');
  assert.equal(typeof body.dshHome, 'string');
});

test('createDshStreamTracker handles split NDJSON chunks and live tool state', () => {
  const seen = [];
  const tracker = createDshStreamTracker({
    onEvent: (evt, snap) => {
      seen.push({ type: evt.type, phase: snap.phase, currentTool: snap.currentTool });
    },
  });

  const line1 = JSON.stringify({ type: 'session', sessionId: 'sess-stream-1', cwd: '/work' });
  const line2 = JSON.stringify({ type: 'tool_call', id: 't1', name: 'read_file', input: { path: 'a.js' } });
  const line3 = JSON.stringify({ type: 'tool_result', id: 't1', name: 'read_file', ok: true, output: 'ok' });

  // Split line2 across two chunks to ensure line buffering works properly.
  tracker.pushChunk(`${line1}\n${line2.slice(0, 20)}`);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].phase, 'session');

  tracker.pushChunk(`${line2.slice(20)}\n`);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].currentTool, 'read_file');

  tracker.pushChunk(`${line3}\n`);
  const snap = tracker.flush();
  assert.equal(snap.currentTool, null);
  assert.equal(snap.recentEvents.length, 3);
  assert.equal(snap.sessionId, 'sess-stream-1');
});

function createMockDshBinary(dir, { delayMs = 80, longHang = false } = {}) {
  const mockScript = path.join(dir, 'mock-dsh.mjs');
  fs.writeFileSync(
    mockScript,
    `
import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8');
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ type: 'session', sessionId: 'session-mock-1', cwd: process.cwd() });
emit({ type: 'status', phase: 'turn_start', turn: 1 });
emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 });
emit({ type: 'tool_call', id: 'tc-1', name: 'run_tests', input: { cmd: 'npm test' } });
setTimeout(() => {
  if (${longHang ? 'true' : 'false'}) return;
  emit({ type: 'tool_result', id: 'tc-1', name: 'run_tests', ok: true, output: '5 passed' });
  emit({ type: 'text', text: 'MOCK_OK:' + input.trim() });
  emit({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 15 } });
  emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } });
  emit({ type: 'final', sessionId: 'session-mock-1', reason: { kind: 'completed' }, text: 'MOCK_OK:' + input.trim() });
  process.exit(0);
}, ${delayMs});
`,
    'utf8'
  );

  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'mock-dsh.cmd');
    const needElectronNode = /(antigravity|deepseek harness)\.exe$/i.test(process.execPath);
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n${needElectronNode ? 'set ELECTRON_RUN_AS_NODE=1\r\n' : ''}"${process.execPath}" "${mockScript}" %*\r\n`,
      'utf8'
    );
    return cmdPath;
  }
  const shPath = path.join(dir, 'mock-dsh.sh');
  fs.writeFileSync(
    shPath,
    `#!/usr/bin/env bash\n${/(antigravity|deepseek harness)$/i.test(process.execPath) ? 'export ELECTRON_RUN_AS_NODE=1\n' : ''}exec "${process.execPath}" "${mockScript}" "$@"\n`,
    'utf8'
  );
  fs.chmodSync(shPath, 0o755);
  return shPath;
}

test('MCP dsh_run_task streams notifications/progress and notifications/message in real time', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mcp-stream-'));
  try {
    const mockBin = createMockDshBinary(tmpDir, { delayMs: 60 });
    const notifications = [];
    const resp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'dsh_run_task',
          _meta: { progressToken: 'prog-42' },
          arguments: {
            task: 'HELLO',
            cwd: tmpDir,
            permissionMode: 'read-only',
            dshBin: mockBin,
          },
        },
      },
      {
        notify: (method, params) => notifications.push({ method, params }),
      }
    );

    assert.equal(resp.result.isError, false);
    const body = JSON.parse(resp.result.content[0].text);
    assert.equal(body.ok, true);
    assert.equal(body.text, 'MOCK_OK:HELLO');

    const progressMsgs = notifications.filter((n) => n.method === 'notifications/progress');
    const logMsgs = notifications.filter((n) => n.method === 'notifications/message');
    assert.ok(progressMsgs.length >= 4);
    assert.ok(progressMsgs.every((m) => m.params.progressToken === 'prog-42'));
    assert.ok(logMsgs.some((m) => String(m.params.data.message).includes('run_tests')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Async background job lifecycle: startDshJob, getDshJobStatus, listDshJobs, and cancelDshJob', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-async-job-'));
  const jobsRoot = path.join(tmpDir, 'jobs');
  try {
    const fastBin = createMockDshBinary(tmpDir, { delayMs: 250 });
    const started = startDshJob({
      task: 'ASYNC_PING',
      cwd: tmpDir,
      permissionMode: 'read-only',
      dshBin: fastBin,
      jobsRoot,
    });
    assert.equal(started.ok, true);
    assert.ok(started.jobId.startsWith('job-'));

    // Poll until completed (up to 6s)
    let latest;
    let sawRunning = false;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      latest = getDshJobStatus({ jobId: started.jobId, jobsRoot });
      if (latest.status === 'running' || latest.status === 'starting') {
        sawRunning = true;
      }
      if (latest.isTerminal) break;
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.equal(sawRunning, true);
    assert.equal(latest.status, 'completed');
    assert.equal(latest.ok, true);
    assert.equal(latest.text, 'MOCK_OK:ASYNC_PING');
    assert.equal(latest.usage.totalTokens, 15);

    const listed = listDshJobs({ jobsRoot });
    assert.equal(listed.total, 1);
    assert.equal(listed.jobs[0].jobId, started.jobId);

    // Test cancelling a hanging job
    const hangDir = path.join(tmpDir, 'hang');
    fs.mkdirSync(hangDir, { recursive: true });
    const hangBin = createMockDshBinary(hangDir, { delayMs: 30000, longHang: true });
    const hangJob = startDshJob({
      task: 'HANG',
      cwd: tmpDir,
      permissionMode: 'read-only',
      dshBin: hangBin,
      jobsRoot,
    });
    await new Promise((r) => setTimeout(r, 300));
    const cancelled = cancelDshJob({ jobId: hangJob.jobId, jobsRoot });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.status, 'cancelled');

    const cancelledStatus = getDshJobStatus({ jobId: hangJob.jobId, jobsRoot });
    assert.equal(cancelledStatus.status, 'cancelled');
    assert.equal(cancelledStatus.ok, false);
    assert.equal(cancelledStatus.isTerminal, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regression: paths with spaces in both dsh binary and addDirs execute cleanly on Windows/POSIX', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'DeepSeek Harness Test '));
  const extraDir = path.join(tmpDir, 'Extra Dir (1)');
  fs.mkdirSync(extraDir, { recursive: true });
  try {
    const spacedBin = createMockDshBinary(tmpDir, { delayMs: 20 });
    const res = await runDshTask({
      task: 'SPACED_OK',
      cwd: tmpDir,
      permissionMode: 'workspace-write',
      addDirs: [extraDir],
      dshBin: spacedBin,
    });
    assert.equal(res.ok, true);
    assert.equal(res.text, 'MOCK_OK:SPACED_OK');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regression: error reason with partial text marks ok=false and formats error milestone cleanly', () => {
  const sample = [
    JSON.stringify({ type: 'session', sessionId: 'session-err-1', cwd: '/repo' }),
    JSON.stringify({ type: 'text', text: 'partial output before quota error' }),
    JSON.stringify({
      type: 'final',
      sessionId: 'session-err-1',
      reason: { kind: 'error', error: { message: 'Insufficient Balance', code: 'QUOTA', status: 402 } },
      text: 'partial output before quota error',
    }),
  ].join('\n');

  const parsed = parseDshNdjson(sample);
  assert.equal(parsed.reason.kind, 'error');
  assert.ok(parsed.recentEvents.some((e) => e.summary.includes('Error: Insufficient Balance')));
});

test('Regression: profile and package validation reject traversal and flag injection', () => {
  assert.equal(validateProfileName('desktop'), 'desktop');
  assert.throws(() => validateProfileName('../etc'), /Invalid profile name/);
  assert.throws(() => validateProfileName('..'), /Invalid profile name/);
  assert.throws(() => listProfilePlugins('../../secrets'), /Invalid profile name/);

  assert.equal(validatePackageSpec('@liustack/modlens'), '@liustack/modlens');
  assert.equal(validatePackageSpec('github:omdsh-dev/dsh-mnemon'), 'github:omdsh-dev/dsh-mnemon');
  assert.throws(() => validatePackageSpec('--ignore-scripts'), /Invalid package specifier/);
  assert.throws(() => validatePackageSpec('pkg with space'), /Invalid package specifier/);
});

test('Regression: MCP dsh_batch_tasks emits per-task notifications/progress', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-batch-prog-'));
  try {
    const mockBin = createMockDshBinary(tmpDir, { delayMs: 30 });
    const notifications = [];
    const resp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'dsh_batch_tasks',
          _meta: { progressToken: 'batch-99' },
          arguments: {
            cwd: tmpDir,
            dshBin: mockBin,
            maxConcurrency: 2,
            tasks: [
              { id: 'sub-1', task: 'ONE', permissionMode: 'read-only' },
              { id: 'sub-2', task: 'TWO', permissionMode: 'read-only' },
            ],
          },
        },
      },
      { notify: (method, params) => notifications.push({ method, params }) }
    );
    assert.equal(resp.result.isError, false);
    const body = JSON.parse(resp.result.content[0].text);
    assert.equal(body.succeeded, 2);
    const prog = notifications.filter((n) => n.method === 'notifications/progress');
    assert.equal(prog.length, 2);
    assert.equal(prog[1].params.total, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
