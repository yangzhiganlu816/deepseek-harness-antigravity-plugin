# DeepSeek Harness Antigravity 插件

<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="DeepSeek Harness Commander Logo" />
</p>

<p align="center">
  <strong>让 Google Antigravity 中的模型直接指挥、调度和验收本地 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness (<code>dsh</code>)</a> 工作的原生插件（MCP + Skill + Subagent + Rules）。</strong>
</p>

<p align="center">
  简体中文 | <a href="./README.en.md">English</a>
</p>

---

## 核心定位

让 **Antigravity** 担任 **总架构师 / 指挥官 / 代码审查官**，把重体力编码、批量重构、代码审计、多任务并行执行以及 DSH 插件管理直接派发给本机的 **DeepSeek Harness (`dsh`)** 执行，形成「规划 → 派发 → 审查 → 同会话纠偏」的闭环工作流。

### 主要特性

- **零外部依赖**：纯 Node.js（`>= 20`）内置模块实现，克隆即可使用，无需 `npm install`。
- **双通道驱动（MCP 优先 + CLI 兜底）**：
  - 内置标准 **Stdio MCP Server**，暴露 10 个结构化工具（`dsh_status`、`dsh_run_task`、`dsh_start_task`、`dsh_get_task`、`dsh_list_tasks`、`dsh_cancel_task`、`dsh_batch_tasks`、`dsh_list_sessions`、`dsh_list_plugins`、`dsh_manage_plugins`）。
  - 同时附带 **Skill (`/deepseek-harness`) + 跨平台 CLI 桥接脚本**（`dsh-bridge.ps1` / `dsh-bridge.sh` / `dsh-bridge.mjs`），即使未挂载 MCP 也能直接运行。
- **异步后台守护与实时流式进度监测**：
  - 实时按行消费 `dsh --profile headless --json` 的 NDJSON 事件流，写入持久化 `events.ndjson` 与原子更新的 `status.json`，同时向 MCP 客户端推送 `notifications/progress` 与 `notifications/message`。
  - 支持 `dsh_start_task` 秒级派发、`dsh_get_task` 随时查看当前阶段/正在调用的工具/近期事件/Token 消耗，以及 `dsh_cancel_task` 中途中止；配合 Antigravity 实时状态同步，桌面端、网页端与手机端会话界面均可同步看到最新进展（注：本地 `dsh` 进程需由连接本机的会话或桥接触发，纯云端隔离容器无法直接访问本机二进制）。
- **自动环境探测**：自动按 `DSH_BIN` → `PATH` → Windows 注册表（`HKCU\Software\DeepSeekHarness\Command`）→ 桌面快捷方式 → 常见安装路径查找 `dsh` / `dsh.cmd`；Windows 下未装全局 Node.js 时也能自动回退到 `agy-node` 或 DeepSeek Harness 内置的 `node.exe`。
- **有状态多轮续聊**：提取 `sessionId`、文本输出、工具调用记录与 Token 统计，并支持传回 `sessionId` 在同一会话中持续指挥返工。
- **并发多 Worker 调度**：通过 `dsh_batch_tasks` 将互不冲突的子任务并发派发给多个 DeepSeek Harness Headless Worker 并汇总结果。
- **单次任务动态覆盖模型**：通过临时 `--patch` YAML 覆盖 `provider`、`model`、`reasoningEffort`，执行完自动清理，不污染原有配置。
- **安全护栏与专用子代理**：内置 `rules/AGENTS.md`（最小权限原则、强制验收文件改动）与 `agents/deepseek-harness-operator.md` 专用调度子代理。

## 架构总览

```text
Antigravity 模型（指挥官 / 架构师 / 审查官）
  ├── MCP 工具集 (scripts/mcp-server.mjs)
  ├── Skill (/deepseek-harness) + CLI 桥接 (scripts/dsh-bridge.{ps1,sh,mjs})
  ├── 专用子代理 (agents/deepseek-harness-operator.md)
  └── 行为规范 (rules/AGENTS.md)
            │
            ▼  dsh --profile headless --json [--session-id ...] [--patch ...]
本地 DeepSeek Harness 运行时（执行者 / 并发 Worker）
```

