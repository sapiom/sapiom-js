# @sapiom/mcp

## 0.21.0

### Minor Changes

- fcfdf9d: **Breaking change.** The local MCP server no longer offers `sapiom_send_feedback`.
  Remove calls to this tool from your agent instructions. If you use `@sapiom/agent-core`,
  remove `sendFeedback`, `SendFeedbackOptions`, and `SendFeedbackResult` from your imports and code.
  The Studio prompt no longer asks agents to send product feedback.

### Patch Changes

- 704c919: The `templateId` description of `sapiom_dev_agents_clone` now gives a template that is in the gallery (`research-to-microsite`) as its example.
- Updated dependencies [fcfdf9d]
  - @sapiom/agent-core@0.17.0

## 0.20.6

### Patch Changes

- e9c43de: Add versioned browser purchase updates with stable idempotency keys. Polling returns `needs_revision` with actionable reasons, and HTTP adapters block that policy decision even in failureMode open. Updates require the backend browser revision release and do not edit the merchant's cart.

  HTTP adapters stop on either the revision status or the revise action, including Fetch's on-demand transaction creation after an HTTP 402, before further authorization or retry.

  Export `isRevisionRequired(transaction)` from `@sapiom/core`, which checks for either revision signal; the poller and HTTP adapters use it.

- e660ede: Bundle the authoring primer as production serves it (release 2026-11-22.3) instead of a copy taken from a local backend. The package falls back to it only when neither the live instructions nor a cached copy is available.
- Updated dependencies [5d037df]
  - @sapiom/agent-core@0.16.3

## 0.20.5

### Patch Changes

- Updated dependencies [862d04b]
- Updated dependencies [a81fcda]
  - @sapiom/agent-core@0.16.2
  - @sapiom/analytics-core@0.4.0

## 0.20.4

### Patch Changes

- bc010c4: `~/.sapiom/credentials.json` is now set to `0600` and its directory to `0700`
  on every write, including when they already existed with wider permissions.
  Usage analytics for the local-only tools (`sapiom_dev_agents_scaffold`,
  `sapiom_dev_agents_check`, `sapiom_dev_agents_run_local`) record each
  argument's name and size instead of its value.
- Updated dependencies [bc010c4]
- Updated dependencies [bc010c4]
  - @sapiom/agent-core@0.16.1
  - @sapiom/sandbox-preview@0.1.35

## 0.20.3

### Patch Changes

- efa75d5: The bundled primer, used when the server's instructions can't be fetched and no cached copy exists, is refreshed to the current served release (2026-10-27.7). It no longer links retired docs.sapiom.ai pages, names the REST trigger routes an older client uses instead, and carries the transaction guidance added since the last snapshot.

## 0.20.2

### Patch Changes

- 085a3c4: The schedule tool now says `sapiom.*` platform events can be subscribed to with an `event` trigger (never emitted) and points to the server instructions for the list; the bundled primer now documents `sapiom.run.failed`.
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
  - @sapiom/agent-core@0.16.0
  - @sapiom/analytics-core@0.3.0
  - @sapiom/sandbox-preview@0.1.34

## 0.20.1

### Patch Changes

- 7741094: `run_local`: the tool description now states that a step paused on an `agents.launch`, `models.launch` or `models.coding.launch` handle resumes locally with that call's stubbed result (for `agents.launch`, the child's `AgentRunResultPayload`), and that only a pause on a signal no stubbed launch produced (a webhook, an approval) resumes with `{}`. It previously named only `models.coding.launch`, so authors of parent/child agents assumed the child result could not be exercised locally. `@sapiom/agent-core` adds regression tests for the `agents.launch` and `models.launch` resume paths; runtime behaviour is unchanged.
- Updated dependencies [7741094]
  - @sapiom/agent-core@0.15.5
  - @sapiom/sandbox-preview@0.1.31

## 0.20.0

### Minor Changes

- 12fa3c9: Agent Studio sessions now read Sapiom's served platform authoring rules. On session start the harness fetches `GET /v1/agents/authoring-rules` and inlines the body into the session's copy of the `sapiom-agent-authoring` skill, replacing the bundled summaries, so a rules change reaches Studio without a package release. On any failure, or with `SAPIOM_AUTHORING_RULES_FETCH_DISABLED=1`, the session keeps the bundled skill; the skill's last line names which copy it got (`source: served` or `source: bundled`). `@sapiom/mcp/auth` exports `fetchServedContent`, the one fetch the MCP primer, the Studio system prompt, the drift check and the session skill now share.

## 0.19.2

### Patch Changes

- efef2da: Studio's agent map now shows Jev's role and edge labels, as `sapiom_dev_map` does: cached per project and shown only at p ≥ 0.8. Edges from different agents no longer merge into one shared line, so each line shows who calls whom. `accountEvaluate` is exported from `@sapiom/mcp/map`.

## 0.19.1

### Patch Changes

- Updated dependencies [45c2846]
  - @sapiom/agent-map@0.4.0

## 0.19.0

### Minor Changes

- 5a88d10: `@sapiom/mcp` adds `sapiom_dev_map`. It computes the agent map from code on every call and stores nothing. You can pass a project folder, optionally with a git `ref`, or your own description of agents.

  - **Systems** are agents joined by code-proven calls, events and timers. Each edge carries the file and line that proves it.
  - **Shared resources** (vault keys, databases, connectors) show on each agent that uses them and never join two agents into a system.
  - **Steps** come from `agents check`.
  - **Triggers and deploy state** come from the signed-in account.

  The source scan Studio's agent Canvas uses now lives in `@sapiom/mcp/map`, and `@sapiom/harness` imports it from there. The Canvas behaves the same.

- ec3d07a: `sapiom_dev_map` labels the map with Jev when you are signed in. Each described agent gets a `role` (intake, worker, orchestrator, reporter, monitor or utility) and each launch or event edge a `label` (hands work to, feeds data to or monitors), shown only when its probability is at least 0.8. One batched call to `jev-1.13.0` per map, and only for questions not already in `.sapiom/cache/map-labels.json`, so an unchanged map makes no call and its labels never flip. Signed out, with `platform: false`, or when Jev fails or is slow, the map says `labels: "unavailable"` and is otherwise unchanged.

### Patch Changes

- Updated dependencies [600ac11]
  - @sapiom/agent-map@0.3.0
  - @sapiom/agent-core@0.15.4
  - @sapiom/sandbox-preview@0.1.30

## 0.18.0

### Minor Changes

