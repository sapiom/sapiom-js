---
"@sapiom/mcp": patch
---

A tool result that holds a `bigint`, for example a `sapiom_dev_agents_run_local` step output with a token amount, now comes back with the rest of the result and the value marked as `[unserializable: <value>n]`. It used to come back as an `UNEXPECTED` error that said only `Do not know how to serialize a BigInt`, and dropped the whole run trace.
