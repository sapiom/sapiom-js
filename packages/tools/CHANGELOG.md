# @sapiom/tools

## 0.50.1

### Patch Changes

- 662da7b: `browserAutomation.recordings.list()` also takes `{ sessionId }`, as `recordings.fetch()`, `pause()`, `resume()` and `delete()` do. Passing the session ID itself still works.

  A browser call that takes an ID and is given an object, for example `sessions.get({ sessionId })`, now says so in its error, and says that nothing was sent. The error is otherwise unchanged: a `BrowserAutomationHttpError` with status 400 and `{ error: "invalid_id" }`.

## 0.50.0

### Minor Changes

- 542e257: Managed browser sessions open through the Sapiom API (SAP-5457). `browserAutomation.sessions.createManaged()` and `withManagedSession()` now send the open to `POST /v1/capabilities/browser.session.create`, which chooses the browser and counts the session against your plan's browser usage instead of authorizing a payment, so a session needs no balance. Every later call goes to the service that serves the session or profile, read from its ID, and `sessions.recover()` asks every browser service.

  - New input `features?: "ai_tasks"[]`: declare `ai_tasks` on a session that will run `browserAutomation.tasks`. A session opened without it can answer `tasks.start` with 409 `unsupported_on_this_browser`.
  - Opening now also needs the Sapiom API to be reachable, as the other routed capabilities do. Override the second browser service's URL with `SAPIOM_BROWSER_SESSIONS_URL`; `SAPIOM_SERVICES_BASE` re-homes both.
  - Errors on the open: 503 and 504 are safe to resend with the same key; 409 `operation_completed_usage_unconfirmed` means the session opened, and a resend returns it; 429 `capability_usage_limit` is a plan limit; 422 means no browser can serve the request as declared; `profileId` with `recording: true` now answers 400 (it was 403).
  - `withManagedSession` also retries 409 `operation_completed_usage_unconfirmed`, and no longer retries a 429 `capability_usage_limit` unless its `reason` is `rate`.
  - `capabilityCall` takes an optional `signal`.
  - `screenshot`, `withSession`, `sessions.create` and `sessions.createWithIdentity` are unchanged and still authorize a payment.

## 0.49.1

### Patch Changes

- 862d04b: Remove links to retired docs.sapiom.ai capability pages, which now redirect to the Sapiom Pay docs home. The agent-authoring and sandbox-preview skills (and their scaffold template copies) no longer point at the capability catalog or App Links pages. Agent Studio's bundled system prompt drops its App Links link, and its command palette Docs tab no longer lists the retired AI models page. The footer still opens the docs site, and Enter on an empty palette tab with no query now runs that tab's footer action (Open documentation, Browse templates), so it stays reachable from the keyboard. A `liveViewUrl` doc comment in `@sapiom/tools` drops its `@see` link.
- Updated dependencies [a81fcda]
  - @sapiom/analytics-core@0.4.0

## 0.49.0

### Minor Changes

