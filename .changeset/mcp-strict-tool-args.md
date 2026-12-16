---
"@sapiom/mcp": minor
---

Every tool now refuses a top-level argument it does not declare. `tools/list` advertises `additionalProperties: false` on each tool's input again, and a call with an unknown or misspelled argument returns a validation error that names the key. Before, the argument was dropped and the call ran without it. A client that sends an extra argument, including to a tool that takes none, now gets that error. Keys inside a nested object argument, such as `source` in `sapiom_dev_sandbox_configure`, are still dropped as before.