## 安装方式

### 前置条件
- 已安装 [Google Antigravity](https://antigravity.google)
- 本机已安装 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（桌面版或 CLI 版）并在设置中配置好模型 API Key

### 方式一：通过 Antigravity CLI 安装（推荐）

```bash
agy plugin install https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin
```

### 方式二：Windows PowerShell 一键安装

即使电脑没有全局安装 `node`，脚本也会自动把本地 `mcp_config.json` 指向 Antigravity 自带的 `agy-node` 或 DSH 内置的 `node.exe`：

```powershell
git clone https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin.git
cd deepseek-harness-antigravity-plugin
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

### 方式三：macOS / Linux 一键安装

```bash
git clone https://github.com/yangzhiganlu816/deepseek-harness-antigravity-plugin.git
cd deepseek-harness-antigravity-plugin
bash ./install.sh
```

### 方式四：手动安装
将本仓库目录复制到 `~/.gemini/config/plugins/deepseek-harness`（全局生效）或项目根目录的 `.agents/plugins/deepseek-harness`（仅当前项目生效），Antigravity 会自动发现并加载。

## 内置 MCP 工具一览

| 工具名 | 作用 |
| --- | --- |
| `dsh_status` | 检查本机 `dsh` CLI 路径、桌面版版本、`$DSH_HOME`、凭据状态和已有 profile |
| `dsh_run_task` | 同步执行单个任务（执行过程中实时发出 MCP `notifications/progress` 与日志通知）或携带 `sessionId` 继续上一轮对话 |
| `dsh_start_task` | 异步后台启动任务，立即返回 `jobId` 与实时状态/事件文件路径 |
| `dsh_get_task` | 查询后台任务的实时流式进展（当前阶段、`currentTool`、近期事件流、输出预览与 Token 消耗） |
| `dsh_list_tasks` | 列出正在运行或近期完成的异步后台任务 |
| `dsh_cancel_task` | 中途中止正在运行的后台任务及其子进程树 |
| `dsh_batch_tasks` | 将多个独立子任务按并发上限（`maxConcurrency`）并行派发给多个 DSH Headless Worker |
| `dsh_list_sessions` | 列出 `$DSH_HOME/sessions` 下最近更新的会话记录，便于接管或续聊 |
| `dsh_list_plugins` | 查看指定 profile（如 `desktop`、`web`、`headless`）已安装的 DSH 插件和 bundle |
| `dsh_manage_plugins` | 为指定 profile 安装（`add`）或卸载（`remove`）DeepSeek Harness 社区插件 |

## 在 Antigravity 中的使用示例

安装后，直接在 Antigravity 对话框输入自然语言，或通过 `/deepseek-harness` 显式唤起：

- 「帮我检查本地 DeepSeek Harness 环境和已安装的桌面端插件」
- 「`/deepseek-harness` 让 DeepSeek Harness 用只读模式审查当前项目的 `src/` 目录，输出安全风险清单」
- 「让 DeepSeek Harness 在 `workspace-write` 模式下给 `parser.ts` 补齐单元测试；完成后你帮我检查代码改动，有问题就在同一个 `sessionId` 里让它返工」
- 「把 `auth/`、`db/`、`api/` 三个模块的审计并行派发给 3 个 DeepSeek Harness Worker，最后汇总给我」

## 运行单元测试

```bash
node --test tests/dsh-core.test.mjs
```

## 安全提示

- 审查与分析类任务默认使用 `read-only`；编码修改类任务使用 `workspace-write`。
- 仅在明确知情并确认时才使用 `danger-full-access`。
- 并发调度多个 `workspace-write` Worker 时，务必保证它们负责互不重叠的目录或文件。

## 开源协议

[MIT](./LICENSE)
