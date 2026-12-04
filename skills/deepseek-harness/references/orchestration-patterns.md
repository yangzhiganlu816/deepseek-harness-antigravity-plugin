# DeepSeek Harness Orchestration Patterns

Advanced recipes for commanding DeepSeek Harness (`dsh`) reliably from Antigravity.

## 1. Architect–Executor Loop (Multi-Turn Supervision)

Use Antigravity for high-level planning, cross-checking, and review while DeepSeek Harness performs heavy implementation in a persistent session:

1. **Turn 1 (Delegate)**: Call `dsh_run_task` with:
   - `cwd`: target project root
   - `permissionMode`: `"workspace-write"`
   - `task`: specific scope, files to edit, and test command to run
2. **Audit**: Inspect the workspace diff and run critical verification locally in Antigravity.
3. **Turn 2 (Steer)**: If issues remain, call `dsh_run_task` with the **same `sessionId`** and concrete feedback:
   - `"Two edge cases failed in tests/parser.test.mjs: ... Please fix only those and re-run the test suite."`
4. **Close**: Confirm tests pass and report the final `sessionId` to the user.

## 2. Dynamic Model & Reasoning Overrides

Both `dsh_run_task` and `dsh-bridge.mjs run` accept `provider`, `model`, and `reasoningEffort`. Under the hood, the bridge generates a temporary Cordis YAML overlay passed to `dsh --patch <tmp.yml>` and deletes it automatically after exit:

```yaml
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: "deepseek-official"
    model: "deepseek-flash"
    reasoningEffort: "high"
```

Use this to route lightweight tasks to fast models and hard debugging/refactoring tasks to high-reasoning models without mutating the user's `~/.dsh/profiles/headless/cordis.patch.yml`.

## 3. Parallel Read-Only Audits & Sharded Workers

When using `dsh_batch_tasks` or `dsh-bridge batch`:

```json
{
  "tasks": [
    {
      "id": "security-audit",
      "permissionMode": "read-only",
      "task": "Audit src/auth/ for credential leaks, injection vectors, and missing rate limits. Return file:line findings."
    },
    {
      "id": "perf-audit",
      "permissionMode": "read-only",
      "task": "Audit src/db/ for N+1 queries, missing indexes, and unbounded memory buffers. Return file:line findings."
    }
  ]
}
```

- Keep `maxConcurrency` between `2` and `4` to avoid API rate limits.
- Only use `workspace-write` in parallel when subtasks own strictly disjoint directories.

## 4. Async Background Jobs & Live Streaming Progress

For medium-to-long coding or testing tasks where you want real-time visibility across Antigravity Desktop, Web, and Mobile surfaces:

1. **Launch asynchronously**: Call `dsh_start_task` (returns `{ jobId, statusFile, eventsFile, pid }` immediately).
2. **Monitor live telemetry**: Call `dsh_get_task({ jobId })` periodically to inspect `phase`, `currentTool`, `recentEvents`, `textPreview`, and running `usage.totalTokens`, while updating Antigravity's `update_focus` / `update_steps`.
3. **Cancel if off-track**: Call `dsh_cancel_task({ jobId })` to cleanly stop the worker process tree.
4. **Steer via `sessionId`**: Once `isTerminal: true`, inspect the workspace diff and use the returned `sessionId` to resume if follow-up fixes are needed.

## 5. Managing DeepSeek Harness Plugins

To inspect or install community DSH plugins (such as `dshmarket`, `dsh-better-sidebar`, `dsh-mnemon`, `dsh-quick-compact`, `@liustack/modlens`) into the user's Desktop or Web profile:

- Inspect: `dsh_list_plugins` with `{ "profile": "desktop" }`
- Install: `dsh_manage_plugins` with `{ "profile": "desktop", "action": "add", "packages": ["dshmarket"] }`
- Always remind the user to restart DeepSeek Harness Desktop after modifying the `desktop` profile.

## 6. Troubleshooting

| Symptom | Cause & Fix |
| --- | --- |
| `Could not locate DeepSeek Harness CLI` | Set `DSH_BIN` to the full path of `dsh` or `dsh.cmd` (e.g., `D:\dsh\resources\runtime\cli\bin\dsh.cmd`). |
| `hasCredentialsFile: false` | Open DeepSeek Harness once and configure an API key or provider account under Settings. |
| Timeout (`timedOut: true`) | Increase `timeoutSeconds` (e.g., `600`) or split the prompt into smaller steps and resume via `sessionId`. |
| Git operations denied in `workspace-write` | Pass the repository's `.git` path via `addDirs` (`--add-dir /path/to/repo/.git`). |
