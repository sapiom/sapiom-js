---
"@sapiom/agent-core": minor
"@sapiom/mcp": minor
---

**Breaking change.** The local MCP server no longer offers `sapiom_send_feedback`.
Remove calls to this tool from your agent instructions. If you use `@sapiom/agent-core`,
remove `sendFeedback`, `SendFeedbackOptions`, and `SendFeedbackResult` from your imports and code.
