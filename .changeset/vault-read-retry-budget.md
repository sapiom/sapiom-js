---
"@sapiom/core": minor
---

Retry transient Vault read failures within a configurable total budget (120 seconds by default). Set `vaultReadRetry: false` for one attempt, or `{ budgetMs }` to adjust the budget. Vault reads accept an AbortSignal for cancellation. Cut-off successful response bodies now throw instead of resolving an empty object; the generic policy does not replay these responses, including writes. Other write and API retry behavior is unchanged.