- 75e2bcc: `connectors.slack` gains `downloadFile()` and `uploadFile()`, which move files between Slack
  and the tenant's file storage by `fileId`. `downloadFile({ file })` copies a file posted in
  Slack (a `file_share` message's `files[].id`) into file storage and returns
  `{ fileId, contentType, fileName, size }`. `uploadFile({ fileId, channel, threadTs?, title?,
initialComment?, fileName? })` shares a file the tenant owns into a channel or thread and
  returns `{ ok, file, permalink }`. Both cap a file at 25 MiB. They need the Slack scopes
  `files:read` and `files:write`: a Slack connection made before those were added answers
  `403 oauth_scope_not_granted` until Slack is reconnected.

## 0.48.1

### Patch Changes

- 8df73a6: The SDK sends request idempotency keys as `Idempotency-Key`, the API's one idempotency header, instead of `X-Idempotency-Key`. `HttpClient` still treats a key you pass under either spelling as the request's key and never adds a second one; browser automation sends its key once instead of under both names. The API accepts `X-Idempotency-Key` with the same meaning, so code that sets it keeps working.

## 0.48.0

### Minor Changes

- 89f1829: Coding runs and model runs take an optional `connectors` list: the slugs of the connections the run may use, sent on the wire as `connectors`. This is how you decide which agent gets which connection. Leaving it unset is unchanged behavior — the key never reaches the wire and every ready connection attaches. `[]` attaches none. A slug that isn't a ready connection gets the run refused with HTTP 400 `connectors_unavailable`. A platform release that predates per-run selection ignores the field and attaches every connection, as before.
- ec08398: `connectors.slack` gains `history()` (Slack `conversations.history`: a channel's top-level messages, paginated, with `oldest` / `latest` bounds) and `whoAmI()` (Slack `auth.test`: the bot's own `user_id` and `bot_id`, to recognise its own posts). Agents that read a channel no longer need their own Slack bot token.

### Patch Changes

- a76b8bd: The tenant API key now only travels over HTTPS, or plain HTTP to a loopback
  host, from every SDK client, and never follows a redirect to another origin.
  One function, `credentialFetch` from the new `@sapiom/analytics-core/credential`
  subpath, is the only code that sets the key header.

  Behavior changes, shipped as 0.x minor bumps: a plain `http://` URL to a
  non-loopback host is now refused, and the key headers are stripped on a
  cross-origin redirect. `@sapiom/core` and `@sapiom/browser-pay` gain their
  first runtime dependency, `@sapiom/analytics-core`.

  - `@sapiom/core`, `@sapiom/agent-core` and `@sapiom/mcp`: a plain `http://`
    URL to a non-loopback host (for example a Docker service name or a LAN IP)
    now fails before the request is sent. On a trusted private network, opt in
    with `new SapiomClient({ allowInsecureHttp: true })` (core),
    `createClient({ allowInsecureHttp: true })` (agent-core) or
    `SAPIOM_ALLOW_INSECURE_HTTP=1` (all clients). `localhost`, `*.localhost`,
    `127.0.0.1` and `[::1]` work as before. Core does not retry a refused channel.
  - `@sapiom/analytics-core`: on such an endpoint the batch is still sent, without
    the key. A redirect to a refused channel drops the batch.
  - Every client follows redirects itself: the first hop to another origin drops
    `x-api-key`, `x-sapiom-api-key` and every `x-sapiom-*` header.
  - `@sapiom/core`: `getHttpClient().defaults.headers` no longer carries the key;
    read `defaults.credential` instead.
  - `@sapiom/browser-pay`: the payment relay uses the shared rule, so a
    `*.localhost` base URL and `SAPIOM_ALLOW_INSECURE_HTTP=1` are now accepted, and
    a refused base URL throws a `CredentialChannelError`. Redirects are still
    refused.
  - `@sapiom/tools`: no behavior change. A refused call now throws a
    `CredentialChannelError`, a `TypeError` subclass that keeps `name: "TypeError"`.

- Updated dependencies [1b9a5f6]
- Updated dependencies [a76b8bd]
  - @sapiom/analytics-core@0.3.0

## 0.47.0

### Minor Changes

- 04ebfba: `llm.run` now throws `LlmRefusalError` when the response's `stop_reason` is `"refusal"`,
  instead of returning the declined turn as an answer. It carries `category` and
  `explanation` from `stop_details`. `ModelRunSpec.maxTokens` now documents that the cap
  covers thinking as well as output.

## 0.46.0

### Minor Changes

- 16d9e39: The tenant API key now only travels over HTTPS, or plain HTTP to a loopback
  host, and never follows a redirect to another origin.

  - A plain `http://` URL to a non-loopback host (for example `http://api:3000`)
    now fails before the request is sent. On a trusted private network, opt in
    with `createClient({ allowInsecureHttp: true })` or
    `SAPIOM_ALLOW_INSECURE_HTTP=1`. `localhost`, `*.localhost`, `127.0.0.1` and
    `[::1]` work as before.
  - The transport follows redirects itself. The first hop to another origin
    drops the credential (`x-sapiom-api-key`, `x-api-key`), every `x-sapiom-*`
    header, and the headers `fetch` drops on its own (`authorization`, `cookie`,
    `proxy-authorization`). Same-origin redirects are unchanged, and a caller
    passing `redirect: "manual"` or `"error"` gets plain `fetch`.

### Patch Changes

- ffc2d22: Sandbox methods that threw a bare `Error` on a non-2xx (create, writeFile,
  readFile, the exec paths, getProcess, createPublicUrl, deployPreview, destroy)
  now throw `SandboxHttpError`, with a numeric `status` and `retryAfterMs`. The
  message is unchanged and the class still extends `Error`.

  `Transport.fetch` keeps the caller's headers when they are passed as a `Headers`
  instance or a tuple array; a spread used to drop them.

  `Retry-After` is parsed by one RFC 9110 parser on the shared non-2xx path. A
  delay past a safe integer, or an HTTP-date more than a day out, is ignored
  rather than trusted. The sandbox multipart retry loop used its own looser copy,
  which read `"1.5"` as a delay.

  Internally, the capability namespaces now share one non-2xx path; each keeps its
  own error class and message. Executions still parse their own error body and
  `Retry-After` for now.

## 0.45.0

### Minor Changes

- bc61687: Add email reputation reads and typed webhook events (SAP-4021).

  - `email.metrics.rates()` returns the organization's rolling 24-hour bounce and complaint rates and the send count behind them. It needs the organization's own key; a customer-tenant key gets a 403.
  - `email.webhooks.list()` and `email.webhooks.get(id)` read your registrations. Neither returns the signing secret.
  - `EmailEventType` lists every subscribable event, and `EmailEvent` is the union of delivered payloads. Narrow on `eventType`. `message.bounced` carries `bounceType` / `bounceSubType`, and `message.complained` carries `complaintType` / `complaintSubType`.

  **Type change:** `CreateWebhookInput.eventType` and `Webhook.eventType` are now `WebhookEventType` (`EmailEventType | "*"`) instead of `string`. A call that passes a plain `string` variable needs a cast or a narrower type. The gateway already rejected any value outside this set with a 400.

  Requires the matching Sapiom gateway release (sapiom/Sapiom, SAP-4021). Against an older gateway, `webhooks.list` / `webhooks.get` / `metrics.rates` return 404, and delivered events have no `eventType` or bounce/complaint types.

- 6714512: `search.scrape()` accepts an optional `maxAge` (milliseconds): the oldest cached copy of the page to accept. `maxAge: 0` reads the page fresh instead of returning a cached copy up to 2 days old. Calls without `maxAge` send the same request as before.

  Requires deployed SAP-4042 backend (Sapiom #5752). Against an older backend the field is ignored and the cached copy is returned.

### Patch Changes

- 7741094: Docs: the `models` README was titled `# agent` and showed `agent.coding.run`, an export that does not exist. It is now titled `# models`, uses `models.coding.run` / `models.coding.launch`, and documents `models.run` as the managed loop (prompt, optional `system`, remote `mcps` as its tools, `model` omitted so the platform routes the run). The package README's namespace table now lists `models` and `agents` (it listed `agent` and `orchestrations`, which link to directories that do not exist), and the repositories, schedules and content-generation READMEs use "agent" and "run" in place of "orchestration" and "workflow".

## 0.44.0

### Minor Changes

- a7731b9: Add `browserAutomation.withManagedSession`, which creates a managed browser session, runs your callback, and always closes the session afterwards. When a creation outcome is uncertain, it retries with the same idempotency key and input, and it retries the close until settlement completes. It closes any session left behind by a creation that never confirmed, and it calls `onPendingClose` when a close still has not completed. The browser billing docs also now say that settlement captures reported usage up to the authorized amount, instead of saying settlement can fail when usage exceeds it. Each request it makes has its own timeout, so a request that never answers cannot block it.
- a893708: Route text-to-speech, sound effects, and voice listing through the authenticated
  Core capability API. Method names and TTS and sound-effect result fields are
  unchanged; TTS and sound effects gain optional `model` and `idempotencyKey`
  fields. The voice-list result changes as described below.

  **Breaking — speech moves to Core and takes voice IDs only.**

  - Explicit `voice` values must be provider voice IDs (names are not resolved) and
    are forwarded unchanged. Omit `voice` to use Core's default.
  - The exported `DEFAULT_VOICE` now contains Rachel's provider ID,
    `21m00Tcm4TlvDq8ikWAM`, instead of `"Rachel"`, and is deprecated because Core
    owns the default.
  - `speech.voices.list()` now follows Core's `nextCursor` and returns every voice.
    The result no longer includes `has_more`, `next_page_token`, or `total_count`,
    and `VoicesResult` no longer accepts extra fields. A failed page or a repeated
    cursor throws instead of returning a partial list.
  - Configure Core with `coreBaseUrl`, `SAPIOM_BASE_URL`, or `SAPIOM_API_URL`; these
    speech methods no longer read `SAPIOM_SPEECH_URL`.

  Requires deployed SAP-3283: Sapiom #5178–#5182, plus #5590 for the voice-list
  cursor. Without #5590, `voices.list()` returns only the first page. Older SDK
  versions still require the legacy gateway.

## 0.43.0

### Minor Changes

- 7f8c99e: Add managed browser sessions, task execution and human input, profile save and restore, and recording controls and video streaming under browserAutomation. Existing session methods remain compatible. Browser HTTP error messages omit response bodies; status, body, and a supplied Sapiom code remain available for programmatic inspection. Usage analytics records managed browser route templates, not secret session, task, or profile IDs.

## 0.42.0

### Minor Changes

- 687a69b: `llm.run` with `output` now throws `LlmStructuredOutputMissingError` when the turn ends without a `tool_use` block for `output.name` (for example `stop_reason: "end_turn"` with only `thinking` and `text` blocks). Previously it returned the response and `structuredOf` read `undefined`, so a step could proceed with no result (SAP-3782). The error carries `outputName`, `stopReason`, `servedClass`, `model`, `blockTypes` and the raw `response`. The `max_tokens` case still throws `LlmStructuredOutputTruncatedError`, and `structuredOf` still returns `undefined` for a response with no matching block. Callers that checked `structuredOf(...) === undefined` after `llm.run({ output })` to retry or degrade must now catch the new error instead.

### Patch Changes

- 173ddce: Trim a trailing slash from `SAPIOM_TOOLS_BASE` (and the `SAPIOM_AGENTS_URL` / `SAPIOM_MODELS_URL` overrides) before appending routes. `https://tools.example/` previously produced `//connectors/v1/...` in every module except the Google connector.

## 0.41.0

### Minor Changes

- 772f154: `@sapiom/tools`: new connectors. `connectors.slack` wraps the gateway's Slack methods
  (`postMessage`, `update`, `postEphemeral`, `addReaction`, `removeReaction`, `replies`,
  `userInfo`) on `POST /connectors/v1/slack/methods/<method>`. `connectors.mcp(slug)` is a
  client for the MCP relay at `POST /connectors/v1/<slug>/mcp` (`listTools()`,
  `callTool(name, args)`), with `connectors.linear` and `connectors.notion` for the default
  slugs; a JSON-RPC error throws `McpRelayError`. All are bound on `ctx.sapiom.connectors` and stubbed for `run_local`, overridable
  under `connectors.slack.<method>`, `connectors.<slug>.listTools|callTool`, or
  `connectors.mcp.listTools|callTool`. Without a `callTool` override, an MCP `callTool` succeeds
  only for a tool returned by the step's latest `listTools()` on that connector and otherwise
  answers `isError: true`, as the relay does. A
  malformed override adds a stub warning.

  `@sapiom/agent-core`: the authoring skill gains "Calling Slack, Linear, and Notion from a step".

## 0.40.0

### Minor Changes

- 21f060b: Adopt opt-in execution delivery for the 14 original routed capabilities while preserving public result mapping, native media handles and legacy defaults. Memory and provisioning retain their existing gateway calls when delivery is legacy; selected execution calls never fall back after an ambiguous submission or rejected admission.
- 0e4dce3: Add `client.executions.prepare`, `submit`, and `get`, also available through
  `@sapiom/tools/executions`, for durable capability requests. Save a prepared
  descriptor before submission to retain the request, idempotency key, and Core
  origin when a response is lost. Requests have bounded timeouts, strict response
  validation, typed errors, and origin checks when restoring saved descriptors.

  Existing capability methods continue to use their current delivery behavior.

- 97c2c61: Add the opt-in `capabilityDelivery: "executions"` client setting and a reviewed
  eligibility gate for common capability helpers. Eligible calls preserve their
  existing result mapping while submitting once and waiting for the saved result;
  interrupted or uncertain calls never fall back to another synchronous invocation.
  The default remains `"legacy"`, and no production capability is eligible yet.

  Search, content generation, and key helpers now honor the client's `coreBaseUrl`
  when no per-call base URL is provided.

- 92ab6df: Add `client.executions.wait` and `executions.wait` to retrieve durable capability
  results with bounded polling, retry backoff, and abort support. Resume a saved
  execution handle in a fresh process without submitting another request. A local
  timeout or abort stops waiting while the accepted execution continues; failed,
  expired, and indeterminate outcomes remain distinct typed errors.
- 06adb78: `@sapiom/tools`: new `events` capability. A step emits a tenant event with its own run
  credential through `ctx.sapiom.events.emit({ type, payload, id? })` (also
  `import { events } from "@sapiom/tools"`), which calls the gateway's
  `POST /agents/v1/events` and resolves with the 202 receipt
  `{ receiptId, outcome, duplicate, fireIds }`. Pass a stable `id` to make a retry safe.
  The `run_local` stub answers `outcome: "unmatched"` unless overridden under `events.emit`.

  `@sapiom/agent-core`: the authoring skill's trigger section names `ctx.sapiom.events.emit`.

### Patch Changes

- 3a22965: `agents` `wait()` (and so `run`) backs off on a transient status-read fault instead
  of ending the wait on it (SAP-3615). The platform rate-limits the agents routes per
  client IP and every sandbox shares one egress IP, so ~100 parents polling their
  children every 3 s in lockstep were answered `429` — and each `429` failed a parent
  run outright (236 of 413 runs in one incident).

  A `429`/`408`, any `5xx`, or a transport error (`fetch failed`, `ECONNRESET`,
  `ETIMEDOUT`) now makes the loop back off — 2 s, 4 s, 8 s, … capped at 30 s, with up
  to 20% upward jitter — and read again. A `Retry-After` header (seconds or HTTP-date)
  replaces the computed delay when the platform sends one. A successful read resets
  the schedule to `pollMs`. `wait` gives up with `status: "unknown"` (carrying the last
  fault) only after **12 consecutive** transient faults, up from 5 at a fixed `pollMs`
  cadence; a permanent fault (`404`, `401`/`403`, a malformed body) still resolves
  `"unknown"` at once. No back-off outlasts the caller's `timeoutMs`: the deadline is
  checked before every sleep and a sleep is clamped to it, and a `"timed_out"` reached
  mid-storm now carries the interrupting fault in `error.details` (previously `null`).

  The schedule is tunable with a new optional `wait({ retry })` —
  `{ initialBackoffMs, maxBackoffMs, maxConsecutiveFaults }`, exported from the root
  as `AgentWaitRetryOptions`. `status()` retries a transient fault the same way but
  only three times before throwing it; a permanent one still throws at once.

  Internally, `TransportHttpError` gains `retryAfterMs` (parsed from `Retry-After`),
  and a fault thrown as a plain `Error` in the transport's `… → 429 …` message shape
  is classified by that status rather than treated as a socket fault.

  From inside a step, `launch` + `pauseUntilSignal` remains the recommended way to
  wait on a long child: it makes no poll calls at all, so it cannot be throttled.

- 89d91d4: The platform-rules stamp is now written into a project's `AGENTS.md` when it is scaffolded, from the release constants in `@sapiom/agent-core`, instead of being hard-coded in every template and gallery example. Scaffold output is unchanged: a new project still carries a concrete `<!-- sapiom-authoring-rules release=… digest=… -->` and `sapiom_dev_agents_check` still warns when it differs from the served copy. Gallery examples, `examples/AUTHORING.md` and the `@sapiom/tools` JSDoc keep the pointer to the served rules but no longer record a release, so a content release touches the two constants and the four skill copies only.
- c4411a0: Report execution HTTP requests separately from observed capability outcomes in
  SDK telemetry. Repeated reads of a terminal execution share a bounded deduplication
  cache across a client and its attributed views. Interrupted waits emit a separate
  event without reporting that the server execution failed. Existing telemetry
  opt-out settings remain supported.
- 8a38f6d: Keep execution preparation independent of ambient credentials, preserve recovery identity
  when waits stop, and record only validated completion telemetry. Honor normalized Core
  origins across routed calls and preserve caller-safe memory validation error codes.

## 0.39.0

### Minor Changes

- 68c02c1: Group connected-provider capabilities under a `connectors` namespace, and back Google's `authClient()` with the server-side proxy so the OAuth token never enters your run.

  **Breaking**

  - `sapiom.google.*` / `sapiom.github.*` are now `sapiom.connectors.google.*` / `sapiom.connectors.github.*` (same on `ctx.sapiom.*`). The ambient import is `import { connectors } from "@sapiom/tools"` (was `google` / `github`), and the subpath export is `@sapiom/tools/connectors`.
  - `connectors.google.token()` is removed. The OAuth token is resolved and injected server-side and is never returned to your run — use `connectors.google.authClient()` for the vendor SDKs, or `connectors.google.fetch()` for ad-hoc endpoints.

  **Changed**

  - `connectors.google.authClient()` still returns a real `google-auth-library` `OAuth2Client` for `googleapis` / `@googleapis/*`, but every request it makes is now redirected through the connectors proxy, so the Google token stays out of your run. `google-auth-library` remains an optional peer, loaded only when `authClient()` is called.

  **Added**

  - `connectors.google.fetch(pathOrUrl, init?)` — a generic proxied fetch for an endpoint not covered by a method or the vendor SDK.

  `connectors.google.drive.*` / `connectors.google.gmail.*` and `connectors.github.listRepos()` are unchanged apart from the namespace move.

- ccf480a: `database.create` no longer requires `duration`: a Sapiom Postgres is permanent (SAP-3100,
  SAP-3580). The backend made the database contract lifetime-free — `duration` is optional and
  ignored on receipt, the gateway no longer sells duration tiers or returns an `expiresAt`, and the
  served authoring primer tells every session "there is no lifetime to pick and no `duration` to
  pass" — but this client still declared `duration` as required and rejected a call without one
  before the request left the process, so an agent written to the served text failed to typecheck
  and to run.

  - `CreateDatabaseInput.duration` is optional and `@deprecated`; `create({})` and `create()` both
    work. A `duration` that is still passed is accepted for source compatibility and dropped rather
    than forwarded, since the platform ignores it. Nothing else about the request changes.
  - `DATABASE_DURATIONS` and `DatabaseDuration` stay exported, `@deprecated`, so existing callers
    compile.
  - `Database.expiresAt` and `Database.duration` are optional. Both are absent on a database created
    after SAP-3100 and are only echoed when the gateway still returns them for an older database.
    `DatabaseStatus` keeps `"expired"`, documented as never emitted for a new database.
  - The stub client accepts `database.create({})` and no longer synthesizes an `expiresAt`.
  - JSDoc and the `database` README describe a permanent, count-metered resource: a database holds one
    slot of the plan's database limit from `create` until `delete`.

- afa4569: Add `decisions.evaluate` — fixed-answer-set decisions with probabilities (yes/no `noul`, pick-one `choice`, rubric `score`) backed by a System One decision model through the Capability Router (`POST /v1/capabilities/decisions.evaluate`). Reachable as `ctx.sapiom.decisions.evaluate(...)` / `client.decisions.evaluate(...)`, importable from `@sapiom/tools/decisions`; the answers map is typed by the questions passed. Non-2xx responses throw `DecisionsHttpError`. The local stub answers every question in its type's shape (undecided) and rejects the rubrics the router rejects, so `run_local` runs unchanged; override it under the `decisions.evaluate` key.

  Results contain answers, token usage, and optional cost quote metadata, without model or provider identity. The optional request model remains supported.

- 0c6e945: Fix `agents.run`/`agents.launch` reporting a REFUSED DISPATCH — an unknown slug (404),
  input the engine's pre-gate rejects (400), a transport fault — by throwing an untyped
  error out of the calling step. Because a step throw feeds the engine's retry machinery,
  a coordinator dispatching several children by slug lost its whole run to one typo: the
  step retried a deterministic failure to `maxAttemptsPerStep` and then failed.

  The two entry points now report it according to what each returns:

  - **`run` resolves it as data** — `status: "rejected"`, `executionId: null`, and a
    structured `AgentRunError` (`{ code, message, status, details }`) whose `details`
    keeps the platform's own response body. Its result is already discriminated on
    `status`, and a coordinator treats "the child failed" and "the child never started"
    as one fact, so `if (result.status !== "completed")` stays the single branch and no
    try/catch is needed.

    `"rejected"` is deliberately narrow: it promises nothing is running, so it is used
    only when the platform's answer proves nothing was created (404, 400/422, 401/403).
    A 5xx, or a response lost after the platform accepted the request, may have created
    a child whose id never came back — those resolve `"unknown"` with a `null`
    `executionId`, so re-dispatch guidance stays safe.

  - **`launch` throws `AgentDispatchError`** (exported from the package root, with
    `.code`, `.status`, `.details`, and `.toRunError()`). It owes the caller a pausable
    handle, and a dispatch that created no child has none — a handle with a null
    `executionId` that cannot be paused on would misrepresent itself. Catch it and
    `fail()` the step. Uncaught it is an ordinary step throw, so it still retries to the
    cap; making it terminal-without-retry needs the engine's non-retryable error set to
    admit it, which is separate work. The error's `childMayExist` draws the same
    proven-vs-ambiguous distinction as the `"rejected"`/`"unknown"` split, so a `launch`
    caller can tell whether a retry is safe.

  `wait()` no longer throws. Hitting `timeoutMs` resolves `status: "timed_out"`; a status
  read the platform refuses, or one that keeps faulting, resolves `status: "unknown"`.
  Both keep `executionId`, because the run exists and can be checked on later. A
  transient 5xx, 408, 429 or transport fault is ridden out for a few consecutive polls
  before `"unknown"`, rather than spending the whole `timeoutMs` on doomed requests — and
  a single rate-limit answer no longer ends an hour-long wait.

  Of the three new statuses only `"rejected"` means nothing is running, so it is the only
  one on which re-dispatching is safe. `"unknown"` and `"timed_out"` name a child that may
  still be working — retry those with an `idempotencyKey` or not at all.

  **Breaking.** A refused dispatch used to throw out of `run`; it now resolves. If you
  branch on `status === "failed"`, change it to `status !== "completed"` — otherwise a
  rejected dispatch falls straight through that branch and feeds `output: null`
  downstream instead of failing loudly. The old surface documented `status` as
  `"completed" | "failed"`, so that spelling was the documented one. `launch` still
  throws, now with a typed error instead of a bare `Error`.

  Also breaking at the type level, and a no-op for code that already branches on
  `status !== "completed"`: `AgentRunResult.executionId` and `RunHandle.executionId` widen
  to `string | null` (a delayed `launch({ at })` handle now reports `null` rather than
  `""`), and `AgentRunResult.status` widens from `ExecutionStatus` to `AgentRunStatus`,
  adding `"rejected"`, `"unknown"` and `"timed_out"`. `RunHandle` still `extends
DispatchHandle`, so every handle you receive is pausable.

  `AgentRunSpec`, `AgentRunResult`, `AgentRunStatus`, `AgentRunError`, `AgentRunErrorCode`,
  `AgentRunHandle`, `AgentExecutionStatus` and `AgentDispatchError` are now exported from
  the package root, matching the `models` equivalents.

  In `createStubClient` (and so `run_local`), `agents.launch` resolves through the
  overrides — `agents.launch` then the shared `agents.run`, merged over the built-in
  defaults, matching `models.coding.launch`. It previously built a completed run
  unconditionally, so the try/catch the docs require was impossible to cover in a local
  test. A stubbed `{ status: "rejected" }` throws from `launch` and resolves from `run`,
  mirroring the real split; `{ status: "failed" }` covers a child that ran and failed, and
  the resume payload a paused step receives follows the stubbed status. A partial
  `{ status: "rejected" }` fills in a real `AgentRunError` (so `result.error.code` reads
  the same under the stub as in production), a function override returning a promise is
  awaited, and a delayed `launch({ at })` returns production's shape — `executionId: null`
  with a trigger correlation id.

- 85610db: Structured `llm.run` calls no longer fail silently when the token cap runs out before the answer (SAP-3280).

  Thinking tokens are spent out of `request.max_tokens`. A routed label may emit a `thinking` block before the forced tool call, so a cap sized for the answer alone can be exhausted mid-deliberation: the turn ends before the tool call is ever emitted, `structuredOf` correctly returns `undefined`, and the step throws a `TypeError` from destructuring it. Deliberation is longest on the hardest, most ambiguous inputs, so an under-sized cap passes every test and every easy case and then drops exactly the item that was worth the most.

  **`llm.run` now throws `LlmStructuredOutputTruncatedError`** when `output` was set and the turn stopped on `max_tokens` without a usable structured result — either no matching `tool_use` block came back (`reason: "no-tool-call"`) or the cap landed partway through the tool call, leaving an `input` missing a field the schema requires (`reason: "incomplete-input"`). The schema is walked to every depth — nested objects, array elements, `allOf` / `anyOf` / `oneOf` branches — so a cut inside `{ result: {} }` is caught, and `error.missingPath` names the first absent field as a path (`result.priority`, `items[1].score`); the message quotes it. An empty `input` is judged the same way: it throws when the schema requires anything and is returned when it requires nothing. The reason union is exported as `LlmTruncationReason`. The error names the tool, the cap the request carried, and the fix, and carries the verbatim `response`. It is exported from `@sapiom/tools`.

  Everything gated on that `stop_reason`, so nothing else changes: a truncated plain-text reply is still returned (it is readable, and bounding a reply on purpose is legitimate), an empty or partial structured result from a turn that ended any other way still reads as before, and a field the schema does not require is still the model's to omit.

  **Breaking:** if you already handled the empty structured result yourself, wrap the call and catch `LlmStructuredOutputTruncatedError` — `error.response` is the verbatim response you used to receive.

  **The examples now size the cap for thinking plus output.** The authoring skill's structured-output example and the `llm` JSDoc examples said `256` and `512`; every one now uses `4096` and says, next to the example, that thinking counts against the cap, that billing settles on the tokens actually produced, and that the cap is still not free — the gateway's admission weight scales with it. The skill also shows catching the error and `fail()`-ing the step, because the engine will otherwise retry the identical under-capped request.

## 0.38.0

### Minor Changes

- e32eb67: `browserAutomation`: document `BrowserSession.liveViewUrl` and add `liveViewMode`.

  - `liveViewUrl` is an interactive live view of the session's browser that opens on any device.
    It is meant for handing a step the agent should not do itself — a sign-in, a one-time code, a
    payment confirmation — to a person, who acts inside the same session so the agent resumes over
    `cdpUrl` with cookies intact. The link works for as long as the session does and anyone holding
    it can act in the browser, so treat it like a credential. Absent from Local Run stub sessions.
  - `BrowserSession.liveViewMode` reports the lifetime of that link; `"persistent"` means it works
    for as long as the session does.

- ca1580c: Support configurable browser session idle timeout and maximum duration.

## 0.37.0

### Minor Changes

- 6e5e2e1: Add Google and GitHub capabilities to `ctx.sapiom`, with credentials injected by the gateway:

  - `google.token()` — a short-lived Google bearer for the tenant's connected account.
  - `google.authClient()` — a `google-auth-library` `OAuth2Client` that mints and refreshes its token through the gateway, so it drops straight into `googleapis` and the `@googleapis/*` clients. `google-auth-library` is an optional peer dependency, loaded only when `authClient()` is called; a token-only integration needs no extra dependency.
  - `google.drive.shareFile()` / `google.drive.uploadFile()` and `google.gmail.sendEmail()` — Drive and Gmail actions execute server-side in the gateway, so the Google token never reaches agent code.
  - `github.listRepos()` — list repositories for a connected GitHub account.

## 0.36.1

### Patch Changes

- 4c9bafb: Stop restating the platform rules in npm-shipped files; point at the served copy
  and stamp the pointer (SAP-3181).

  The rules that are true of Sapiom regardless of the installed SDK — one-off call
  vs agent, the capability catalog, database lifetime, trigger kinds, App Links,
  which capability calls an LLM, composing deployed agents, platform vocabulary —
  are served by the Sapiom API at `GET /v1/agents/authoring-rules`. Every copy
  this repo used to ship of them was frozen at publish or scaffold time and could
  never be corrected; that is how the 7-day database claim and the two-kind
  trigger list reached customers.

  - The `sapiom-agent-authoring` skill's platform chapters are now a short
    summary plus a pointer to the served section, bracketed by
    `<!-- section: … -->` markers so a Studio session can splice the served text
    in. The authoring mechanics (step model, directives, `ctx.shared`,
    pause/resume, stubs) are unchanged.
  - Every scaffolded `AGENTS.md` (both `@sapiom/agent-core` templates, the
    `@sapiom/cli` template and all gallery examples) and `examples/AUTHORING.md`
    carry a one-paragraph pointer and a stamp:
    `<!-- sapiom-authoring-rules release=… digest=… -->`.
  - `@sapiom/tools`' JSDoc on the `model` field of `llm.run`, `llm.submit`,
    `models.run` and `models.coding.run` points at the served rule instead of
    restating it.
  - `sapiom_dev_agents_check` reads the stamps in the project's `AGENTS.md` and
    skill, makes one best-effort anonymous read of the served endpoint's
    `X-Sapiom-Content-*` headers, and warns when a stamp differs from the served
    copy. No stamp means no request; unreachable means no warning. The wording is
    "differs from", never "older than" — digests do not order.
  - `@sapiom/agent-core` exports the stamp vocabulary
    (`AUTHORING_RULES_*`, `parseAuthoringRulesStamp`,
    `renderAuthoringRulesStamp`, `authoringRulesDriftWarning`), and
    `node scripts/authoring-rules-stamp.mjs --from-served` moves every stamp in
    the repo to the current release at once.

## 0.36.0

### Minor Changes

- 6ab81d9: Coding runs and model runs take an optional `deadlineMinutes` — how long you're willing to wait — sent on the wire as `deadline_minutes`. It is the deadline half of the label + deadline vocabulary: you state the kind of call (`model`) and how long you can wait, and the platform derives the billing lane from that rather than you naming one. **In this release the field is accepted and sent on the wire only; lane derivation lands in a later platform release, so a deadline does not yet change how a run is dispatched or priced.** Omitting it is unchanged behavior — the key never reaches the wire and the run dispatches immediately.

  `RunStatus` and `ModelRunStatus` gain `awaiting_capacity`, the non-terminal state a deferred run reports while it waits for a lane. `run()` and a `launch()` handle keep polling through it rather than resolving with no result, and `wait()`'s default poll budget now widens to cover the deadline you asked for (an explicit `timeoutMs` still wins). While a run is parked, polling backs off — doubling up to a minute between checks — and returns to the caller's interval as soon as the run is moving, so a long deadline costs a few hundred requests rather than thousands.

  Note for consumers who `switch` exhaustively over `RunStatus` or `ModelRunStatus`: a new union member is a compile error against a `default: assertNever(status)` arm. Handle `awaiting_capacity` as non-terminal — the run is still in flight.

- 7eb17c5: `llm`: the session deferred lane now exports its resume-boundary contract from the package root, matching the async lane (SAP-3184).

  A step paused on `llm.createSession(...)` and resumed on `LLM_SESSION_READY_SIGNAL` receives an `LlmSessionReadyPayload` as input — an `LlmSession` narrowed to the two shapes the engine delivers: `state: "ready"` (hand it to `callSession`; `baseUrls` carries the session-scoped URLs when reported), or `state: "failed"` with the gateway's structured reason (`deadline_exhausted`, `grant_mint_failed`, `session_ready_failed`, `session_unsupported`). Validate it at the resume boundary with `llmSessionReadySchema.parse(...)`, which throws `LlmSessionReadySchemaError` on a malformed payload — the same shape of API as `llmRouteResultSchema` / `LlmRouteResultSchemaError`. All three are importable from `@sapiom/tools` with no subpath.

  Also re-exported from the root while closing the same gap: the `LlmSession` and `LlmSessionState` types, `RoutingLabel` and `ModelLabel`, and the serving-disclosure reader `readDisclosure` with its `LlmDisclosureResult` type. Purely additive — no existing export changes shape or name.

## 0.35.0

### Minor Changes

- 5808e8f: `contentGeneration`: an async image or video job that terminally FAILS is now distinguishable from one that is merely slow (SAP-3097).

  **`wait()` fails fast — live in this release.** Every non-OK poll response used to be treated as "still generating", so a job that failed in three seconds burned the caller's whole `timeoutMs` and then threw `Image generation did not complete within 300000ms` — the opposite of what happened. `wait()` (and `video.create`, which polls the same way) now reads the queue's terminal state and throws the new `ContentGenerationFailedError` as soon as the job fails, carrying `requestId` and the provider's own `providerError`. A plain `Error` about the timeout now means only what it says: the job was still running when you stopped waiting. `ContentGenerationFailedError` is exported from `@sapiom/tools`.

  A transport blip still keeps polling. A non-OK result poll is ambiguous on its own, so it is disambiguated against the status endpoint, and anything short of an explicit terminal marker keeps the poll going.

  **`generationError` on the resume payload — a type, populated by the platform.** `ImageResultPayload` and `VideoResultPayload` outputs gain `generationError?: string`. A terminal provider failure has been arriving on `storageError` — the field documented as "persisting this output failed" — so a resumed workflow step concludes storage broke when in fact nothing was ever generated. The platform sends one field or the other, never both, so a step can branch without string-matching a message.

  Nothing in this package produces `generationError`; it appears on the wire once the corresponding gateway change is deployed, and a step running against an older gateway still sees a generation failure on `storageError`. Check `generationError` first and fall back to `storageError` — that reads correctly on both sides of the deploy.

  The type is also what makes `VIDEO_RESULT_SIGNAL`'s documented "carries the result either way (ready OR failed)" contract expressible; the payload previously had nowhere to put the failure. `IMAGE_RESULT_SIGNAL` carries the same contract.

### Patch Changes

- 44d7f76: Document `images.launch` in the content-generation README: the launch handle, `wait()` and its 2min/2s defaults, `IMAGE_RESULT_SIGNAL`, `ImageResultPayload`, and when to prefer `launch` over `create`. The async image path shipped in 0.25.0 with no README coverage. Also corrects the pause/resume snippets in both the image and video sections — `defineStep`'s `pause` requires `signal` and `resumeStep` and belongs on the pausing step, and the pause/resume helpers are imported from `@sapiom/agent`.

## 0.34.0

### Minor Changes

- 41ce013: `contentGeneration` gains public model-alias maps and `select`, the capability-based model chooser.

  New `IMAGE_MODELS` / `VIDEO_MODEL_ALIASES` maps (plus the `KnownImageModel` / `KnownVideoModelAlias` types) carry the public semantic model aliases — `"flux-fast"`, `"veo3-fast"`, … — which are the supported input for `model`. `ImageCreateInput.model` is retyped from bare `string` to `LiteralUnion<KnownImageModel>` for editor autocomplete.

  **Non-breaking.** Both `model` fields stay literal-union-widened to `string`, so an existing raw-provider-id pin keeps compiling and keeps working, and a newly-cataloged alias works before the SDK catches up. No client-side validation is added — the platform catalog stays the authority. Raw provider ids (and the `VIDEO_MODELS` map that lists them) are now documented as **deprecated**: still supported today, to be removed in a future release.

  New optional `select` on both image and video inputs, forwarded on the request body only when set and honored when `model` is omitted. It is typed per media type: `VideoSelect` accepts `requires: ("audio" | "lipsync" | "referenceImage")[]`, `ImageSelect` prohibits `requires` outright (no image model declares a capability tag, so the option could only narrow to zero candidates), and both accept `prefer: "cheapest"`. Asking an image call for `requires` is therefore a compile error rather than a request that can only fail. `MediaSelect` is the shape the two share, and is accepted by both inputs — for code generic over image and video. The response (and both launch handles) now type `preferSatisfied` alongside `resolvedModel`; for the async paths it is threaded from the submit handle, and it is omitted entirely unless a preference was requested.

## 0.33.0

### Minor Changes

- 6fb3273: **Breaking (type-level):** `ModelRunOutcome.costUsd` is now `number | null`.

  The platform doesn't report a cost estimate for every run, so `costUsd` could
  already arrive as `null` at runtime — the published type said `number` and left
  no room for it.

  Under `strictNullChecks`, code that does arithmetic on or formats
  `result.costUsd` now fails to compile until it guards (`outcome.costUsd ?? 0`,
  or skip the row). Read-only and logging code is unaffected, and nothing changes
  at runtime for a run that does report an estimate.

  `costUsd` is an estimate, not a billed amount; don't reconcile invoices against
  it.

### Patch Changes

- db81e32: Step code can now tell a local trace from a deployed run, and the stub Postgres DSN no longer points at a host that might answer.

  `AgentExecutionContext` gains `isLocalTrace?: boolean` — `true` under `run_local`, and set by nothing else. The deployed step runner does not set it, so `input.dryRun ?? ctx.isLocalTrace` reads as live in production; the name is qualified precisely because that absence is load-bearing.

  Use it for the I/O `run_local` cannot stub — a raw Postgres socket, third-party HTTP, any client holding its own connection. Resolve it once in the entry step and carry it in `ctx.shared`, since `input` downstream is the previous step's output:

  ```ts
  // entry step
  const dryRun = input.dryRun ?? ctx.isLocalTrace ?? false;
  ctx.shared.set("dryRun", dryRun);
  ```

  An explicit `{ "dryRun": false }` still forces the live path. Capability calls (`ctx.sapiom.*`) are already stubbed locally and need no guard.

  Separately, the stub `database.get` / `database.create` DSN now uses a host in the reserved `.invalid` TLD (RFC 6761) instead of `localhost`. A template that dialed the old DSN reached whatever Postgres happened to be listening on the author's own machine and failed with an opaque TLS error; it now fails at name resolution on any conforming resolver. Treat this as a backstop rather than a guard — a resolver that hijacks NXDOMAIN can still return an address — and gate the dial on `ctx.isLocalTrace`.

- 9165f18: `model` JSDoc on the llm and models specs no longer suggests pinning `smart` — it is the default, so pinning it does nothing. The hover text now says to omit `model`, and to pass a size label only when picking a class deliberately.

## 0.32.1

### Patch Changes

- cfa6598: Two `run_local` stub fixes, both needed for a template that reads structured output to trace its graph locally.

  **`llm.run` now honors `LlmRunSpec.output`.** `output` forces a tool call on the real surface, so a stub that always answered with a text block made `structuredOf` read `undefined` under `run_local` for code that gets a value in production. Any step that (rightly) refuses to invent a value therefore failed locally for the wrong reason. The stub now returns a `tool_use` block named after `output.name`, carrying a minimal placeholder built from `output.schema` — required properties only, one element per array, the first `enum` member, `minimum`/`minItems` respected. A step that branches on the actual value should still override `llm.run` in its stub file.

  **Sandbox handle methods that returned nothing now return their real shape.** `deployPreview`, `createPublicUrl`, `uploadFile` and `uploadDir` had no stub default, so an unoverridden call resolved to `undefined` and the caller dereferenced it — `deployPreview(...).status` threw `Cannot read properties of undefined` rather than reporting a missing stub. These are the handle methods `examples/` actually calls.

## 0.32.0

### Minor Changes

- 065c9ca: `contentGeneration.images` / `contentGeneration.video`: `ImageCreateInput` and `VideoCreateInput` gain an optional `idempotencyKey` — a caller-supplied string forwarded verbatim as a top-level request field across the sync `create` and async `launch` paths. On platform deployments with content-generation idempotency support, keys are limited to 255 characters and repeated requests with the same per-tenant key return the existing generation. The SDK does not validate or deduplicate the key; deployments without platform support may ignore it.

## 0.31.0

### Minor Changes

- d7d480a: `models.run`: `ModelRunOutcome` gains an optional `warnings` array surfacing routing/honesty warnings when the platform reports them on the run result — e.g. a supplied `model` value the platform didn't recognize, which (with the SAP-2765 platform-side change) routes via the platform default instead of being silently dropped. Treat absent as no warnings.

## 0.30.0

### Minor Changes

- 5a8eeea: Execution results now expose the server's serving disclosure, in SKU vocabulary — plus structured-output and routing-label ergonomics for `llm.run`. Reissues #673 under the corrected disclosure contract (`servedClass`/`lane`, not the earlier draft's `servedModel`/provider `costUsd`).

  - `models.run` (`ModelRunOutcome`) and `models.coding.run` (`CodingRunOutcome`): new optional `servedClass` + `lane` (wire `served_class`, `lane`) — the billing class (size) the run's label resolved to and the lane it executed in. Never a model or provider id. `undefined`/`null` on older servers or when coding cannot observe it — never fabricated.
  - `llm.run` / `llm.redeem` / `llm.callSession`: new `LlmDisclosure` type describing the `served_class` / `lane` fields the server injects top-level into raw `/v2` non-streaming response bodies, plus a `readDisclosure()` helper returning the camel-cased `LlmDisclosureResult`. The response `model` field is unchanged and keeps echoing the requested label.
  - `llm.run` gains an optional `output: { name, schema }` field — the blessed tool-calling pattern for structured output, automated: it appends a forced tool call to the request and forces `tool_choice` onto it. `run`'s return type is unchanged either way (still the verbatim response); read the parsed value with the new `structuredOf()` helper. A new `textOf()` helper reads the plain-text reply, correctly skipping a `thinking` block that may precede it.
  - `model`/`label` fields across `llm.run`, `llm.submit`, `llm.createSession`, `models.run`, and `models.coding.run` are now typed as a soft union (`"smart" | (string & {})`, lint-safely spelled) for autocomplete, with JSDoc settled on "routing label" terminology: omit to let the platform choose, `"smart"` if you must pin, a raw provider model id is never honored.

  All additions are optional: existing consumers compile and run unchanged. On results from older servers the mappers and `readDisclosure` return `servedClass`/`lane` as `null` (unknown).

### Patch Changes

- 5a8eeea: `sapiom-agent-authoring` skill: teaches the LLM call-surface rule from step
  code (`llm.run` one-shot vs `models.run` platform-driven loop vs `agents.run`
  deployed-agent dispatch, with a worked example against the "reply with only
  JSON" + string-parsing mistake) and settles the platform's naming
  conventions (the overloaded "agent"/"run"/"task"/"session"/"dispatch" terms,
  and "label" as the author-facing term for a `model:` value). Synced across
  the canonical source, both scaffold templates, and the Claude Code plugin
  copy. `@sapiom/tools`: corrected stale `agent.run`/`agent.coding` naming in
  `models/index.ts`'s doc comments — the actual exported namespace is
  `models`.

## 0.29.0

### Minor Changes

- 04b7df5: Expose structured `CodingRunHttpError` details for failed coding requests and clarify repository-handle usage.

  Add guidance for handling deterministic coding-repository failures.

## 0.28.1

### Patch Changes

- aa7874b: content-generation (stub): `images.launch` / `video.launch` now also honor the sync verb's override key (`contentGeneration.images.create` / `contentGeneration.video.create`), so a step that moves from `create()` to `launch()` — the documented fix for long-running fan-outs — keeps its stub instead of silently falling back to the built-in default. Precedence: `<ns>.launch` (the call you wrote) wins, then `<ns>.create`, then the legacy `<ns>.run` spelling, which stays honored for back-compat (contentGeneration has no `run` method, but the key resolved before this release). Internally the four inlined media stub payloads collapsed into shared `stubImageResult` / `stubVideoResult` factories, so the `create` and `launch` defaults can no longer drift apart.
- 9544a0f: content-generation (stub): the `images.launch` / `video.launch` stubs no longer post-mutate `resolvedModel` onto the resolved result. Previously a frozen caller override under `contentGeneration.images.launch` / `contentGeneration.video.launch` threw a `TypeError`, and a non-frozen one had its `resolvedModel` silently clobbered by `input.model ?? "stub-model"` with the caller's object mutated in place. Now the fallback factory sets it, and the launch paths stamp it onto a **copy** of the resolved override — mirroring the routed client's `withDispatchCost` — so a caller-supplied override wins verbatim and is never touched, while `handle.resolvedModel`, `(await handle.wait()).resolvedModel`, and the durable resume payload always agree (when the override omits the field, all three fall back to `input.model ?? "stub-model"`, exactly like the routed path).

  Also: `toImageResumePayload` / `toVideoResumePayload` now omit `resolvedModel` instead of emitting an own key with value `undefined` when the input lacks it (mirroring the adjacent `cost` guard and the real webhook resume shape), and `MediaCostEnvelope` / `MediaResumeFields` are now named type exports of the package root alongside `VideoResultPayload` / `ImageResultPayload`.

  Docs: the content-generation README's storage example uses `count` (not the deprecated `numImages`), its `VideoResultPayload` block now shows the `resolvedModel` / `cost` resume metadata and `downloadUrlUnavailable`, and the cost-envelope section documents `cost.reference` and the out-of-band settled amount (`GET /v1/transactions/:id/costs`). The 0.27.0 changelog entry retroactively documents the `VIDEO_MODELS` deprecation that shipped with the video repoint.

- f70909f: models (stub): `models.launch` now honors the documented override keys. It previously resolved only the stale `agent.launch` / `agent.run` spellings — stranded by the agent→models half of the #167 rename — so a `models.launch` or `models.run` override was silently ignored by `launch()` (only `run()` honored `models.run`) and the built-in default was returned instead. `launch()` now consults `models.launch` > `models.run` > legacy `agent.launch` > `agent.run`; the legacy spellings stay honored for back-compat but now add a warning to the `warnings` sink (they sit one character from the unrelated `agents.*` namespace).

  The launch path also merges the override **over** the built-in defaults instead of using it verbatim: a partial stub (e.g. `{ "output": "..." }`, the documented minimal shape) keeps `status` / `error` / `result` filled so `handle.status()` works and the resume payload stays schema-valid; a function override returning a Promise is awaited; and an author-supplied `runId` is preserved across `wait()` and the resume correlation (in the real client `run()` _is_ `launch().wait()`, so both paths agree on the id). `models.run()` is unchanged (verbatim, as before).

## 0.28.0

### Minor Changes

- b768b18: content-generation: surface the E4 neutral param vocabulary on the SDK (SAP-2579)

  `contentGeneration.images.create` / `.launch` and `contentGeneration.video.create` / `.launch` now
  accept the neutral params as first-class typed fields — images: `aspectRatio`, `count`, `seed`,
  `negativePrompt`, `referenceImage`, `outputFormat`; video: `aspectRatio`, `resolution`, `duration`,
  `audio`, `seed`, `negativePrompt`, `referenceImage` — plus a `passthrough` escape hatch. The router
  validates each against the chosen model **before payment** and maps it to that model's provider
  format, so a caller can write `video.create({ prompt, aspectRatio: "9:16", audio: true, duration: 10 })`
  without any provider-specific param names. `numImages` and `params` keep working, now `@deprecated`
  in favour of `count` and `passthrough` (not drop-in aliases — the merge order is `params` < neutral
  fields < `passthrough`). New exported types: `AspectRatio`, `Resolution`, `OutputFormat`.

### Patch Changes

- beb0f6f: content-generation (stub): the offline `contentGeneration.images.create` and `video.create` stubs now
  return `resolvedModel`, matching the required `ImageGenerationResult` / `VideoGenerationResult` type and
  the real routed backend (which always echoes it). Previously the sync `create` stubs omitted the field
  behind an `as …Result` cast, so code reading `result.resolvedModel` under the stub got `undefined` while
  the type promised a `string`. The `launch` stubs already set it; this brings `create` in line
  (`input.model ?? "stub-model"`).

## 0.27.1

### Patch Changes

- 07a09c9: content-generation: `resolvedModel` is now optional on the durable workflow-resume payload — the backend omits it for uncataloged models (SAP-2650).

  `MediaResumeFields.resolvedModel` (shared by `VideoResultPayload` / `ImageResultPayload`) is now `resolvedModel?: string`. A real webhook-driven resume can legitimately arrive without it: for a non-cataloged model the gateway deliberately refuses to thread caller-controlled free text through this field on the resume payload (a stray `\n` would crash `fetch`, and the field would be spoofable), so it omits it best-effort — see SAP-2650.

  `resolvedModel` stays **required** everywhere the routed backend always echoes the alias (verbatim even for an uncataloged raw id): `VideoGenerationResult` / `ImageGenerationResult` and the sync / poll / launch handles are unchanged. Only the resume payload contract relaxes; `toVideoResumePayload` / `toImageResumePayload` keep emitting it from the (still-required) result field.

## 0.27.0

### Minor Changes

- 2b133e2: content-generation: surface the SAP-2576 per-generation cost envelope + `resolvedModel` across every media-result path

  Consumers (e.g. a platform re-billing generations to its own customers) can now price a generation without a second API call, consistently across synchronous image calls, polled results, launch handles, AND durable workflow resumes:

  - New `MediaCostEnvelope` (`estimateUsd` inline + the settled charge out-of-band via `cost.reference`) and `resolvedModel` on `ImageGenerationResult` / `VideoGenerationResult` and the `images.launch` / `video.launch` handles.
  - `resolvedModel` is **required** (the routed backend always echoes it — a cataloged raw id reverse-maps to its alias, an uncataloged one is echoed verbatim), matching the backend SAP-2576 contract. `cost` stays optional (quote/reference are best-effort).
  - The durable resume payload (`VideoResultPayload` / `ImageResultPayload`, via `toVideoResumePayload` / `toImageResumePayload`) now carries `resolvedModel` + `cost` (new shared `MediaResumeFields`), so a workflow step that bills in the **resumed** step — after generation — can still read `cost.reference`.
  - For video the envelope resolves at submit and is threaded from the dispatch handle onto the polled result (the gateway's queue passthrough carries neither).

  > Companion (backend): the Fal workflow-resume producer must emit `resolvedModel` + `cost` in the resume payload JSON for real webhook-driven resumes to carry them; the SDK mapper covers local stubs/tests only.

- beb3139: content-generation: route `video.create` / `video.launch` through the `/v1/capabilities/content.generation.video` router (SAP-2575)

  Video verbs now submit through the shared capability router (like images), so the SDK no longer builds the gateway-direct `/run/<model>` URL: `model` is a request-body field the router's adapter resolves server-side (a semantic alias like `"veo3-fast"`, or a raw provider id, defaulted when omitted), and authentication rides the `/v1` guard's `x-api-key` header. The public `video.create` / `video.launch` surface and the submit-then-poll-to-completion behavior are unchanged.

  With aliases resolving from the SDK, the `VIDEO_MODELS` raw-provider-id constants are now `@deprecated`: a pinned `VIDEO_MODELS.veo3Fast` keeps working (the adapter passes an already-resolved id straight through), but new code should pass the semantic alias (`"veo3-fast"`, `"kling-standard"`, …) directly to `model`.

  **Breaking — video's base URL moves to Core.** Video now resolves its base URL from Core like every other routed capability (`resolveCoreBaseUrl()` → `SAPIOM_BASE_URL` ?? `SAPIOM_API_URL` ?? `https://api.sapiom.ai`):

  - The content-generation-specific `SAPIOM_CONTENT_GENERATION_URL` override is **no longer read** for video — set **`SAPIOM_BASE_URL` / `SAPIOM_API_URL`** instead.
  - Any explicit `baseUrl` passed to `video.create` / `video.launch` must now point to **Core** (e.g. `https://api.sapiom.ai`), **not the Fal gateway**. A Fal-gateway URL here will now hit the wrong host.

## 0.26.2

### Patch Changes

- 9199d22: Align the `llm` capability's JSDoc label examples with the public Router
  taxonomy (`smart`, `small`, `medium`, `large`).

  The previous examples referenced model-name labels — `m2.7` (no longer a
  routable `/v2` label; copying that example now yields a `400`), `minimax-m3`,
  `sonnet`, `haiku`. The user-facing contract for the Router is the smart /
  size-tier label set, so the docstrings and inline examples now show those.
  No runtime behavior change: `model` / `label` remain free-form strings
  validated by the gateway.

## 0.26.1

### Patch Changes

- 1ac32ef: Keep public sandbox and routed-capability documentation provider-neutral while preserving required compatibility identifiers.

## 0.26.0

### Minor Changes

- cc1ac0c: file-storage: add `fileStorage.getPublicUrl(fileId)` — a pure helper that builds the durable, unauthenticated `/public/:id` permalink (the gateway re-signs a fresh URL on each hit), so callers can email or embed a link for an external recipient instead of a ~15-min presigned URL.

  content-generation: add `downloadUrlUnavailable?: boolean` to `ImageResultPayload` / `VideoResultPayload` outputs, so a resumed step can tell "URL omitted, re-fetch from fileId" from "no asset".

  Both are additive; no breaking changes. (Releases the changes merged in #504.)

## 0.25.0

### Minor Changes

- 27a1079: `contentGeneration.images.launch` — a dispatchable async surface for image generation, mirroring
  `video.launch`.

  The routed synchronous `images.create` holds its HTTP request open for the full generate+store,
  which meets Core's 30s router cap: a concurrent fan-out (`Promise.all` over N rows) drove every
  request in the batch past 30s, so the whole step 503'd on every retry. The backend already supported
  async image dispatch (`dispatch: 'async'`, SAP-1802) over the same fal-queue → webhook → resume rail
  as video, but the SDK never exposed it.

  `images.launch` submits with `dispatch: 'async'`, forwards the workflow resume token, and returns an
  `ImageLaunchHandle` (`requestId`, `dispatch`, and an inline `wait()`) — so the submit returns as soon
  as the job is enqueued and the 30s wall no longer applies. Pass the handle to
  `pauseUntilSignal(handle, { resumeStep })` to suspend a workflow step until the image is ready, or
  `await handle.wait()` to poll inline. Also exported: `IMAGE_RESULT_SIGNAL`, the `ImageResultPayload`
  shape a resumed step receives, and `toImageResumePayload`. `images.create` is unchanged. No backend
  change is required — the async completion→resume path is media-agnostic.

## 0.24.0

### Minor Changes

- a1e0e4f: Add `database.list()` to the `database` capability — a thin, read-only listing over `GET /v1/databases` that returns every database you own, each with connection credentials. It never creates, mutates, or removes anything. Use it to discover a handle you (or another of your workflows) already provisioned before deciding whether to reuse it. Available on the client (`sapiom.database.list()`) and as an ambient function (`import { database } from "@sapiom/tools"`).

## 0.23.0

### Minor Changes

- 55cde7f: Add the `browserAutomation` capability with sessions, screenshots, and identity management:

  - `browserAutomation.sessions.create()` — open a browser session; returns a `BrowserSession` with a CDP WebSocket (`cdpUrl`) for Playwright/Puppeteer.
  - `browserAutomation.sessions.createWithIdentity({ identityId })` — open a session pre-authenticated with a stored identity.
  - `browserAutomation.sessions.close(sessionId)` — close a session and settle its billing; returns a `SessionSettlement` with `capturedAmountUsd` and `creditsUsed`.
  - `browserAutomation.screenshot(input)` — one-shot screenshot (`url` required, billed at `$0.01`) or session-mode screenshot (`sessionId` provided, no per-call charge). The returned `url` is an absolute hosted image URL.
  - `browserAutomation.withSession(fn, opts?)` — the recommended pattern: opens a session, invokes `fn(activeSession)`, and always closes in a `finally` block so sessions never leak at the $1.00 ceiling. The `activeSession` carries all `BrowserSession` fields plus a session-bound `screenshot` convenience.
  - `browserAutomation.identities.create(input)` — store credentials for automatic login during sessions (free).
  - `BrowserAutomationHttpError` (`{ status, body }`) — thrown on non-2xx responses; re-exported from the barrel.
  - `"./browser-automation"` subpath export added to `package.json`.
  - `createStubClient()` wires a deterministic `browserAutomation` stub for every operation, including `withSession` invoking `fn` with a stub `ActiveSession`.

## 0.22.1

### Patch Changes

- 5f875de: Accept synchronous video responses and status-URL-only asynchronous handles from content-generation providers.

## 0.22.0

### Minor Changes

- 68d2352: New `llm` capability — routed LLM calls through the gateway's `/v2` routing front-end: `llm.run` (synchronous `POST /v2/anthropic/v1/messages`; `model` names a Sapiom routing label (omit for the account's `default_label`), capacity-aware with per-label never-fail fallback, billed against the caller's Sapiom API key at the edge), `llm.submit` (deferred-start `POST /v2/route/async`; returns a pausable `DispatchHandle` that grants a single-use link when capacity frees), and `llm.redeem` (spend the granted link). Exported on the client (`ctx.sapiom.llm`), the barrel, a `./llm` subpath, and the stub client.

  Sessions (Surface B, `/v2/sessions`) — the REST resource replacing the async+grant lane: `llm.createSession` (reserve deferred capacity from a plain JSON body: `label`|`model`, `deadlineMinutes`, `budget{maxTokens, ttlMinutes}`, optional webhook; returns a pausable `LlmSessionHandle` firing `LLM_SESSION_READY_SIGNAL`), `llm.getSession` (poll `pending → ready → active → expired|exhausted|failed`), `llm.callSession` (REPEATABLE drop-in calls against the session-scoped Anthropic/OpenAI paths with the normal Sapiom credential — no single-use token; ends with clean `session_expired`/`session_exhausted` terminals), and `llm.releaseSession` (early release). `submit`/`redeem` keep working until the migration completes. Stubbed in the stub client.

## 0.21.0

### Minor Changes

- d00b9e3: Add `speech` capability: text-to-speech, sound effect generation, and voice listing.

  - `speech.textToSpeech.create({ text, voice?, storage?, params? })` — generate speech audio from text. Returns `url`, `expiresAt`, and `fileId` (when `storage` is passed).
  - `speech.soundEffects.create({ text, durationSeconds?, storage?, params? })` — generate a sound effect from a text prompt.
  - `speech.voices.list()` — list available voices (returns `voiceId` and `name` per entry).
  - `SpeechHttpError` — error class (with `status` and `body`) thrown on non-2xx responses, re-exported from the barrel.
  - Subpath export `@sapiom/tools/speech` available for direct imports.
  - `storage` param on `textToSpeech.create` and `soundEffects.create` persists audio to Sapiom file storage; the result carries `fileId` for durable retrieval via `fileStorage.getDownloadUrl(fileId)`.

## 0.20.1

### Patch Changes

- ebb0342: Forward activity-trace context on capability and model calls. `Attribution` gains `activityTraceId`, `parentSpanId`, `executionId`, and `stepOrder` — emitted as `x-sapiom-activity-trace-id` / `x-sapiom-parent-span-id` / `x-sapiom-execution-id` / `x-sapiom-step-order`, and read ambiently from the matching `SAPIOM_*` env vars (`attributionFromEnv`) — so calls nest under the calling run and step. Applied once at the shared transport, so every capability inherits it.

  `activityTraceId` is deliberately a **separate field/header from `traceId`**: `traceId` (`x-sapiom-trace-id`) remains the Core transaction trace, while `activityTraceId` (`x-sapiom-activity-trace-id`) is the client-minted activity/execution trace — kept apart so the two never collide on one header.

  Deprecates `agentName`, `agentId`, and `traceExternalId` (a free-form label / legacy correlation field). They still forward for backward compatibility.

## 0.20.0

### Minor Changes

- 4cf0156: Forward activity-trace context on capability and model calls. `Attribution` gains `parentSpanId`, `executionId`, and `stepOrder` — emitted as `x-sapiom-parent-span-id` / `x-sapiom-execution-id` / `x-sapiom-step-order`, and read ambiently from `SAPIOM_PARENT_SPAN_ID` / `SAPIOM_EXECUTION_ID` / `SAPIOM_STEP_ORDER` (`attributionFromEnv`) — so calls nest under the calling run and step. Applied once at the shared transport, so every capability inherits it.

  Deprecates `agentName`, `agentId`, and `traceExternalId` (a free-form label / legacy correlation field). They still forward for backward compatibility; prefer `traceId` plus the new fields.

## 0.19.0

### Minor Changes

- e446a4a: Align the memory surface to the v1 wire contract: `MemoryMetadata` is a flat scalar map (`string | number | boolean`), retrieval `strategy` is `semantic | keyword | hybrid`, and the offline stub mirrors the wire's runtime rejections for invalid metadata shapes and strategy values (400s). Docs now recommend namespace-first modeling for always-filtered dimensions.

## 0.18.0

### Minor Changes

- afc77e3: Add a READ-ONLY `vault` namespace (`vault.list/get/getMany/getAll` + `ctx.sapiom.vault`) against the vault gateway's v2 API. List returns key names only; get maps a 404 to `null`. No set/delete by decision (SAP-1471) — writing secrets stays in the dashboard / `@sapiom/core` `VaultAPI`.

## 0.17.2

### Patch Changes

- 41e9ecd: Add sandbox preview primitives to the `sandbox` capability.

  - `deployPreview({ source, build, start, port, env })` triggers the server-side deploy op and returns the live preview URL. `source` is either a local upload or a Sapiom git repository (`{ kind: 'git', repo, ref? }`), so an in-process caller with an existing repo can deploy in one call.
  - `uploadDir(localDir, { ignore })` ships a local directory to the sandbox (ignore-aware walk), the companion to the upload source.
  - Renames `createPreview` to `createPublicUrl` — the method exposes a sandbox port at a public URL and is not a 1:1 wrapper of any single provider's naming.

## 0.17.1

### Patch Changes

- 7fa17d1: Align agent run and schedule requests with the current API endpoints. This also fixes `@sapiom/tools` `schedules` operations (create/list/get/cancel), which were targeting an outdated endpoint. Public function signatures are unchanged.

## 0.17.0

### Minor Changes

- aee376a: Emit `capability.call` usage analytics from the capability transport via `@sapiom/analytics-core`.

  Every capability HTTP call now enqueues one `capability.call` event at the transport choke point, carrying the capability path/name (the routed capability id, e.g. `web.scrape`, or the request path), the request URL path (query strings and fragments are stripped, never recorded), HTTP status, duration, request size, and the transport's attribution fields (agent, trace, metadata). Request and response bodies are never captured. The emitted `sdk_version` comes from a build-time constant generated from package.json, so it survives bundling.

  Analytics ships dark: unless a collector endpoint is configured the emitter is a silent no-op — zero network calls, zero disk writes. Events are enqueued synchronously and delivered in background batches, so nothing is ever awaited, thrown, or slowed on the call path; capability behavior is byte-identical with telemetry on, off, or the collector unreachable. Opt out any time with `SAPIOM_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`.

  Adds `Sapiom.shutdown(): Promise<void>` (additive): flushes buffered events and detaches the emitter's process exit hook. Call it once per client in hosts that construct many clients per process (e.g. an engine worker creating a per-execution client) so exit hooks don't accumulate; it's idempotent, never rejects, resolves immediately when there's nothing to release, and covers clients derived via `withAttribution` (the stub client implements it as an immediate resolve).

### Patch Changes

- Updated dependencies [3f25008]
- Updated dependencies [55462b3]
  - @sapiom/analytics-core@0.2.0

## 0.16.0

### Minor Changes

- cc1261e: Rename the composition SDK to **agents** and the coding/LLM capability to **models**.

  **Breaking — the package names changed. Install the new names; the old ones are deprecated.**

  - Packages: `@sapiom/orchestration` → `@sapiom/agent`, `@sapiom/orchestration-core` → `@sapiom/agent-core`, `@sapiom/orchestration-runtime` → `@sapiom/agent-runtime`. (`@sapiom/create-orchestration` is retired — scaffold with the CLI or the developer MCP.)
  - API: `defineOrchestration` → `defineAgent`; `Orchestration*` types/errors → `Agent*`.
  - `@sapiom/tools`: the `agent` capability namespace is now `models` (e.g. `sapiom.models.coding`); the `orchestrations` namespace is now `agents`.
  - CLI: `sapiom orchestrations …` → `sapiom agents …`.
  - Developer MCP tools: `sapiom_dev_orchestrations_*` → `sapiom_dev_agents_*`.

## 0.15.0

### Minor Changes

- 8fd3f71: `contentGeneration` image + video outputs now include a ready-to-use `downloadUrl` (and its `downloadUrlExpiresAt`) alongside the durable `fileId` when `storage` is requested.

  - `GeneratedImage` and `GeneratedVideo` gain an optional `downloadUrl` — a short-lived, ready-to-use signed URL for the persisted output, surfaced inline on the result so you don't need a follow-up `fileStorage.getDownloadUrl(fileId)` call just to fetch it — plus `downloadUrlExpiresAt` (ISO) so the field is self-describing. It expires; `fileId` remains the durable reference (re-mint a fresh URL any time via `fileStorage.getDownloadUrl(fileId)`).
  - `VideoResultPayload.outputs[]` (delivered to a step resumed from `pauseUntilSignal`) carries `downloadUrl` + `downloadUrlExpiresAt` too, and `toVideoResumePayload` maps them through.
  - The provider-hosted `url` is now documented as the raw, possibly short-lived / unauthenticated URL — prefer `downloadUrl` (ready to use) or `fileId` (durable) when you requested `storage`.
  - `createStubClient()` mirrors the new fields: stubbed image / video outputs include a `downloadUrl` + `downloadUrlExpiresAt` when `storage` is passed.

  Backward compatible: the new fields are optional and additive; the existing `fileId` / `url` / `storageError` fields are unchanged.

## 0.14.1

### Patch Changes

- bfd1b84: Expose the nested `dns` namespace on the `domains` capability so `domains.dns.*` (create, list, get, update, delete) works when the `domains` namespace is imported directly, matching the client and the documented `@example`s.

## 0.14.0

### Minor Changes

- aaf633c: Add the `memory` capability with `append`, `recall`, `sweep`, `get`, and `forget`. The SDK mirrors the gateway's camelCase contract, including grouped `store` selectors, `ADDED`/`NOOP` append decisions, temporal recall weights, metadata filters, dry-run sweep, and `MemoryHttpError` for non-2xx responses.

## 0.13.0

### Minor Changes

- cc2bde2: Add the `domains` capability — register domain names and manage their DNS. Check availability and pricing, register (buy) a domain for a year, renew it, list and inspect the domains you own, and start a transfer out; plus a nested `dns` group to create, list, get, update, and delete DNS records on a domain you own. Available as `sapiom.domains.*` on the client, as the ambient `domains` namespace, and from the `@sapiom/tools/domains` subpath. `register` and `renew` charge on success. Failed requests throw `DomainsHttpError`.

## 0.12.0

### Minor Changes

- 019ef30: Repoint `scrape`, `emailSearch.*` (find/verify/domainSearch), and `contentGeneration.images.create` onto the Capability Router: each now sends `POST /v1/capabilities/<dotted-id>` on the single Core base URL instead of a provider-gateway subdomain.

  A new shared `capabilityCall(id, req, opts)` seam (in `_client/`) is the one place the routed-call contract lives — building the `/v1/capabilities/<id>` request, sending the `x-api-key` credential header, resolving the Core base URL **at call time** (no per-capability URL knob, no module-const import freeze), and mapping non-2xx to the capability's typed error. `web.search` is refactored onto it, and the three migrated verbs route through it too.

  Public verb names and signatures are unchanged (non-breaking); request/response shapes are mapped to the router's normalized DTOs internally. The deferred async/stateful capabilities (video, sandboxes, agents, …) keep their existing provider-gateway path.

## 0.11.0

### Minor Changes

- 84e44e2: Add the `email` capability — programmatic transactional email. Create and manage inboxes, send/list/get messages, reply/reply-all/forward, register and verify custom sending domains, list and read conversation threads, and register webhooks for inbound events. Available as `sapiom.email.*` on the client, as the ambient `email` namespace, and from the `@sapiom/tools/email` subpath. Failed requests throw `EmailHttpError`.

## 0.10.2

### Patch Changes

- b8f19b8: `orchestrations.launch({ at })`: from inside a step, schedule a child orchestration to run at a future time and pause on the returned handle — the step resumes with the child's result once the scheduled run finishes (delayed dispatch). Immediate `launch`/`run` are unchanged.

## 0.10.1

### Patch Changes

- a85e665: Add schedules: run a deployed orchestration on a recurring cron schedule or once at a set time.

  - `@sapiom/orchestration-core`: `createSchedule`, `listSchedules`, `getSchedule`, `cancelSchedule`, and `previewCron`.
  - `@sapiom/tools`: a `schedules` namespace (`create`, `list`, `get`, `cancel`).
  - `@sapiom/cli`: `sapiom orchestrations schedule create | list | inspect | cancel | preview`.
  - `@sapiom/mcp`: schedule tools — create, inspect (list/detail + recent fires), cancel, and cron preview.

## 0.10.0

### Minor Changes

- 6ebf569: **Breaking:** `fileStorage` now uses a single `fileSize` field, matching the service contract.

  Previously `upload` 400'd and metadata sizes came back `undefined` because the SDK was on an older field shape.

  - `UploadInput.expectedFileSize?: number` → `fileSize: number` (now **required** — the service rejects uploads without it).
  - `FileMetadata.expectedFileSize` / `actualFileSize` → a single `fileSize: string`.

  To migrate: pass `fileSize` on `upload(...)`, and read `fileSize` (a string) instead of `expectedFileSize` / `actualFileSize` on returned metadata.

## 0.9.0

### Minor Changes

- 0361fa7: Add `SAPIOM_SERVICES_BASE` — one env var that re-homes every capability gateway at once.

  Each capability resolved its base URL independently (`SAPIOM_<CAP>_URL || "https://<subdomain>.services.sapiom.ai"`). Pointing the whole SDK at a non-prod stack meant setting a separate variable for every capability, and any capability you forgot silently fell back to prod. Now all capabilities resolve through `resolveServiceUrl(subdomain, override)`:

  1. an explicit per-capability `SAPIOM_<CAP>_URL` still wins (unchanged, back-compat);
  2. else `SAPIOM_SERVICES_BASE` re-homes every capability by swapping the host suffix and preserving the subdomain (e.g. `SAPIOM_SERVICES_BASE=http://services.localhost:3100` → `http://fal.services.localhost:3100`, `http://git.services.localhost:3100`, …);
  3. else the production default `https://<subdomain>.services.sapiom.ai` (unchanged).

  Accepts a full origin or a bare `host[:port]` (assumed https). Production behavior is unchanged when `SAPIOM_SERVICES_BASE` is unset.

### Patch Changes

- 30bac1c: Add the general `agent` capability — an instant, in-server agent (prompt → text), optionally calling tools on remote MCP servers. No sandbox.

  ```ts
  import { agent } from "@sapiom/tools";

  // run inline:
  const res = await agent.run({ prompt: "Summarize this transcript: …" });
  console.log(res.output);

  // or dispatch from a workflow step and resume when it finishes:
  const handle = await agent.launch({
    prompt: "…",
    mcps: [
      {
        /* … */
      },
    ],
  });
  return pauseUntilSignal(handle, { resumeStep: "use-result" });
  ```

  `run` resolves to an `AgentRunResult` (`output` carries the final text); `launch` returns a handle usable with `pauseUntilSignal`. Also exports `AGENT_RUN_RESULT_SIGNAL` for the static `pause` declaration on a step. This sits alongside the existing `agent.coding` capability.

- 30bac1c: Add `sandboxes.get` and `sandboxes.list` — read-only access to a sandbox's metadata and current status.

  ```ts
  import { sandboxes } from "@sapiom/tools";

  const info = await sandboxes.get("build-01"); // { status, url, tier, expiresAt, … }
  const all = await sandboxes.list();
  ```

  Both return plain `SandboxInfo` metadata (status, URL, tier, TTL), not a live handle — use `attach(name)` to operate on a sandbox. Handy for checking readiness, or whether a sandbox already exists before creating one. `get` throws if the named sandbox does not exist.

## 0.8.1

### Patch Changes

- bfd2382: Validate the `duration` input in `database.create` and reject invalid values before the request.

## 0.8.0

### Minor Changes

- 2b94dff: Add the `database` namespace for on-demand Postgres databases:

  - `database.create` — provision a database for a chosen `duration`, returned with direct connection credentials (`connection.connectionString`, `host`, `port`, `username`, `password`, `databaseName`).
  - `database.get` — retrieve a database by its id or handle.
  - `database.delete` — delete a database by its id or handle.

  Results use normalized camelCase types, and a typed `DatabaseHttpError` (`{ status, body }`) is thrown on non-2xx responses.

- ac71754: Add the `search` namespace with provider-agnostic operations:

  - `search.webSearch` — web search returning normalized `{ query, answer?, results }`.
  - `search.scrape` — fetch a URL as clean Markdown/HTML with page metadata.
  - `search.emailSearch.findEmail` / `verifyEmail` / `domainSearch` — find, verify, and discover professional email addresses for a domain.

  Results use normalized camelCase types, and a typed `SearchHttpError` (`{ status, body }`) is thrown on non-2xx responses.

- f078ed5: Add `contentGeneration.video.launch()` — the dispatchable surface for video generation.

  - `contentGeneration.video.launch(input)` submits a video generation job and returns a `VideoLaunchHandle` immediately. Pass the handle to `pauseUntilSignal(handle, { resumeStep })` to suspend a workflow step until the video is ready, or call `handle.wait()` to block inline.
  - `VideoLaunchHandle` satisfies `DispatchHandle` — `dispatch.correlationId` and `dispatch.resultSignal` are the join keys the orchestration engine uses to resume a paused step.
  - `VIDEO_RESULT_SIGNAL` (`"contentGeneration.video.result"`) is the capability-stable signal constant; use it in the static `pause: { signal }` declaration of a workflow step.
  - `VideoResultPayload` and `toVideoResumePayload` describe the payload a resumed step receives across the wire boundary (plain JSON with `outputs[].fileId` / `outputs[].storageError`).
  - Prompt-guard hardening: `images.create`, `video.create`, and `video.launch` now throw a typed error immediately when `prompt` is null, empty, or not a string — before any network request is made.
  - `createStubClient()` wires `contentGeneration.video.launch` as a dispatchable stub that auto-registers a resume payload when `signals` is provided, enabling local workflow testing.

## 0.7.0

### Minor Changes

- a3cc368: Add `contentGeneration.video.create` — generate a video from a prompt, with an optional `storage` param. Video generation is asynchronous: `create` submits the job and polls until the result is ready (configurable `pollIntervalMs` / `timeoutMs`), then resolves — so you `await` it just like `images.create`. When `storage` is passed, the output is persisted and the returned `video` carries a `fileId`. camelCase surface, mapped from the wire.

## 0.6.2

### Patch Changes

- 9fca481: Forward the workflow resume token explicitly via `createClient({ resumeToken })`.

  `agent.coding.run`/`launch` send the per-execution resume token as the `x-sapiom-workflow-token` header so the gateway can resume the paused workflow step. Previously the token was read ONLY from `process.env.SAPIOM_CAPABILITY_RESUME_TOKEN` — fine for the sandbox runtime (which injects that env var) but invisible to the engine's in-process runtime, which must not set process-global env (it would bleed across concurrent step executions sharing the worker). `TransportConfig` now accepts an optional `resumeToken`; the client prefers it and falls back to the env var, so the sandbox path is unchanged and the in-process runtime can pass the token per-call. Additive and backward-compatible.

## 0.6.1

### Patch Changes

- 3d45ec6: Document the `orchestrations` capability: add it to the README's Capabilities table + intro, and add a per-capability `src/orchestrations/README.md` (run a deployed orchestration, or dispatch one from a step and pause on its result).

## 0.6.0

### Minor Changes

- b2c5612: Add the `orchestrations` capability — run a deployed orchestration by slug, or dispatch one from a workflow step and pause on its result.

  ```ts
  import { orchestrations } from "@sapiom/tools";

  // run inline:
  const result = await orchestrations.run({ definition: "enrich-lead", input });

  // or dispatch from a step and resume when it finishes:
  const child = await orchestrations.launch({
    definition: "enrich-lead",
    input,
  });
  return pauseUntilSignal(child, { resumeStep: "use-result" });
  ```

  `launch` returns a handle usable with `pauseUntilSignal`; the resumed step receives an `OrchestrationRunResultPayload` (validate with `orchestrationResultSchema`). Also exports `ORCHESTRATIONS_RESULT_SIGNAL` for the static `pause` declaration on a step.

## 0.5.0

### Minor Changes

- 5c974b1: Add the `contentGeneration` capability — media generation (images today; video and audio to come) with an optional `storage` param that persists each output to Sapiom file storage (each generated image comes back annotated with its own `fileId`, or `storageError`). Exposes `contentGeneration.images.create({ prompt, numImages?, storage? })` via `createClient()`, the ambient `contentGeneration` namespace, or the `@sapiom/tools/content-generation` subpath. Failed requests throw `ContentGenerationHttpError`. Pairs with `fileStorage` — pass `storage` to persist outputs with no extra plumbing.

## 0.4.0

### Minor Changes

- e17b2d1: **BREAKING (`@sapiom/tools`):** align the coding-run resume payload with the shape a resumed step actually receives. `CodingResultPayload` now carries `executionEnvironment: { type, id } | null` instead of `sandbox: { name, workspaceRoot }`. Re-attach a resumed run's sandbox with `ctx.sapiom.sandboxes.attach(result.executionEnvironment.id)` (for a `blaxel_sandbox`).

  Adds `codingResultSchema` (runtime validation of the resume payload), `toResumePayload`, `ExecutionEnvironmentRef`, and `EXECUTION_ENVIRONMENT_BLAXEL_SANDBOX`. The stub client now emits the same payload shape a resumed step receives, so a step written against the local loop runs identically once deployed.

  The `coding-pause` template and its guidance are updated to the new shape.

## 0.3.0

### Minor Changes

- 704c9ac: Make the local development loop (`run_local`) production-faithful and trustworthy for the dispatch/pause pattern (`agent.coding.launch` + `pauseUntilSignal`).

  - Stub capability handles now survive JSON serialization, so a paused/resumed coding workflow runs end-to-end locally instead of failing with an opaque `'sandbox.toJSON' is not a method or field` error.
  - The payload a paused step resumes with is delivered as plain JSON — the same shape production sends over the wire — so authors re-attach handles by name (`sandboxes.attach(...)`) locally exactly as they would in prod.
  - `@sapiom/tools` exports `CodingResultPayload`: the shape a step resumed from `pauseUntilSignal(codingHandle, …)` receives, so resumed steps can be annotated instead of hand-rolling the type.
  - Stubbing a handle-returning capability with plain JSON no longer strips the handle's instance methods (e.g. `repo.pushFromSandbox`), and `repositories.list` stubs are coerced and shape-checked.
  - A dispatched `launch()` accepts the `agent.coding.launch` stub key as well as the shared `agent.coding.run` (ordered candidate resolution), so the stub key matching the call the author wrote takes effect.
  - `run_local` now reports `unusedStubs` (a supplied key that matched no call) and `stubWarnings` (a key that matched but carried the wrong shape), surfacing stubs that silently didn't take effect; the MCP `run_local` also serializes its result defensively.
  - New `coding-pause` scaffold template for the launch + pause + resume pattern, and AGENTS docs documenting the resume-input contract, list stub item shape, failure-branch stubbing, and step determinism under replay.

## 0.2.0

### Minor Changes

- 7f6859e: Add the `fileStorage` capability — tenant-scoped object storage with presigned URLs. Exposes `upload`, `getDownloadUrl`, `list`, `setVisibility`, and `delete` via `createClient().fileStorage`, the ambient `fileStorage` namespace, or the `@sapiom/tools/file-storage` subpath. Failed requests throw `FileStorageHttpError`. You transfer the bytes yourself via the presigned URLs.

## 0.1.3

### Patch Changes

- 2126d96: `repositories.pushFromSandbox` now always publishes the agent's work — it
  commits any pending changes and pushes the current commit, so your work reaches
  the repo whether the agent left changes uncommitted, already committed them, or
  both. (Previously it skipped the push when there were no uncommitted changes.)
  The result now includes `branch` alongside `pushed` and `sha`.

## 0.1.2

### Patch Changes

- be3886e: Add the dispatch→pause→resume authoring surface for long-running capabilities.

  `@sapiom/tools`: new `DispatchHandle` contract + `CODING_RESULT_SIGNAL`; coding-run
  handles now carry a `dispatch` member, and `launch` forwards the engine-injected
  `SAPIOM_CAPABILITY_RESUME_TOKEN` as the `x-sapiom-workflow-token` header.

  `@sapiom/orchestration`: `pauseUntilSignal` accepts a `DispatchHandle |
Promise<DispatchHandle>` so a step can pause on a launched capability with
  `pauseUntilSignal(ctx.sapiom.agent.coding.launch(...), { resumeStep })`.

  Additive and non-breaking — standalone `agent.coding.launch` is unchanged.
