---
level: minor
---

Agents launched from Orca (verified with Claude Code) can read Sentry issues through a read-only MCP server on 127.0.0.1:47651 (five tools: status, get issue, search issues, list events, linked issues), with a new "MCP for agents" setting. Each agent launch gets its own access key; the worker keeps the Sentry token and text from Sentry reaches the agent only as marked untrusted data. The Orca approval dialog now also lists the "agent.launch.before" hook and an MCP server; if the port is taken or the hook is unavailable you get a notification and a line in the panel.
