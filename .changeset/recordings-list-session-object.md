---
"@sapiom/tools": patch
---

`browserAutomation.recordings.list()` also takes `{ sessionId }`, as `recordings.fetch()`, `pause()`, `resume()` and `delete()` do. Passing the session ID itself still works.

A browser call that takes an ID and is given an object, for example `sessions.get({ sessionId })`, now says so in its error, and says that nothing was sent. The error is otherwise unchanged: a `BrowserAutomationHttpError` with status 400 and `{ error: "invalid_id" }`.