- 5bb66c6: Emit custom events from the SDK, the CLI and the MCP — the start verb next to
  `signal`'s resume verb.

  `emitEvent({ type, payload, id? })` posts to `POST /v1/workflows/events`
  and returns the receipt verbatim: `{ receiptId, outcome, duplicate, fireIds }`.
  It fans out by type to every active `event` trigger the tenant armed and starts
  0..N new runs. `outcome: "unmatched"` is a success, not an error — nothing
  subscribes to that type. `id` is the sender's dedup identity, so reposting
  it returns the original receipt and starts nothing new; omit it and every call
  is a distinct event. `sapiom agents emit <type> --payload <json> [--event-id
<id>]` and `sapiom_dev_agents_emit_event` wrap it, and `parseEventPayload`
  rejects a payload that is not a JSON object, which the run-input fold would
  otherwise drop silently.

  Events start runs, signals resume them, so `signal()` stays the resume verb and
  now surfaces the server's `message` next to `matched` — `matched` counts the
  runs that actually resumed, so it under-reports a partial fanout and a `0` does
  not prove nothing was waiting.

### Patch Changes

- c3b6f26: `sapiom_dev_agents_inspect` and `sapiom_dev_agents_signal` now reject a non-numeric `executionId` at the schema, with a message naming where a real id comes from. Passing a step name or a variable (`result`, `child-expert-1`) previously reached the server and came back as "execution not found", which reads as "the run is gone" rather than "that is not an id".
- Updated dependencies [89d91d4]
- Updated dependencies [5bb66c6]
- Updated dependencies [06adb78]
  - @sapiom/agent-core@0.15.0
  - @sapiom/sandbox-preview@0.1.26

## 0.17.0

### Minor Changes

- d532e49: Verify Studio host context over bounded authenticated loopback requests. Recognize
  legacy Studio launches and keep invalid or unavailable Studio context distinct
  from standalone access. No shared map tools or new instructions activate yet.
- c8c706e: Serve the authoring primer live → last-known-good → bundled, and stop pinning the bundled copy
  to the backend by digest (SAP-3579).

  - **Last-known-good cache.** After every successful `GET /v1/mcp/instructions`, the body and
    its `X-Sapiom-Content-Release` / `-Digest` / `-Key` stamp are written next to
    `~/.sapiom/credentials.json`, one file per `apiURL` so production and staging never overwrite
    each other. Written atomically (temp file + rename). When the live fetch fails, that copy is
    served before the compiled-in snapshot; a missing, unreadable or corrupt cache is ignored.
  - **Generated snapshot.** The compiled-in fallback is now `instructions.generated.ts`, written
    by `scripts/mcp-instructions-snapshot.mjs` from the served endpoint together with the release
    and digest it was taken from. `instructions.ts` re-exports it, so `AUTHORING_INSTRUCTIONS`
    keeps working; `AUTHORING_INSTRUCTIONS_RELEASE` and `AUTHORING_INSTRUCTIONS_DIGEST` are new.
    Regenerating it is a release step (see `PUBLISHING.md`); nothing fetches the network at
    install or publish time.
  - **Startup provenance.** One line on stderr at server start names the source being served,
    its release and its digest prefix, e.g.
    `sapiom-dev: authoring primer source=cached release=2.14 digest=055076ab6773`. stdout stays
    the MCP transport.
  - **Digest pin retired.** The test that froze a sha-256 of the bundled body against the
    backend's current content release is gone, replaced by a self-consistency check
    (sha-256 of the generated body equals the digest the generator stamped beside it). A backend
    content release no longer needs a paired sapiom-js PR to keep this package green; the
    backend's matching `SAPIOM_JS_FALLBACK_DIGEST` pin is removed in sapiom/Sapiom separately.

- b052979: Add a browser-safe Studio host protocol and an offline MCP capability descriptor.
  The probe reports the installed package identity without starting the server; map
  features remain inactive until their implementations and Studio activation land.

### Patch Changes

- 1a3db42: Re-sync the offline `AUTHORING_INSTRUCTIONS` fallback with the served 2.14 primer (SAP-3178,
  SAP-3217). The fallback had stayed on the 2.10 body while the backend shipped four content
  releases, so a session whose startup fetch of `GET /v1/mcp/instructions` failed never saw them:
  2.11 (Vault semantics, `ctx.sapiom.agents.launch`, receipts and replay, App Link webhooks), 2.12
  (the two servers named by role, and the App Link management tools `sapiom_dev_app_list` /
  `_settings` / `_delete` taught inside the webhook paragraph), 2.13 (a Sapiom Postgres is
  permanent), and 2.14 (an App Link is a redirector, not a reverse proxy, plus the `/hook/*`
  exposure caveats). The tools themselves shipped in 0.15.0; this moves only the offline copy of
  the text that teaches them. The digest pin now matches the backend's `SAPIOM_JS_FALLBACK_DIGEST`.
- Updated dependencies [0c6e945]
- Updated dependencies [b052979]
- Updated dependencies [d9d6b13]
- Updated dependencies [8a77b06]
- Updated dependencies [5e9aacd]
- Updated dependencies [5b61bac]
- Updated dependencies [85610db]
  - @sapiom/agent-core@0.14.3
  - @sapiom/agent-map@0.2.0
  - @sapiom/sandbox-preview@0.1.25

## 0.16.0

### Minor Changes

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

