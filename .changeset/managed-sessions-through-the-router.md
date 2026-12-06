---
"@sapiom/tools": minor
---

Managed browser sessions open through the Sapiom API (SAP-5457). `browserAutomation.sessions.createManaged()` and `withManagedSession()` now send the open to `POST /v1/capabilities/browser.session.create`, which chooses the browser and counts the session against your plan's browser usage instead of authorizing a payment, so a session needs no balance. Every later call goes to the service that serves the session or profile, read from its ID, and `sessions.recover()` asks every browser service.

- New input `features?: "ai_tasks"[]`: declare `ai_tasks` on a session that will run `browserAutomation.tasks`. A session opened without it can answer `tasks.start` with 409 `unsupported_on_this_browser`.
- Opening now also needs the Sapiom API to be reachable, as the other routed capabilities do. Override the second browser service's URL with `SAPIOM_BROWSER_SESSIONS_URL`; `SAPIOM_SERVICES_BASE` re-homes both.
- Errors on the open: 503 and 504 are safe to resend with the same key; 409 `operation_completed_usage_unconfirmed` means the session opened, and a resend returns it; 429 `capability_usage_limit` is a plan limit; 422 means no browser can serve the request as declared; `profileId` with `recording: true` now answers 400 (it was 403).
- `withManagedSession` also retries 409 `operation_completed_usage_unconfirmed`, and no longer retries a 429 `capability_usage_limit` unless its `reason` is `rate`.
- `capabilityCall` takes an optional `signal`.
- `screenshot`, `withSession`, `sessions.create` and `sessions.createWithIdentity` are unchanged and still authorize a payment.
