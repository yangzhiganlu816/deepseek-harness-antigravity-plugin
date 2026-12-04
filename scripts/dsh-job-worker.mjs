#!/usr/bin/env node
/**
 * Detached background worker for `startDshJob`.
 * Reads `<jobDir>/request.json`, runs `runDshTask` while streaming NDJSON events
 * to `<jobDir>/events.ndjson` and updating `<jobDir>/status.json` atomically.
 */

import fs from 'node:fs';
import path from 'node:path';
import { runDshTask, writeJsonAtomic } from './dsh-core.mjs';

async function main() {
  const jobDir = process.argv[2];
  if (!jobDir) {
    process.exit(1);
  }

  const requestPath = path.join(jobDir, 'request.json');
  const statusPath = path.join(jobDir, 'status.json');
  const eventsPath = path.join(jobDir, 'events.ndjson');
  const stderrPath = path.join(jobDir, 'stderr.log');
  const outputPath = path.join(jobDir, 'output.txt');

  const request = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
  const jobId = request.jobId || path.basename(jobDir);
  const startedAt = request.startedAt || new Date().toISOString();

  const updateStatus = (patch) => {
    let current = {};
    try {
      if (fs.existsSync(statusPath)) {
        current = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
      }
    } catch {
      // ignore transient read errors
    }
    // Preserve terminal cancellation state if the caller already cancelled the job.
    if (current.status === 'cancelled' && patch.status && patch.status !== 'cancelled') {
      return;
    }
    writeJsonAtomic(statusPath, {
      ...current,
      ...patch,
      jobId,
      pid: process.pid,
      startedAt,
      updatedAt: new Date().toISOString(),
    });
  };

  updateStatus({
    status: 'running',
    phase: 'booting',
    cwd: request.cwd || process.cwd(),
    permissionMode: request.permissionMode || 'workspace-write',
    profile: request.profile || 'headless',
  });

  let lastFlushMs = 0;

  try {
    const result = await runDshTask({
      ...request,
      onRawLine: (line) => {
        fs.appendFileSync(eventsPath, `${line}\n`, 'utf8');
      },
      onStderrChunk: (chunk) => {
        fs.appendFileSync(stderrPath, chunk, 'utf8');
      },
      onEvent: (_evt, snapshot) => {
        const now = Date.now();
        // Flush immediately on milestone events or at least every 350ms for text deltas.
        const isMilestone =
          _evt.type === 'session' ||
          _evt.type === 'status' ||
          _evt.type === 'tool_call' ||
          _evt.type === 'tool_use' ||
          _evt.type === 'tool_result' ||
          _evt.type === 'final';
        if (!isMilestone && now - lastFlushMs < 350) {
          return;
        }
        lastFlushMs = now;
        if (snapshot.text) {
          fs.writeFileSync(outputPath, snapshot.text, 'utf8');
        }
        updateStatus({
          status: 'running',
          phase: snapshot.phase,
          sessionId: snapshot.sessionId || request.sessionId || null,
          cwd: snapshot.cwd || request.cwd || process.cwd(),
          turns: snapshot.turns,
          steps: snapshot.steps,
          currentTool: snapshot.currentTool,
          toolCallsCount: snapshot.toolCalls.length,
          recentEvents: snapshot.recentEvents,
          textPreview: snapshot.text.slice(-1500),
          thinkingLength: snapshot.thinkingLength,
          usage: snapshot.usage,
          eventCount: snapshot.eventCount,
        });
      },
    });

    updateStatus({
      status: result.timedOut ? 'timed_out' : result.ok ? 'completed' : 'failed',
      phase: 'final',
      ok: result.ok,
      timedOut: result.timedOut,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      sessionId: result.sessionId,
      cwd: result.cwd,
      turns: result.turns,
      steps: result.steps,
      currentTool: null,
      toolCalls: result.toolCalls,
      toolCallsCount: result.toolCalls.length,
      text: result.text,
      textPreview: result.text ? result.text.slice(-1500) : '',
      thinkingLength: result.thinkingLength,
      thinkingPreview: result.thinkingPreview,
      usage: result.usage,
      reason: result.reason,
      diagnostics: result.diagnostics,
      finishedAt: new Date().toISOString(),
    });
  } catch (err) {
    updateStatus({
      status: 'failed',
      phase: 'error',
      ok: false,
      currentTool: null,
      error: err instanceof Error ? err.message : String(err),
      finishedAt: new Date().toISOString(),
    });
    process.exitCode = 1;
  }
}

main();