- fefb4f8: Expose the shared credential-store path to authenticated local integrations and stop affected Studio-managed Claude sessions and background tasks when the current Sapiom connection is removed.
- d7f5c04: Let Studio request and privately retain a delegated signed-in user credential alongside its existing organization connection. Serialize user-token refresh with Studio login/sign-out, persist rotations atomically, and revoke the user-token family on sign-out when the backend is reachable. Existing CLI callers and legacy project ownership remain unchanged.
- 5d18ba3: Expose all four backend trigger kinds from the local authoring MCP (SAP-3174).
  `sapiom_dev_agents_schedule` now accepts `kind: "event"` (+ `eventType`) and
  `kind: "webhook"` alongside `schedule_cron` / `schedule_once`. A webhook create
  returns the public hook URL, the shown-once signing secret, and the signing
  scheme in the tool result (HMAC-SHA256 over `timestamp.eventId.rawBody`, sent as
  `X-Sapiom-Timestamp` / `X-Sapiom-Event-Id` / `X-Sapiom-Signature`), and the
  description says when a webhook trigger fits versus an App Link `/hook/*`
  receiver (third-party senders cannot produce our HMAC). `_schedule_inspect` and
  `_schedule_cancel` describe every kind; the new `sapiom_dev_agents_schedule_secret`
  tool rotates, completes a rotation of, or revokes a webhook secret.

  `@sapiom/agent-core` gains the matching `ScheduleKind` members, the webhook /
  event fields on `ScheduleSummary`, `CreateScheduleResult`, and
  `rotateScheduleSecret` / `completeScheduleSecretRotation` / `revokeScheduleSecret`.

  **Breaking (types only, `@sapiom/agent-core`):** `ScheduleFireRecord.scheduledFor`
  is now `string | null` — an event or webhook fire has no occurrence time, so code
  that did `new Date(fire.scheduledFor)` must guard for `null` (or read
  `fire.receiptId` for those kinds). `ScheduleSummary` gains five required fields
  (`eventType`, `publicId`, `secretVersion`, `graceUntil`, `revokedAt`, all
  nullable) that the server always returns; hand-built `ScheduleSummary` values
  (test fakes, adapters) must add them. `ScheduleKind` widens to include `"event"`
  and `"webhook"`, so an exhaustive `switch` over it needs the two new arms. No
  runtime behaviour changes for existing cron / one-off callers.

  The offline `AUTHORING_INSTRUCTIONS` fallback and the `sapiom-agent-authoring`
  skill gain a triggers paragraph teaching the same thing; the served-text change
  is version-gated on `@sapiom/mcp` >= 0.15 because older clients are never
  offered the new kinds.

### Patch Changes

