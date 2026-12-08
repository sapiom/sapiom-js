---
"@sapiom/browser-pay": minor
---

Report the checkout page to Sapiom's scam-merchant checks just before the card leaves, through the new optional `PaymentRelay.merchantRisk`. The page is anonymized in the browser by a word allow-list; the README lists what can still be sent. Observe only and off the payment's path: the card leaves whatever happens, a report that fails or never answers changes nothing, and nothing comes back.
