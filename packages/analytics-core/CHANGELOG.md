# @sapiom/analytics-core

## 0.5.0

### Minor Changes

- 7a3ca40: Remove `"harness"` from the TypeScript `EventSource` union. The wire format and delivery behavior are unchanged.

## 0.4.0

### Minor Changes

- a81fcda: `@sapiom/analytics-core/credential` adds an `"authorization"` credential header (for Bearer APIs) and `credentialHeaders()`, which checks a URL before a credential is handed to another process.

## 0.3.0

### Minor Changes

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

### Patch Changes

- 1b9a5f6: Stop linking docs.sapiom.ai pages that no longer exist. The `sapiom-agent-authoring` skill, its scaffold copies and the `@sapiom/agent` README drop links to the agent quick start, authoring guide, MCP setup, call-surface, credentials and signals guides. The first-run telemetry notice drops its link to a `/telemetry` page that never existed. Links to `/capabilities` pages are unchanged.

## 0.2.1

### Patch Changes

- bf44229: Export `seedAnalyticsIdentity` and add `SapiomAnalytics.discard()`.

  `seedAnalyticsIdentity(anonymousId)` seeds `~/.sapiom/analytics.json` with a known id if the file does not yet exist — idempotent, 0600-preserving, and degrades silently on unwritable HOME. Intended for one-way migration of a prior-version per-install id into the canonical identity file.

  `SapiomAnalytics` gains `discard()`: drop all buffered events without sending them. Complements `flush()`/`shutdown()` for hosts that must guarantee zero deliveries after a user opts out mid-process. Optional on the type (existing structural fakes keep compiling); every emitter `createAnalytics` returns implements it.

  All changes are additive; no existing API signatures are modified.

- ebfa0bc: All emitter instances now share a single `process.on("beforeExit")` listener (module-level registry) instead of registering one each. Consumers constructing many short-lived emitters no longer accumulate listeners toward `MaxListenersExceededWarning`; the shared listener detaches when the last instance shuts down, so listener counts return to baseline. No API change; flush-on-exit and process-lifetime semantics are unchanged.

## 0.2.0

### Minor Changes

- 55462b3: Analytics delivery is now on by default to the hosted collector (the ship-dark default flipped live): with no `endpoint` configured, `createAnalytics` delivers to `SAPIOM_COLLECTOR_ENDPOINT`. Opt-outs unchanged (`SAPIOM_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, programmatic `disabled: true`) — any of them still makes the emitter a complete no-op: zero network calls, zero disk writes. Consent providers returning `undefined` deliver by default; return `false` to stay off.

### Patch Changes

- 3f25008: Document dot-separated event names such as `capability.call` and `command.run`. Rename the producer source `orchestration` to `agent` in the contract and `EventSource`. The collector continues to accept existing event names and source strings.

## 0.1.0

### Minor Changes

- c245d3a: Publish the collector contract surface and make the emitter ship dark by default.

  - **Ship-dark default**: the emitter no longer has a default endpoint. When neither `endpoint` (config) nor `SAPIOM_ANALYTICS_ENDPOINT` (environment) is set, `createAnalytics` returns a no-op instance — zero network calls, zero disk writes, no first-run notice. The hosted collector URL is now the exported constant `SAPIOM_COLLECTOR_ENDPOINT` (replacing `DEFAULT_ENDPOINT`), which can be passed explicitly to deliver there.
  - **CONTRACT.md**: the public collector wire contract — endpoint, envelope, leniency rules, responses (202/400/413/429), server-stamped fields, identity semantics, producer obligations (including that retried batches must reuse their `event_id`s), event taxonomy seed, and versioning.
  - **Contract fixtures** under `fixtures/contract/{valid,invalid}` (shipped with the package): happy-path batches, one fixture per leniency rule, and the documented 400/413 rejections, each as a self-describing request/expectation descriptor.
  - **`@sapiom/analytics-core/testing`** subpath export: `startMockCollector()` — an in-process HTTP mock of the collector with contract-shaped responses and scriptable failure modes (`down` / `slow` / arbitrary status), usable from any package's tests.
  - **README**: full telemetry disclosure — what is collected, the Sapiom-bound vs third-party content boundary, every opt-out (`SAPIOM_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, programmatic), and the identity file location.

- 3d7eee3: Introduce `@sapiom/analytics-core` — a zero-dependency usage analytics emitter shared by Sapiom SDK packages.

  - `createAnalytics(config)` returns `{ track, flush, shutdown, enabled, anonymousId, sessionId }`; `track()` is a synchronous enqueue that never throws, and `flush()`/`shutdown()` never reject.
  - Consent precedence: programmatic `disabled: true` → `SAPIOM_TELEMETRY_DISABLED=1` → `DO_NOT_TRACK=1` → injected consent provider → default on. When disabled, nothing is written or sent.
  - Anonymous machine identity persisted at `~/.sapiom/analytics.json` (mode 0600, created lazily, corrupt files silently regenerated), plus a one-time first-run notice on stderr.
  - Batched delivery: flush every 3s, at 20 events, or best-effort on process exit; at most one retry per batch (jittered), then silent drop; per-field ~16KB cap flagged via `data._truncated`.
