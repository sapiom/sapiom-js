---
"@sapiom/browser-pay": minor
---

Report a typed placeholder that no request carried. When a processor's script encrypts the card in the page, no request holds the placeholder, so the interceptor continued every request and emitted nothing. A second script in the watch world now compares each field's digits with the placeholder number's in the page and signals the first match with a fixed string; a field's value never crosses CDP. When the number was typed and no request was held during the attach, `detach()` calls the new optional `PaymentRelay.handoverReport` with a `HandoverReport` (the typed frame's host, the frame hosts and the script hosts, as hostnames only), waits at most 5 seconds, and emits the new `not_sent` event with `reported`. `httpPaymentRelay` posts it to `POST /v1/transactions/{id}/payment/handover-report`; a backend without the endpoint answers 404 and the event carries `reported: false`. The SDK still cannot pay at such a checkout.
