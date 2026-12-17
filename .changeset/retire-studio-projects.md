---
"@sapiom/agent-core": minor
---

Remove the Agent Studio `sendFeedback` API and its option and result types. Scaffolding and cloning now require a new or empty destination, including when the only existing entry is `.sapiom/`. Pick a different directory to keep existing local files intact.

Cloning still rejects repositories containing a reserved `.sapiom/` entry. The error code for this case is now `RESERVED_DIRECTORY`.
