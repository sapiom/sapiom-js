---
"@sapiom/browser-pay": minor
---

Enroll a purchase with `attachInterceptor`'s `rules: { pageOrigin, mode }` option to fetch recognition rules before card entry. New processors can reuse the supported iToke account and encrypted widget formats without a new SDK release. New widget profiles require the backend to supply the exact widget origin. Enrollment requires the backend rules endpoint. An explicit `processorProfiles` list still restricts recognition. Existing callers without `rules` keep their current behavior.
