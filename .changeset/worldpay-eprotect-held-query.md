---
"@sapiom/browser-pay": minor
---

Add Worldpay eProtect Script-query recognition through the existing relay, with explicit test/live selection and current frame-local placeholder checks. Worldpay candidates now fail closed even when unselected, rather than continuing through the body-free shortcut. Secondary failover remains unsupported. Requires an enabled backend and verified merchant/key binding; fixtures do not prove processor acceptance.
