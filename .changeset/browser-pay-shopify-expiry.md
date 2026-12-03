---
"@sapiom/browser-pay": patch
---

`fillCard` fills the expiry on Shopify's checkout. Shopify's card frames hold hidden autofill copies of every card input, marked `data-honeypot-field`, and its collapsed issue-date frame holds more; their `cc-exp-month` and `cc-exp-year` copies made `fillCard` choose split month and year fields over the real combined expiry, so it returned `missing: ["expiry"]`. `fillCard` now never reads a `data-honeypot-field` input or any input in a frame with no viewport. When a layer over a card iframe takes the pointer, a field its own frame shows uncovered is focused and typed into instead of failing; any other field is still left untouched.
