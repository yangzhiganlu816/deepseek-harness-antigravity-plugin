# DeepSeek Harness Plugin for Antigravity

<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="DeepSeek Harness Commander Logo" />
</p>

<p align="center">
  <strong>Command, supervise, and orchestrate local <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness (<code>dsh</code>)</a> agents directly from Google Antigravity.</strong>
</p>

<p align="center">
  English | <a href="./README.md">简体中文</a>
</p>

---

## Why This Plugin?

Let **Antigravity** act as the **architect, planner, and reviewer**, while delegating heavy coding, codebase audits, parallel subtasks, and plugin management to your local **DeepSeek Harness (`dsh`)** runtime.

- **Zero external dependencies**: Pure Node.js (`>= 20`) built-ins — no `npm install` required.
- **Dual transport**: Ships a native **Stdio MCP Server** (`dsh_status`, `dsh_run_task`, `dsh_start_task`, `dsh_get_task`, `dsh_list_tasks`, `dsh_cancel_task`, `dsh_batch_tasks`, `dsh_list_sessions`, `dsh_list_plugins`, `dsh_manage_plugins`) **and** a **Skill + cross-platform CLI bridge** (`dsh-bridge.ps1` / `dsh-bridge.sh` / `dsh-bridge.mjs`).
- **Async background jobs & live streaming progress**: Streams `dsh --profile headless --json` NDJSON events line-by-line into `events.ndjson` and atomic `status.json`, emits MCP `notifications/progress` & `notifications/message` updates, and supports `dsh_start_task` / `dsh_get_task` / `dsh_cancel_task` so Antigravity Desktop, Web, and Mobile sessions reflect live execution progress.
- **Automatic `dsh` & runtime discovery**: Automatically locates `dsh` / `dsh.cmd` via `DSH_BIN`, `PATH`, Windows Registry (`HKCU\Software\DeepSeekHarness\Command`), Desktop shortcuts, and standard macOS/Linux paths — and falls back to `agy-node` or DeepSeek Harness's bundled `node.exe` when global Node.js is not on `PATH`.
- **Stateful multi-turn supervision**: Returns `sessionId`, `toolCalls`, and token `usage`, and resumes sessions with `--session-id` for iterative fixes.
- **Parallel fan-out**: Run multiple independent DeepSeek Harness headless workers concurrently with bounded parallelism.
- **Dynamic model overrides**: Inject temporary Cordis `--patch` YAML overlays (`provider`, `model`, `reasoningEffort`) per task without mutating your permanent profile config.
- **Safety guardrails**: Includes always-on plugin rules (`rules/AGENTS.md`) and a dedicated `deepseek-harness-operator` subagent.

## Architecture

```text
Antigravity Model (Architect / Commander)
  ├── MCP Tools (scripts/mcp-server.mjs)
  ├── Skill (/deepseek-harness) + CLI Bridge (scripts/dsh-bridge.{ps1,sh,mjs})
  ├── Custom Agent (agents/deepseek-harness-operator.md)
  └── Delegation Rules (rules/AGENTS.md)
            │
            ▼  dsh --profile headless --json [--session-id ...] [--patch ...]
Local DeepSeek Harness Runtime (Executor / Parallel Workers)
```

## Components Bundled

| Component | Path | Purpose |
| --- | --- | --- |
| **Manifest** | `plugin.json` | Antigravity v1 plugin manifest with starter prompts and SVG logo. |
| **MCP Server** | `mcp_config.json` + `scripts/mcp-server.mjs` | Zero-dep JSON-RPC 2.0 Stdio MCP server exposing 10 `dsh_*` tools with live progress notifications. |
| **Skill** | `skills/deepseek-harness/SKILL.md` | Teaches Antigravity how to plan, delegate, supervise, and verify DSH tasks (`/deepseek-harness`). |
| **Subagent** | `agents/deepseek-harness-operator.md` | Dedicated operator agent for managing DSH delegations in the background or as a primary agent. |
| **Rules** | `rules/AGENTS.md` | Always-on safety guardrails (least-privilege permission modes, mandatory diff verification). |
| **CLI Bridge** | `scripts/dsh-bridge.{mjs,ps1,sh}` | Standalone JSON CLI bridge with automatic Node.js and `dsh` discovery. |

