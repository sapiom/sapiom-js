---
"@sapiom/browser-pay": minor
---

`attachInterceptor` accepts `placeholder.kind`. Pass it through from the purchase's `payment.placeholder`. For `network_token` the page sends the card itself, so Browser Pay pauses, relays and reports nothing, and the returned handle still works. A missing `kind` or `placeholder` behaves as before. An unknown `kind` throws an error that asks you to update the package.
