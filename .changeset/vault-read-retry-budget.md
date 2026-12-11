---
"@sapiom/core": minor
---

Retry transient Vault read failures within a configurable total budget (120 seconds by default). Set `vaultReadRetry: false` for one attempt, or `{ budgetMs }` to adjust the budget. Vault reads accept an AbortSignal for cancellation. Cut-off successful response bodies now throw instead of resolving an empty object; the generic policy does not replay these responses, including writes. Other write and API retry behavior is unchanged.

After a failed attempt, retries stop when less than 50ms remains before the next attempt and return the last failure. The budget is a maximum wait; this cutoff avoids replacing a useful error with a near-zero timeout. It does not suppress the first attempt for budgets below 50ms.