## Installation

### Prerequisites
- [Google Antigravity](https://antigravity.google) installed
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (Desktop or CLI) installed and configured with an API key / provider

### Option 1: Antigravity CLI (Recommended)

```bash
agy plugin install https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin
```

### Option 2: Windows PowerShell Installer

Works even if global `node` is not on your Windows `PATH` (automatically configures `agy-node` or DeepSeek Harness's bundled `node.exe`):

```powershell
git clone https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin.git
cd deepseek-harness-antigravity-plugin
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

### Option 3: macOS / Linux Installer

```bash
git clone https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin.git
cd deepseek-harness-antigravity-plugin
bash ./install.sh
```

### Option 4: Manual Copy
Copy this repository folder into `~/.gemini/config/plugins/deepseek-harness` (global) or `<workspace>/.agents/plugins/deepseek-harness` (workspace-scoped). Antigravity discovers it automatically.

## MCP Tools Reference

| Tool | Description |
| --- | --- |
| `dsh_status` | Detect `dsh` CLI path, Desktop version, `$DSH_HOME`, credentials status, and profiles. |
| `dsh_run_task` | Execute a headless task synchronously (emitting live MCP `notifications/progress` & logging events) or resume via `sessionId`. |
| `dsh_start_task` | Launch an asynchronous detached background worker and return `jobId` + `statusFile` / `eventsFile` immediately. |
| `dsh_get_task` | Poll live phase, `currentTool`, recent milestone events, text preview, and token usage for a running or finished job. |
| `dsh_list_tasks` | List active and recent asynchronous jobs. |
| `dsh_cancel_task` | Cancel a running asynchronous job and terminate its process tree. |
| `dsh_batch_tasks` | Run multiple independent tasks concurrently (`tasks[]`, `maxConcurrency`). |
| `dsh_list_sessions` | List recent persisted sessions under `$DSH_HOME/sessions`. |
| `dsh_list_plugins` | Inspect installed plugins and bundles in any DSH profile (`desktop`, `web`, `headless`). |
| `dsh_manage_plugins` | Add or remove DSH plugins via `dsh plugin --profile <name> add/remove`. |

## Example Prompts in Antigravity

- `"Check my local DeepSeek Harness status and list installed desktop plugins."`
- `"/deepseek-harness Have DeepSeek Harness perform a read-only security audit of src/ and report file:line findings."`
- `"Delegate writing unit tests for src/parser.ts to DeepSeek Harness in workspace-write mode, then inspect its diff and steer follow-up fixes in the same session."`
- `"Split auditing auth/, db/, and api/ across 3 parallel DeepSeek Harness workers and synthesize one report."`

## Standalone CLI Usage

```powershell
# Inspect environment
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dsh-bridge.ps1 status

# Dispatch a read-only task
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dsh-bridge.ps1 run `
  --cwd "C:\path\to\repo" `
  --permission-mode read-only `
  --task "Summarize the architecture of this repository."

# Resume the returned session
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dsh-bridge.ps1 run `
  --cwd "C:\path\to\repo" `
  --session-id "session-xxxx" `
  --permission-mode workspace-write `
  --task "Now add unit tests for the config loader."
```

## Development & Tests

```bash
node --test tests/dsh-core.test.mjs
```

## Security Notes

- Always prefer `read-only` for audits/reviews and `workspace-write` for coding.
- Only use `danger-full-access` when explicitly approved by the user.
- Never run parallel `workspace-write` workers against overlapping files.

## License

[MIT](./LICENSE)
