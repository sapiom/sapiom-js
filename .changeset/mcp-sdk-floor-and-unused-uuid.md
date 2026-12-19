---
"@sapiom/mcp": patch
"@sapiom/harness": patch
"@sapiom/agent-map": patch
---

`@sapiom/mcp` and `@sapiom/harness` now require `@modelcontextprotocol/sdk`
1.32.0 or later within 1.x, the first release that fixes the SDK's published
security advisories. `@sapiom/harness` now requires `ws` 8.23.0 or later, the
first release that fixes GHSA-37g9-w4hg-h9qr. `@sapiom/agent-map` and
`@sapiom/harness` no longer depend on the unused `uuid` package.
