---
name: deepseek-harness
description: >-
  Command, supervise, and orchestrate local DeepSeek Harness (dsh) agents,
  headless workers, multi-turn sessions, parallel batch tasks, and DSH plugins
  from Antigravity. Use when the user asks Antigravity to delegate coding,
  refactoring, audits, research, or plugin management to DeepSeek Harness (dsh).
---

# Commanding DeepSeek Harness (`dsh`) from Antigravity

Use this skill whenever the user wants Antigravity to act as the **architect / commander** and drive local **DeepSeek Harness (`dsh`)** as an **executor / worker** (single task, multi-turn supervision, or parallel workers).

## 1. Choose Your Transport (MCP First, CLI Fallback)

### Option A: Bundled MCP Tools (Preferred)
When the `deepseek-harness` plugin's MCP server (`commander`) is active, invoke its structured tools directly:
- `dsh_status` — Verify local `dsh` path, version, credentials, and profiles.
- `dsh_run_task` — Run a single short/medium task synchronously (emits real-time MCP `notifications/progress` & `notifications/message` stream events) or resume an existing session (`sessionId`).
- `dsh_start_task` / `dsh_get_task` / `dsh_list_tasks` / `dsh_cancel_task` — **Async background mode with live streaming telemetry**: start a detached worker immediately, poll live `phase`, `currentTool`, `recentEvents`, `textPreview`, and token `usage` while updating Antigravity's `update_focus` / `update_steps` so Desktop, Web, and Mobile UIs reflect real-time progress, or cancel mid-flight.
- `dsh_batch_tasks` — Fan out multiple independent subtasks concurrently.
- `dsh_list_sessions` — Find recent DSH sessions to resume.
- `dsh_list_plugins` / `dsh_manage_plugins` — Inspect, install, or remove DSH plugins.

### Option B: Cross-Platform CLI Bridge (Zero-Setup Fallback)
If MCP tools are unavailable (for example, when using this skill standalone or before MCP reconnects), call the plugin's bundled wrapper scripts directly from the plugin root:
- **Windows (PowerShell)**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>/scripts/dsh-bridge.ps1" status
  powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>/scripts/dsh-bridge.ps1" start --cwd "<workspace>" --permission-mode workspace-write --task "<prompt>"
  powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>/scripts/dsh-bridge.ps1" job --job-id "<jobId>"
  ```
- **macOS / Linux**:
  ```bash
  "<plugin-root>/scripts/dsh-bridge.sh" status
  "<plugin-root>/scripts/dsh-bridge.sh" start --cwd "<workspace>" --permission-mode workspace-write --task "<prompt>"
  "<plugin-root>/scripts/dsh-bridge.sh" job --job-id "<jobId>"
  ```

Both transports auto-discover `dsh` (`DSH_BIN` -> `PATH` -> Windows Registry `HKCU\Software\DeepSeekHarness\Command` -> Desktop shortcut -> standard install directories) and parse `dsh --profile headless --json` NDJSON events into clean JSON.

## 2. Standard Orchestration Workflow

1. **Preflight once per conversation**: Run `dsh_status` (or `dsh-bridge status`) to confirm `installed: true` and `hasCredentialsFile: true`.
2. **Pick the tightest permission mode**:
   - `read-only` — Code reviews, audits, architecture analysis, Q&A, log diagnosis.
   - `workspace-write` — Implementing features, refactoring, writing tests inside `cwd` (add `--add-dir` / `addDirs` if shared `.git` or sibling directories are needed).
   - `danger-full-access` — Only when the user explicitly approves full host/network/shell access.
3. **Write a crisp, self-contained delegation brief**:
   - State the exact **goal**, **target files/directories**, **constraints**, and **verification command** DSH should run before replying.
   - Ask DSH to return a concise summary of changed files and test output.
4. **Supervise & iterate using `sessionId`**:
   - Capture `sessionId` from the returned JSON.
   - Inspect DSH's actual file edits or command outputs in the workspace yourself (never trust unverified claims).
   - If follow-up fixes are needed, call `dsh_run_task` again with `sessionId` set so DeepSeek Harness keeps full conversation context instead of starting from scratch.
5. **Report clearly to the user**:
   - Summarize what DeepSeek Harness accomplished, which files changed, the `sessionId` (so it can be resumed later), and token usage (`usage.totalTokens`).

## 3. Parallel Delegation

When a task splits cleanly into non-overlapping modules (e.g., auditing 3 subsystems or drafting tests for 3 independent packages), use `dsh_batch_tasks` (or `dsh-bridge batch --file tasks.json --concurrency 3`). Never assign two parallel `workspace-write` workers to edit the same files simultaneously.

## 4. Deep Reference

For advanced patterns — runtime model/provider overrides (`--patch`), resuming Desktop sessions, handling timeouts, and multi-round Architect/Executor review loops — read [references/orchestration-patterns.md](./references/orchestration-patterns.md).
