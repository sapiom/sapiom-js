---
"@sapiom/core": minor
---

Retry transient Vault read failures within a configurable total budget (120 seconds by default). Set `vaultReadRetry: false` for one attempt, or `{ budgetMs }` to adjust the budget. Vault reads accept an AbortSignal for cancellation. Writes and other API retry behavior are unchanged.
