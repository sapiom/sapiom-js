---
"@sapiom/agent-core": minor
"@sapiom/agent-runtime": minor
"@sapiom/agent": minor
"@sapiom/analytics-core": minor
"@sapiom/axios": minor
"@sapiom/browser-pay": minor
"@sapiom/cli": major
"@sapiom/core": minor
"@sapiom/fetch": minor
"@sapiom/mcp": minor
"@sapiom/node-http": minor
"@sapiom/sandbox-preview": minor
"@sapiom/sandbox": minor
"@sapiom/tools": minor
---

**Breaking:** every `@sapiom/*` package now requires Node.js 22 or later
(`engines.node` is `>=22.0.0`). Node.js 18 and 20 are end-of-life. On an older
Node, npm warns at install and refuses with `engine-strict`.
`@sapiom/agent-core` now bundles agents for Node 22.
