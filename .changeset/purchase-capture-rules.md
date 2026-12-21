---
"@sapiom/browser-pay": minor
---

Enroll a purchase with `attachInterceptor`'s `rules: { pageOrigin, mode }` option to fetch CardConnect and Clover recognition rules before card entry. Enrollment requires the backend rules endpoint. An explicit `processorProfiles` list still restricts recognition. Existing callers without `rules` keep their current behavior.
