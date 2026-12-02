---
"@sapiom/browser-pay": minor
---

Report the checkout page to Sapiom's scam-merchant checks just before the card leaves. The interceptor reads the page once per placeholder (text and why a buyer would not see it, field labels, frames and which are hidden, scripts, what inline scripts do but never their code, forms, links and the redirects that led there), anonymizes it in the page (the buyer's name, address and phone masked, an email kept to its domain; no field values; URLs cut to origin and path; the placeholder masked), and sends it through the new optional `PaymentRelay.merchantRisk`. Observe only and off the payment's path: the card leaves whatever happens, a report that fails or never answers changes nothing, and nothing comes back.
