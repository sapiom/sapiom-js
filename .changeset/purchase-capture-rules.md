---
"@sapiom/browser-pay": minor
---

Enroll a purchase with `attachInterceptor`’s `rules: { pageOrigin, mode }` option to fetch recognition rules before card entry. The backend can change required fields or describe another card request at the next checkout without an SDK upgrade, provided the SDK supports the requested checks. The reader handles JSON, URL-encoded forms, query fields and compact JWE protected headers. It does not execute downloaded code or replace dedicated Wix, Adyen or Shopify flows.

Enrollment requires the backend to serve `request-rule-v1`. An explicit `processorProfiles` list still restricts recognition. Existing callers without `rules` keep their current behavior.
