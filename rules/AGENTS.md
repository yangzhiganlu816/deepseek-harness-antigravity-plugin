# DeepSeek Harness Delegation Rules

When delegating work to DeepSeek Harness (`dsh`) through this plugin:

- Default to `read-only` for code reviews, audits, and exploratory questions; use `workspace-write` for coding tasks. Never pass `danger-full-access` unless the user explicitly asks for or approves unrestricted host access.
- Always pass an explicit `cwd` matching the target workspace so DeepSeek Harness operates in the right directory.
- Never claim a delegated task succeeded without checking the returned `ok` flag and verifying any modified files or test outputs.
- Always record and surface the returned `sessionId` when handing back results so multi-turn follow-ups can resume the same DeepSeek Harness session.
- Never run concurrent `workspace-write` DeepSeek Harness workers against overlapping files.
