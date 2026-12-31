---
"@sapiom/core": minor
---

Add `SapiomClient.checkouts.create`, `.get` and `.cancel` for organizations with managed checkout enabled. The client returns the checkout directly and exposes public refusals through `CheckoutHttpError`. Supply a stable `idempotencyKey` on create. Neither write retries automatically. Check for a completed checkout with a confirmed order and a nonempty order ID before reporting success.
