import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildDshRunArgs,
  buildOverridePatchYaml,
  listDshSessions,
  listProfilePlugins,
  parseDshNdjson,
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
