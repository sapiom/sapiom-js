---
"@sapiom/browser-pay": minor
---

Recognize Worldpay eProtect card registrations (the `eProtect-api3.js` request) and send them through the relay, including Summit Racing's guest checkout and its order request. The handler is on when `processorProfiles` is omitted; the backend sends only for stores it has bound. An explicit `processorProfiles` list without Worldpay fails a registration from a frame that holds the placeholder without sending the card, and the detach report still records that the card was not sent. A request refused by the backend can be tried again in the same attachment. Secondary failover is not supported.
