---
"@sapiom/cli": patch
"@sapiom/mcp": patch
---

Fix the local MCP server failing to start after `sapiom login`. The CLI and the MCP server share `~/.sapiom/credentials.json`; the MCP server now accepts a file that has no `environments` map, and the CLI keeps the MCP server's keys when it saves a login.