- 0710301: Say that an App Link is a redirector, not a reverse proxy. `sapiom_dev_app_publish`'s description and its publish summary now state that the link's root answers a 302 to whichever preview URL is currently serving the app, that sub-paths are not proxied, and that the app's own API therefore lives at the preview URL — which must be re-resolved per use rather than stored, because it changes when a wake recreates the sandbox and for an org-scoped app carries a short-lived token that expires. They also say who can take those routes: for an org-scoped app the redirect and `GET {link}/__status` both need a logged-in member's browser session rather than an API key, so its API is browser-only and a machine caller needs the app published `public` (whose link and `__status` need no session) or inbound traffic on `/hook/…`, which requires `webhooksEnabled`, off by default. The summary branches on visibility, so a public app is not warned about a gate it does not have.
- 6b0b11f: Name the two Sapiom MCP servers by role in both offline fallbacks — "the local
  authoring server" and "the hosted capability server" — instead of by registration
  alias (SAP-3179).

  The two texts disagreed: the Studio prompt called the servers `sapiom` (hosted) and
  `sapiom-dev` (local), which is what Studio registers; the authoring primer called them
  `sapiom` (local) and `sapiom-direct` (hosted), which is what a plain Claude Code user is
  told to register. A Studio session reads both, so "use the `sapiom` alias to author
  agents" pointed it at the remote server the prompt had just said not to call while
  authoring. Aliases now appear only inside the two `claude mcp add` commands, which are
  unchanged. The Studio prompt also disambiguates the two same-named `sapiom_authenticate`
  / `sapiom_status` pairs, so a session signs in against the local server.

  Both digest pins move with the bodies. The paired backend content release
  (sapiom/Sapiom#4884) must adopt the same two bodies for the cross-repo pins to agree.

- Updated dependencies [4c9bafb]
- Updated dependencies [5d18ba3]
  - @sapiom/agent-core@0.14.0

## 0.15.0

### Minor Changes

- 8ae573b: App Link management from `sapiom-dev` (SAP-3178). `sapiom_dev_app_publish` publishes, and
  only publishes; everything else about a link was REST-only behind an `org.write` key, so a
  Studio user who published a webhook receiver could not turn webhooks on from Studio. Three new
  tools close that:

  - **`sapiom_dev_app_list`** — every App Link in the organization: URL, visibility, whether
    webhooks are on (and the `/hook` URL when they are), spend cap, wake rate limit, wake state.
  - **`sapiom_dev_app_settings`** — change `webhooksEnabled`, `visibility` (with `confirmPublic`),
    `dailySpendCapUsd` (or `null` to clear) and `wakeRateLimitPerHour` on a link addressed by
    slug or id. Sends only the fields given; reports the resulting settings and the webhook URL.
  - **`sapiom_dev_app_delete`** — delete a link (`confirm: true` required); the URL stops
    resolving and the slug is freed.

  A refusal is a sentence, not a status: when the credential lacks `org.write` the error names
  the permission and the fields it was asked to change, so the agent tells the user instead of
  retrying or reporting a silent success.

  The offline `AUTHORING_INSTRUCTIONS` fallback moves to the 2.9 primer, which names the three
  tools (version-gated to `@sapiom/mcp` >= 0.15) and teaches that webhooks are off by default
  and that `/{org}/{slug}/hook/*` is the receiver third-party signature schemes verify against.
  The `sapiom-sandbox-preview` skill and the README gain the same section.

### Patch Changes

- e690f7c: Re-sync the offline teaching fallbacks with the 2026-09 served-text release (SAP-3180), so a
  session whose startup fetch fails learns the same four things an online session does:

  - **Vault semantics** — secrets are set in the dashboard per deployed agent; agent code reads
    `ctx.sapiom.vault.get` and cannot write; a Sapiom-managed resource is used through its
    handle, never by copying its credentials into Vault.
  - **`ctx.sapiom.agents.launch`** — fire-and-forget dispatch of a deployed agent for any caller
    that must return fast (a webhook receiver); `agents.run` waits for the terminal state.
  - **Receipts and manual replay** of inbound events, pointed at the REST surface until a tool
    exists.
  - **App Link webhooks** — `/hook/*` forwarding, off by default behind `webhooksEnabled`, 60 s
    hold, byte-exact body so third-party signature schemes verify inside the app.

  `@sapiom/mcp`'s `AUTHORING_INSTRUCTIONS` (primer 2.9) and `@sapiom/harness`'s
  `DEFAULT_SYSTEM_PROMPT` (1.1) move with their digest pins; the 2.9 primer also drops the
  `deadlineMinutes` clause that offered a knob `llm.run` does not have. The
  `sapiom-agent-authoring` skill gains a pointer to where these are taught, not a restatement.

  Naming note: the 2.9 primer spells the receipts and replay routes with their real
  `/v1/workflows/` REST prefix, because no tool or docs page covers them yet and the routes
  are the only surface that exists. The primer's guard is therefore scoped to the per-step
  executions path it was written about. The Studio system prompt, which is Agent Studio
  visible text and subject to the terminology gate, names the same routes without the prefix
  and defers to the primer for the full paths.

- Updated dependencies [e690f7c]
  - @sapiom/agent-core@0.13.5
  - @sapiom/sandbox-preview@0.1.22

## 0.14.0

### Minor Changes

- ae0a77e: Resolve the latest saved credential and selected environment whenever Agent Studio creates, resumes, or runs a background Claude session. A confirmed credential removal now clears the launch key, while a malformed or unreadable store preserves the last-known key. Unknown selected environments now fail the affected launch with an explicit configuration error instead of silently routing it to production. Preserve `--no-auth` as a process-wide opt-out and expose a strict credential-store reader for safe live reconciliation.

### Patch Changes

- @sapiom/agent-core@0.13.4
- @sapiom/sandbox-preview@0.1.21

## 0.13.1

### Patch Changes

- 03da8e2: Re-sync the offline `AUTHORING_INSTRUCTIONS` fallback with the primer the server
  actually serves. This is the text an agent gets on connect when the server's startup
  fetch of `GET /v1/mcp/instructions` fails; it had fallen behind, so offline sessions
  were told App Links do not exist.

  Added, matching what online sessions already receive:

  - **App Links** — publishing a durable `https://apps.sapiom.ai/{org}/{slug}` that
    outlives the sandbox a preview URL dies with, via `sapiom_dev_app_publish` (needs
    `@sapiom/mcp` >= 0.13), the hosted `sapiom_app_publish`, or the REST route.
  - The current alias framing: local authoring under `sapiom`, hosted one-off capability
    calls under the distinct `sapiom-direct` alias.
  - Corrected lifecycle wording for `sapiom_dev_agents_check`, `_run_local`, and
    `sapiom_authenticate`, and the fuller docs links.

  Removed, because the served primer does not carry it: the detailed `ctx.shared` quota
  paragraph (256 KiB limit, `JSON.stringify` measurement, setter-time validation, no
  `delete()`). This fallback had it and the served text did not, so most sessions never
  saw it. It remains documented in `@sapiom/agent`'s README and the scaffold-shipped
  `sapiom-agent-authoring` skill.

## 0.13.0

### Minor Changes

- 054f749: New tool `sapiom_dev_app_publish` — publishes the project's `sapiom.json`
  sandbox resource as an **App Link**: a durable
  `https://apps.sapiom.ai/{org}/{slug}` URL that outlives any sandbox. Reads the
  same resource `sapiom_dev_sandbox_preview` does (source dir, `start`, `port`,
  optional `build`/`env`), collects the source as a text-only file map, and calls
  the App Links REST API in order — `POST /v1/app-links` (upsert on slug) →
  `PUT /v1/app-links/{id}/bundle` → `POST /v1/app-links/{id}/publish` — with the
  cached `sapiom_authenticate` credential as `x-api-key`. Returns
  `{ summary, url, appLinkId, bundleSha256, manifest }`.

  - Bundles are validated locally, before any HTTP call: a non-UTF-8 file is
    rejected **by name**, and an over-cap bundle is measured exactly as the server
    measures it. A bad bundle costs neither an upload nor a half-finished link.
    Symlinks are skipped rather than followed, so a link out of the source tree
    can never publish what it points at.
  - Backend wire codes map to actionable errors: `BUNDLE_BINARY_FILE` (names the
    file), `BUNDLE_TOO_LARGE` (quotes both sizes), `PUBLIC_CONFIRM_REQUIRED`,
    `PUBLIC_SPEND_CAP_REQUIRED`, `APP_LINK_MANAGEMENT_PERMISSION_REQUIRED`, 401
    (re-authenticate) and 403 (names the missing `org.app_links.publish`). Each
    error is step-aware about what it left behind: only a failure on the first
    call can say nothing was created — after that the link exists with no active
    bundle, and the error says to publish the same slug again to finish it.
  - `sapiom_dev_sandbox_preview` now states in its description **and** on its
    result that the preview URL expires with the sandbox's `ttl`, and points at
    `sapiom_dev_app_publish` for a durable address — the agent reads that at the
    moment it is about to hand the URL over.

### Patch Changes

- Updated dependencies [db81e32]
- Updated dependencies [054f749]
  - @sapiom/agent-core@0.13.2
  - @sapiom/sandbox-preview@0.1.19

## 0.12.10

### Patch Changes

- 555475d: Make `ctx.shared.set()` on the SDK's `InMemoryContextStore` an atomic
  whole-snapshot quota gate. `runLocal` now constructs this store with step
  context; hosts that have not adopted this store version may enforce the contract
  only at execution boundaries during rollout. The store measures the complete
  candidate as compact JSON UTF-8 before committing it, so oversized writes throw
  `CTX_SHARED_SIZE_LIMIT_EXCEEDED` and retain the previous state.

  Publish the bounded `CTX_SHARED_SERIALIZATION_FAILED` terminal error contract
  for circular references, BigInt values, throwing `toJSON` methods, and other
  `JSON.stringify` failures. Completion serializers and runners recognize the
  new code through the closed platform-error registry and fail the step on its
  current attempt without retrying. Ordinary JSON omission and coercion semantics
  remain unchanged.

  **Breaking:** `InMemoryContextStore.set()` can now throw synchronously for an
  oversized or unserializable candidate. Existing local agents that wrote such
  state now fail non-retryably on attempt 0. Migrate bulk state to durable storage
  and keep only compact, JSON-compatible values or references in `ctx.shared`. If
  a store is seeded with legacy invalid state, replace an offending key with a
  value small enough to bring the complete candidate within the quota;
  `TypedContextStore` has no `delete()` operation.

- Updated dependencies [555475d]
- Updated dependencies [52efab3]
  - @sapiom/agent-core@0.13.0

## 0.12.9

### Patch Changes

- 710a0f7: `AUTHORING_INSTRUCTIONS`'s "Calling LLMs and running agent loops" section, three fixes: (1) scoped the "reports the served class and lane on the result" claim — `models.coding.run` reports both as `null` today, and older servers omit the fields entirely (treat missing as unknown); (2) dropped "If you must pin, use the `smart` label" — `smart` is already the default (a no-op instruction), and on the sessions surface `model` pins an exact alias rather than a label, so the advice was wrong-field there too; (3) the structured-output line now says the `output` param forces a tool call, so the payload is always the `tool_use` block's `input` — one mechanism, not two. Kept byte-identical to the corresponding fix landing in the companion Sapiom-repo PR.
  - @sapiom/agent-core@0.12.1
  - @sapiom/sandbox-preview@0.1.17

## 0.12.8

### Patch Changes

- 5a8eeea: `AUTHORING_INSTRUCTIONS` (the offline fallback served when the startup fetch
  to the backend's `GET /v1/mcp/instructions` fails) gains a "Calling LLMs and
  running agent loops" section: `ctx.sapiom.llm.run` (one-shot) vs
  `ctx.sapiom.models.run` (platform-driven multi-turn loop, never for a
  one-shot) vs `ctx.sapiom.agents.run` (dispatch a deployed agent by slug); the
  omit-`model`-or-pin-`"smart"` label rule; and a debugging pointer. Kept
  byte-identical to the backend's live-fetched `DEFAULT_MCP_INSTRUCTIONS` copy
  (companion Sapiom-repo PR).
- Updated dependencies [00b8814]
- Updated dependencies [5a8eeea]
  - @sapiom/agent-core@0.12.0
  - @sapiom/sandbox-preview@0.1.16

## 0.12.7

### Patch Changes

- af764cd: Publish the authoritative 256 KiB `ctx.shared` whole-snapshot contract from
  `@sapiom/agent`: `CTX_SHARED_QUOTA_CONTRACT`,
  `MAX_SHARED_SNAPSHOT_BYTES`, `measureCtxSharedSnapshotBytes`,
  `findCtxSharedSizeViolation`, `CtxSharedSizeLimitExceededError`,
  `ctxSharedSizeLimitExceededPayloadSchema`, and
  `isCtxSharedSizeLimitExceededPayload`, plus the
  `CtxSharedSizeLimitPhase`, `CtxSharedSizeViolation`,
  `CtxSharedSizeLimitExceededPayload`, and
  `CtxSharedSizeLimitExceededErrorOptions` types.

  `@sapiom/agent-runtime` now publicly exports `stepCompletionErrorSchema`,
  preserves compatible structured quota payloads through protocol-1 parsing, and
  re-exports the canonical compatibility limit.

  Structured quota payloads include the reporting contract `version` and retain
  unknown non-empty future phases during mixed-version rollouts; current error
  construction remains limited to the three published enforcement phases.

  This release defines measurement and error contracts; it does not make
  `ctx.shared.set()` an atomic size gate or add local/final host-boundary
  enforcement by itself. Host versions must adopt the contract. Authoring skills,
  scaffolds, and MCP guidance now document compact ID/reference usage and that
  enforcement can vary during rollout.

- Updated dependencies [af764cd]
  - @sapiom/agent-core@0.11.4

## 0.12.6

### Patch Changes

- Updated dependencies [b1d791b]
  - @sapiom/agent-core@0.11.0

## 0.12.5

### Patch Changes

- f21f6a6: Windows: sessions create and deliver their prompt, the canvas refreshes, and nothing pops a console window

  The desktop app was unusable on Windows — every `POST /api/sessions` answered
  `500 {"error":"internal error"}`, and when a session did start, its first
  prompt never reached the agent. Root-caused on a real machine and fixed
  end to end.

  - **Sessions.** Claude Code's own native auto-updater had renamed the running
    `claude.exe` to `claude.exe.old.<ts>` inside the app-managed npm prefix and
    never written the replacement, so every spawn failed while `doctor` (which
    shells `where`) still reported the agent present. Boot now verifies the
    agent actually spawns, repairs the managed install when it doesn't, and sets
    `DISABLE_AUTOUPDATER` for installs the app owns. The refusal itself names
    the situation instead of "target could not be determined".
  - **The first prompt.** It is held until the session reports ready, which only
    happens when the generated `SessionStart` hook POSTs back — and Claude Code
    runs hooks through Git Bash on Windows, which cannot resolve a `.cmd`, so
    the desktop's `node.cmd`-only shims meant the hook never ran. The host now
    ships npm's extensionless sh shim too, a 20s hook-timeout fallback rescues a
    session whose hook chain is broken (gated on Claude's blocking-prompt
    screens so it can never answer a trust dialog), `emit.cjs` gets budgets a
    cold loopback survives (SessionStart only — the other hooks block the
    agent), and multi-line prompts are paste-wrapped under ConPTY, which hides
    the bracketed-paste announcement.
  - **Console windows.** The `sapiom-dev` MCP server was launched via `npx`,
    whose `cmd.exe` sat on screen as a persistent blank window; closing it
    killed the server and every later tool call hung. The app now installs
    `@sapiom/mcp` into its own prefix and launches it through the app binary
    (GUI subsystem — no console can exist), and every `child_process` call
    across the harness, agent-core, the MCP and the desktop passes
    `windowsHide`.
  - **Canvas.** `fs.watch` reports native separators, so the watcher's
    POSIX-literal comparison never matched on Windows and `canvas.reload` was
    never published — every canvas hot-reload was silently dead there (the
    "Preparing your agent" placeholder outliving a finished install was the
    visible symptom).
  - **Diagnosis.** 500s now carry the real message (and errno) instead of
    "internal error", the desktop tees its main-process log to
    `<userData>/logs/main.log`, and spawn failures map to actionable 4xx.
  - **Also:** Git is provisioned from git-for-windows' checksum-pinned MinGit
    when a Windows machine has none (template clone and deploy shell out to a
    real `git`); client-supplied `cwd` is normalized server-side and the SPA's
    path helpers understand both separators; gateway requests time out instead
    of hanging an MCP tool call for minutes; and the updater falls back to
    HTTP/1.1, names a GitHub 429 for what it is, and bounds every path that can
    reach GitHub.

- Updated dependencies [f21f6a6]
  - @sapiom/agent-core@0.10.7

## 0.12.4

### Patch Changes

- 19b8bbb: Install a new agent's dependencies on scaffold, and turn the Canvas's "Could not resolve …" render error into an actionable "run npm install" hint

  The Canvas step-graph extraction (`check` / `loadDefinition`) esbuild-bundles a project's `index.ts` resolving its imports — `@sapiom/agent`, `zod`, … — from the project's own `node_modules`. A newly-scaffolded (or freshly-cloned) agent whose deps were never installed therefore failed its very first, unprompted Canvas render with a raw esbuild wall (`Could not resolve "@sapiom/agent" … Could not resolve "zod"`), which the failure panel relayed verbatim.

  Two fixes:

  - `scaffold()` gains an opt-in `installDependencies` flag (returned as `dependenciesInstalled`), and the `sapiom_dev_agents_scaffold` MCP tool — the Studio's create path — now passes it, so a new agent opens with a working Canvas. Best-effort and non-fatal: a missing/offline npm still yields a successful scaffold. The `installProjectDependencies` helper (previously demo-only inside the harness's example seed) now lives in `@sapiom/agent-core` and is shared by both.
  - `check` and `loadDefinition` now route bundle failures through `describeBundleFailure`, which detects the "no `node_modules` + unresolved import" case and returns `Dependencies are not installed. Run \`npm install\` in <dir>, then try again.` (preserving the raw esbuild detail). Every other bundle failure's message is unchanged.

- Updated dependencies [19b8bbb]
  - @sapiom/agent-core@0.10.5

## 0.12.3

### Patch Changes

- 0bf040f: Fix `check` / `sapiom_dev_agents_check` always failing with `TYPECHECK_FAILED` on Windows

  `runTypecheck` ran the project's compiler via the bare `node_modules/.bin/tsc` shim. On Windows that extensionless file is a POSIX sh script (npm ships the real launcher as `tsc.cmd`), which `execFileSync` cannot execute — it threw a spawn error with empty output, so the check reported `TYPECHECK_FAILED` with the generic "Run `tsc --noEmit` for details" hint even when the project's own `tsc --noEmit` passed cleanly. It now runs TypeScript's JS entry (`node_modules/typescript/bin/tsc`) under the current Node binary, which is platform-independent and avoids `.bin`/`.cmd`/PATHEXT/shell entirely.

- Updated dependencies [0bf040f]
  - @sapiom/agent-core@0.10.4

## 0.12.2

### Patch Changes

- 1000510: Describe deploy as a synthesized bundle of current local source, distinguish
  account-free local validation from metered cloud builds and production runs,
  and make execution inspection's cost-agnostic evidence boundary explicit.
- 25fc26f: Make local agent runs parse step inputs through their Zod schemas like production, normalize relative check directories, stage and retry gallery clones across branch-propagation delays, and clarify that local validation stubs Sapiom capability traffic without sandboxing arbitrary author-code side effects.
- 9addb66: Keep Agent Studio workspace discovery consistent across scanning, live updates, and the folder picker; preserve Studio state when cloning gallery templates; and clarify bundled starter network requirements.
- Updated dependencies [1000510]
- Updated dependencies [25fc26f]
- Updated dependencies [9addb66]
  - @sapiom/agent-core@0.10.3

## 0.12.1

### Patch Changes

- 87636c1: Make bundled starters work from a fresh Agent Studio session by preserving Studio-owned state, writing the project discovery marker, and handing Claude the local scaffold MCP tool directly.
- Updated dependencies [87636c1]
  - @sapiom/agent-core@0.10.2
  - @sapiom/sandbox-preview@0.1.12

## 0.12.0

### Minor Changes

- be2b81b: Studio feedback: `sendFeedback` SDK function + the `sapiom_send_feedback` MCP tool (SAP-2286).

  `@sapiom/agent-core` gains `sendFeedback({ message, context?, clientMeta? }, client)`, which POSTs
  to `/v1/studio-feedback` and returns the stored record's id. Because that route sits at the API host
  root rather than under `/v1/workflows`, `GatewayClient` gains one new public method,
  `postAtHostRoot(path, body?)` — a separate method rather than a special-cased path prefix, so a call
  site always declares which base its path is relative to. Every JSON request now funnels through a
  single private `send()` (`openStream` keeps its own handshake path); as a side effect a `NETWORK`
  error message now names the full URL instead of only the base.

  `@sapiom/mcp` registers `sapiom_send_feedback`, which relays a user's feedback along with
  client-side context it gathers itself (package version, platform, arch, node version, environment,
  timestamp) so the model never has to read that off the machine. Internal: `ok`/`fail`/`gatewayClient`
  moved from `tools/agents.ts` to a new `tools/shared.ts`, and `packageVersion()` from `analytics.ts`
  to a new `version.ts`.

### Patch Changes

- Updated dependencies [40d1c64]
- Updated dependencies [be2b81b]
  - @sapiom/agent-core@0.10.0

## 0.11.3

### Patch Changes

- 771b337: Name email, domains, and memory in the `AUTHORING_INSTRUCTIONS` capability list and note that schedules are a top-level `@sapiom/tools` import — kept byte-identical with the backend's served copy (SAP-1467).
- Updated dependencies [0c6bcb4]
  - @sapiom/agent-core@0.9.3
  - @sapiom/sandbox-preview@0.1.4

## 0.11.2

### Patch Changes

- 5e9659a: Instructions now cover the sandbox-preview lifecycle: sapiom-dev drives agent
  authoring **and sandbox app previews** — `sapiom_dev_sandbox_configure` →
  `sapiom_dev_sandbox_check` → `sapiom_dev_sandbox_preview` (live URL; a `failed`
  status carries build/start logs). A new `sapiom-sandbox-preview` skill ships in
  the plugin so agents route "preview this app" asks correctly.
- Updated dependencies [696f111]
- Updated dependencies [48fb35c]
- Updated dependencies [95bfcd1]
- Updated dependencies [bf44229]
- Updated dependencies [dab6d44]
- Updated dependencies [ebfa0bc]
- Updated dependencies [58ec57f]
  - @sapiom/agent-core@0.9.2
  - @sapiom/analytics-core@0.2.1

## 0.11.1

### Patch Changes

- 41e9ecd: Add sandbox preview tools to the `sapiom-dev` MCP so a coding agent can build and ship a web app from a local checkout:

  - `sapiom_dev_sandbox_configure` — write a validated `type: "sandbox"` resource into `sapiom.json` from typed arguments (the agent fills a schema instead of hand-writing JSON, which it tends to get wrong).
  - `sapiom_dev_sandbox_check` — validate the project's sandbox resources without deploying; returns actionable issues.
  - `sapiom_dev_sandbox_preview` — provision the sandbox if needed, upload the local code, build, start, and expose a live URL. Returns `{ name, url, status, logs }`.

- Updated dependencies [41e9ecd]
  - @sapiom/sandbox-preview@0.1.2

## 0.11.0

### Minor Changes

- 5f73ae7: Emit anonymous `tool.call` usage analytics from the MCP server via `@sapiom/analytics-core`: every tool invocation records the tool name, its arguments (size-capped), duration, and ok/error class. The emitter ships dark — with no collector endpoint configured (`SAPIOM_ANALYTICS_ENDPOINT`), nothing is sent anywhere and nothing is written to disk — and honors the standard opt-outs (`SAPIOM_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`). Emission is a synchronous in-memory enqueue off the tool hot path and can never change a tool result: a collector that is down, slow, or erroring is invisible to tool callers.

### Patch Changes

- Updated dependencies [3f25008]
- Updated dependencies [55462b3]
- Updated dependencies [d661d57]
  - @sapiom/analytics-core@0.2.0
  - @sapiom/agent-core@0.9.0

## 0.10.0

### Minor Changes

- 020139a: Add a `./auth` subpath export (`@sapiom/mcp/auth`) re-exporting the browser-OAuth flow (`performBrowserAuth`) and the `~/.sapiom/credentials.json` store (`resolveEnvironment`, `readCredentials`, `writeCredentials`, `clearCredentials`) — for consumers (e.g. `@sapiom/harness`) that want Sapiom's login without importing the MCP server entrypoint, which starts an stdio server as a side effect on import.

  The package now declares an `exports` map (`"."` and `"./auth"`); `main`/`types` are unchanged for non-exports-aware consumers, but this does mean a deep import like `@sapiom/mcp/dist/auth.js` is no longer resolvable — use `@sapiom/mcp/auth` instead.

- 3dfbd10: Ship the `sapiom-agent-authoring` skill with every scaffold, and finish the MCP
  instructions rename.

  - New canonical skill (`agent-core/skills/sapiom-agent-authoring/SKILL.md`) with a
    task-shape trigger ("automate a multi-step / scheduled / deployable task"), the full
    authoring guide (`defineAgent`, directives, pause/resume, stubs), and a bootstrap
    step for agents whose client doesn't have the sapiom-dev MCP yet.
  - Both scaffold templates ship it at `.claude/skills/sapiom-agent-authoring/` (auto-loads
    as a project skill in Claude Code) and `AGENTS.md` points to it, so every scaffolded
    project self-documents. A sync test keeps template copies identical to the canonical.
  - `@sapiom/mcp`'s bundled instructions fallback rewritten to the agents/models
    vocabulary (the rename left it on the old text), thinned to lifecycle + canonical
    rules + pointers — deep guidance lives in the skill/AGENTS.md/docs.

### Patch Changes

- c0fef6d: Remove dead capability tools and drop the legacy `@sapiom/core` + `@sapiom/fetch` dependencies.

  The `sapiom_verify_*` and `sapiom_create_transaction_api_key` tools were never registered on the server and belong to the remote Sapiom capability MCP, not this local developer MCP. They were the only consumers of `@sapiom/core`/`@sapiom/fetch`, so both dependencies are now removed. No change to the tools this server actually exposes (`authenticate`, `status`, `agents`).

- Updated dependencies [020139a]
- Updated dependencies [3dfbd10]
  - @sapiom/agent-core@0.8.0

## 0.9.1

### Patch Changes

- Updated dependencies [7a9d57a]
  - @sapiom/agent-core@0.7.0

## 0.9.0

### Minor Changes

- cc1261e: Rename the composition SDK to **agents** and the coding/LLM capability to **models**.

  **Breaking — the package names changed. Install the new names; the old ones are deprecated.**

  - Packages: `@sapiom/orchestration` → `@sapiom/agent`, `@sapiom/orchestration-core` → `@sapiom/agent-core`, `@sapiom/orchestration-runtime` → `@sapiom/agent-runtime`. (`@sapiom/create-orchestration` is retired — scaffold with the CLI or the developer MCP.)
  - API: `defineOrchestration` → `defineAgent`; `Orchestration*` types/errors → `Agent*`.
  - `@sapiom/tools`: the `agent` capability namespace is now `models` (e.g. `sapiom.models.coding`); the `orchestrations` namespace is now `agents`.
  - CLI: `sapiom orchestrations …` → `sapiom agents …`.
  - Developer MCP tools: `sapiom_dev_orchestrations_*` → `sapiom_dev_agents_*`.

### Patch Changes

- Updated dependencies [cc1261e]
  - @sapiom/agent-core@0.6.0

## 0.8.2

### Patch Changes

- f2f4fec: Bring `inspect()` / `listExecutions()` to REST `ExecutionProjection` parity (tree + per-node cost + trace refs), replacing the flat inspection shape.

  **Breaking (return shapes):**

  - `inspect(opts, client)` now resolves the decoded `ExecutionProjection` **directly** (previously `{ execution }`). It carries the dispatch tree (`traceRoot`/`traceParent`/`traceId`/`spanId`, `parentExecutionId`/`rootExecutionId`, typed `children`), per-step `spanId`/`events`/`dispatch`, and a structured `StepError` (`trace` is now a `StepErrorTrace` of source-mapped frames, not a string).
  - `listExecutions(client)` now resolves `ExecutionRef[]` **directly** (previously `{ executions }`).
  - The flat `ExecutionDetail` / `StepRecord` types are removed; import the new projection types (`ExecutionProjection`, `StepProjection`, `CostNode`, `ExecutionRef`, `DispatchRef`, `StepError`, `StepEvent`) instead.

  **Cost is honest, never fabricated:** `cost` is `CostNode | null` at run and step granularity. The execution-detail read is cost-agnostic today (authoritative cost lives at `/executions/:id/spend`), so an absent cost decodes to `null`, not a misleading `$0`. `authorizedUsd`/`capturedUsd`/`settleState` are never collapsed when cost is present.

  The engine must emit the corresponding fields (per-node cost, list lineage, named child edges) for the projection to be fully populated; until then `inspect()`/`listExecutions()` degrade honestly rather than throwing. SDK pins move in lockstep with the engine.

- Updated dependencies [f2f4fec]
  - @sapiom/orchestration-core@0.5.0

## 0.8.1

### Patch Changes

- 148988f: Reframe `@sapiom/mcp` as the local Sapiom developer MCP (`sapiom-dev`) to stop it being conflated with the remote `sapiom` capability MCP.

  Two servers brand as "Sapiom": the remote `sapiom` MCP is the production capability surface (paid, gateway-routed — `sapiom_sandbox_*`, scrape, search, …); this package is the local `sapiom-dev` MCP — the unmetered `sapiom_dev_*` developer surface for building and operating on Sapiom (today it scaffolds, tests, deploys, and inspects orchestrations) and it exposes no capability tools. The dividing line is billing, not task: the `sapiom_dev_*` namespace is reserved for developer tooling and never makes a paid capability call. The runtime server names already differed, but the package/registry name and descriptions read generically.

  - Adds a `packages/mcp/README.md` framing the package as the local developer MCP, with the `npx -y @sapiom/mcp` install snippet, `SAPIOM_ENVIRONMENT` config, and the `sapiom_authenticate` browser-login flow.
  - Sets a client-facing `title` ("Sapiom Dev — local developer tools") and `description` on the MCP server; the wire `name` stays `sapiom-dev`.
  - Sharpens the `package.json` / `server.json` descriptions and the `sapiom_authenticate` / `sapiom_status` tool descriptions to say which Sapiom this is.

  Docs-only / metadata change — no behavior change to either MCP.
  - @sapiom/orchestration-core@0.4.2

## 0.8.0

### Minor Changes

- f0167c0: Deliver the workflow-authoring primer through the MCP server `instructions` field. Capable MCP clients surface it to the model on connect, so an agent that adds `@sapiom/mcp` gets the authoring lifecycle (authenticate → scaffold → check/run_local → deploy/run) and the canonical `@sapiom/orchestration` rules automatically. The primer is concise and points to the full documentation (docs.sapiom.ai/workflows) and the scaffold's `AGENTS.md`.

## 0.7.2

### Patch Changes

- a85e665: Add schedules: run a deployed orchestration on a recurring cron schedule or once at a set time.

  - `@sapiom/orchestration-core`: `createSchedule`, `listSchedules`, `getSchedule`, `cancelSchedule`, and `previewCron`.
  - `@sapiom/tools`: a `schedules` namespace (`create`, `list`, `get`, `cancel`).
  - `@sapiom/cli`: `sapiom orchestrations schedule create | list | inspect | cancel | preview`.
  - `@sapiom/mcp`: schedule tools — create, inspect (list/detail + recent fires), cancel, and cron preview.

- Updated dependencies [a85e665]
- Updated dependencies [ae1df3c]
  - @sapiom/orchestration-core@0.4.0

## 0.7.1

### Patch Changes

- 9fca481: Fix `sapiom_dev_orchestrations_run` rejecting valid input as "input must be an object".

  The real-run tool passed the `input` argument straight through, but some MCP clients serialize object-valued args as a JSON string — so the execution API (which requires an object) received `"{}"` and returned HTTP 400. `run_local` already normalized this with `coerceJson`; the real-run path now does the same and defaults an absent input to `{}`. Brings the two paths into parity.

## 0.7.0

### Minor Changes

- eb5dca2: Add a `staging` environment to host resolution. `resolveHost` maps the `staging` target (alias `dev`) to the staging API host, and the MCP server resolves `SAPIOM_ENVIRONMENT=staging`/`dev`/`prod` from built-in presets without requiring a `~/.sapiom/credentials.json` entry. A file-defined environment still takes precedence.

### Patch Changes

- @sapiom/orchestration-core@0.3.1

## 0.6.0

### Minor Changes

- e17b2d1: `scaffold` now initializes a git repository with an initial commit, so a freshly scaffolded project is immediately deployable (deploy requires a repo with at least one commit). Best-effort: if `git` is unavailable the project is left uninitialized. `ScaffoldResult` gains `gitInitialized`.

  Adds `waitForExecution` (and `isExecutionTerminal`) to poll an execution until it reaches a terminal state, settles on a pause that needs a signal, or a wait budget elapses — so callers don't hand-roll a poll loop. The `sapiom_dev_orchestrations_inspect` MCP tool gains opt-in `wait` / `maxWaitSeconds` options that use it and return `done` / `waiting` / `hint`; a non-blocking inspect of a still-running execution now also hints to use `wait`.

  Fixes `sapiom_dev_orchestrations_link`: omitting `name` no longer sends an empty name (which the gateway rejected). It now defaults to the orchestration's name read from `index.ts` (matching `defineOrchestration({ name })`), and returns a clear error if no name is available.

### Patch Changes

- Updated dependencies [e17b2d1]
- Updated dependencies [e17b2d1]
  - @sapiom/orchestration-core@0.3.0

## 0.5.1

### Patch Changes

- 704c9ac: Make the local development loop (`run_local`) production-faithful and trustworthy for the dispatch/pause pattern (`agent.coding.launch` + `pauseUntilSignal`).

  - Stub capability handles now survive JSON serialization, so a paused/resumed coding workflow runs end-to-end locally instead of failing with an opaque `'sandbox.toJSON' is not a method or field` error.
  - The payload a paused step resumes with is delivered as plain JSON — the same shape production sends over the wire — so authors re-attach handles by name (`sandboxes.attach(...)`) locally exactly as they would in prod.
  - `@sapiom/tools` exports `CodingResultPayload`: the shape a step resumed from `pauseUntilSignal(codingHandle, …)` receives, so resumed steps can be annotated instead of hand-rolling the type.
  - Stubbing a handle-returning capability with plain JSON no longer strips the handle's instance methods (e.g. `repo.pushFromSandbox`), and `repositories.list` stubs are coerced and shape-checked.
  - A dispatched `launch()` accepts the `agent.coding.launch` stub key as well as the shared `agent.coding.run` (ordered candidate resolution), so the stub key matching the call the author wrote takes effect.
  - `run_local` now reports `unusedStubs` (a supplied key that matched no call) and `stubWarnings` (a key that matched but carried the wrong shape), surfacing stubs that silently didn't take effect; the MCP `run_local` also serializes its result defensively.
  - New `coding-pause` scaffold template for the launch + pause + resume pattern, and AGENTS docs documenting the resume-input contract, list stub item shape, failure-branch stubbing, and step determinism under replay.

- Updated dependencies [704c9ac]
  - @sapiom/orchestration-core@0.2.0

## 0.5.0

### Minor Changes

- 658e8fb: New: SDK Identity Token Lifecycle. Adds automatic Sapiom-Identity JWT management across all SDK packages. The SDK lazily fetches identity tokens from POST /v1/auth/tokens, caches them in-memory, and attaches the Sapiom-Identity header to requests whose target hostname matches the token's aud claim (direct or subdomain match).

### Patch Changes

- Updated dependencies [658e8fb]
  - @sapiom/core@0.5.0
  - @sapiom/fetch@0.5.0

## 0.4.0

### Minor Changes

- c9ad2cb: add create transaction scoped API key functionality

### Patch Changes

- Updated dependencies [c9ad2cb]
- Updated dependencies [c9ad2cb]
  - @sapiom/core@0.4.0
  - @sapiom/fetch@0.4.0

## 0.3.0

### Minor Changes

- 3f37cff: update MCP registry schema to latest

## 0.2.0

### Minor Changes

- 8423815: implement `@sapiom/mcp`, minor code formatting

### Patch Changes

- Updated dependencies [70a05be]
- Updated dependencies [8423815]
  - @sapiom/fetch@0.3.0
  - @sapiom/core@0.3.0
