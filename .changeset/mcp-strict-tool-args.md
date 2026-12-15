---
"@sapiom/mcp": minor
---

Every tool now refuses an argument it does not declare. `tools/list` advertises `additionalProperties: false` on each tool's input again, and a call with an unknown or misspelled argument returns a validation error that names the key. Before, the argument was dropped and the call ran without it.
