---
"@sapiom/browser-pay": minor
---

Enroll a purchase with `attachInterceptor`’s `rules: { pageOrigin, mode }` option to fetch recognition rules before card entry. The backend can change required fields or describe another card request at the next checkout without an SDK upgrade, provided the SDK supports the requested checks. The reader handles JSON, URL-encoded forms, query fields and compact JWE protected headers. It does not execute downloaded code or replace dedicated Wix, Adyen or Shopify flows.

Rules can accept changing query parameters and forward eligible page headers, including cookies. A successful save can route later requests from the same checkout page to the processor for backend verification. While a save is pending, the SDK stops matching orders with `save_pending` and `retryable: true`. An uncertain save keeps orders blocked with `save_unknown`. Only a pre-send refusal or a processor 4xx rules out that attempt. Concurrent enrolled requests must match the tab, page URL and forwarded headers to share one send.

The SDK accepts request bodies up to 65,536 UTF-8 bytes.

Enrollment requires the backend to serve `request-rule-v1`. An explicit `processorProfiles` list still restricts recognition. Existing callers without `rules` keep their current behavior.

If `CaptureRulesError.retryable` is true, call `attachInterceptor` again before card entry. The SDK does not retry automatically. A missing or unsafe required tokenizer header stops the request before relay. The `headers_unrelayable` event reason includes `headerName`, never the header value.
