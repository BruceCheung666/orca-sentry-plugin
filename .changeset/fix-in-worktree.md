---
level: minor
---

"Fix in worktree" on the issue card: a form (worktree name, agent — Claude Code, Codex or none — and an editable prompt) creates a new worktree for the issue and starts the agent there when you press Start. The default prompt holds only the issue id and link, never Sentry text; the agent runs in its normal mode. Needs two new permissions, `workspace:create` and `agent:launch`; without them the button is disabled with a hint and the rest of the plugin works as before.
