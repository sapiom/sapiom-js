---
"@sapiom/mcp": minor
---

Tools that take arguments now refuse a top-level argument they do not declare. `tools/list` advertises `additionalProperties: false` on their input again, and a call with an unknown or misspelled argument returns a validation error that names the key. Before, the argument was dropped and the call ran without it. A client that sends an extra argument now gets that error. Keys inside a nested object argument, such as `source` in `sapiom_dev_sandbox_configure`, are still dropped as before.
