---
"@sapiom/browser-pay": patch
---

Find the Adyen client key when `attachInterceptor` runs after the checkout has loaded (SAP-5954). When Adyen's iframes shared the page's process, the payment failed with `adyen_client_key` unless the page was reloaded. The interceptor now also reads the URLs of already loaded frames from the browser. As before, a key in the page's DOM is never used, and two different keys fail closed.
