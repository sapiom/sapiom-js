# @sapiom/browser-pay

## 0.14.0

### Minor Changes

- 36f7a77: `attachInterceptor` accepts `placeholder.kind`. Pass it through from the purchase's `payment.placeholder`. For `network_token` the page sends the card itself, so Browser Pay pauses, relays and reports nothing, and the returned handle still works. A missing `kind` or `placeholder` behaves as before. An unknown `kind` throws an error that asks you to update the package.

## 0.13.1

### Patch Changes

- aa277bc: Find the Adyen client key when `attachInterceptor` runs after the checkout has loaded (SAP-5954). When Adyen's iframes shared the page's process, the payment failed with `adyen_client_key` unless the page was reloaded. The interceptor now also reads the URLs of already loaded frames from the browser. As before, a key in the page's DOM is never used, and two different keys fail closed.
- Updated dependencies [7a3ca40]
  - @sapiom/analytics-core@0.5.0

## 0.13.0

### Minor Changes

- 6e083a0: Add `reportOutcome()` to report a confirmed order, a definite stop or an uncertain submission and receive the next action. Existing `reportOrder()` calls continue to work.
- 5f38cc0: Allow managed test checkouts to restrict a held placeholder request to a single server-provided JSON route and pass the matched rule ID to the local relay.

### Patch Changes

- 2c479dd: The README is now a quickstart: what the package does, how to install it, and one example. The reference is at https://docs.sapiom.ai/api-reference/browser-pay-sdk.

## 0.12.0

### Minor Changes

- a7abb8a: Add opt-in Wix tokenization and token-only payment-details interception. Requires backend support for the `wix` relay profile; select `{ profileId: "wix", environment: "live" }`. Continuations remain bound to the original injection and merchant by the backend.

## 0.11.0

### Minor Changes

- 0e59b88: Remove the `KnownRefusalReason` and `RefusalReason` types. The `refused` event's `reason` is now `string`: the relay's reason, or `unrecognized` when the SDK cannot show it safely. Each reason and its meaning is in [Relay refusals](https://docs.sapiom.ai/api-reference/errors#relay-refusals). Runtime behavior is unchanged.
- e4a733e: Recognize CardConnect encrypted tokenization through the shared handler registry with isolated-frame placeholder evidence.
- bc75a31: Recognize Clover's North America hosted widget tokens request through the handler registry, bound to the placeholder by the first six and last four digits it sends.
- 031ec57: Centralize processor recognition and frame capabilities; refuse ambiguous handlers while retaining shared request transport and correlation.

## 0.10.2

### Patch Changes

- 4464617: Add opt-in SDK-local request ordinals to relay options, request events and body-read diagnostics so callers can distinguish concurrent browser fulfillment from relay completion without exposing browser identifiers.

## 0.10.1

### Patch Changes

- e96add5: Classify unreadable request bodies through the optional logger using bounded reason, body-source, recognition-stage and CDP resource-category fields. Request data and browser identifiers are excluded; interception behavior is unchanged.

## 0.10.0

### Minor Changes

- 2ae17fc: Report a typed placeholder that no request carried. When a processor's script encrypts the card in the page, no request holds the placeholder, so the interceptor continued every request and emitted nothing. A second script in the watch world now compares each field's digits with the placeholder number's in the page and signals the first match with a fixed string; a field's value never crosses CDP. When the number was typed and no request was held during the attach, `detach()` calls the new optional `PaymentRelay.handoverReport` with a `HandoverReport` (the typed frame's host, the frame hosts and the script hosts, as hostnames only), waits at most 5 seconds, and emits the new `not_sent` event with `reported`. `httpPaymentRelay` posts it to `POST /v1/transactions/{id}/payment/handover-report`; a backend without the endpoint answers 404 and the event carries `reported: false`. The SDK still cannot pay at such a checkout.
- 5bc08c3: Add reportOrder with the locked status and orderNumber contract, optional charged
  amount and currency, and PNG/JPEG confirmation screenshots from bytes, base64,
  Playwright pages, or CDP sessions. Validate reports before sending, return stored
  charge and screenshot metadata, and expose sanitized error codes and retryability.
  The former outcome and merchantOrderRef names were never released.
- 4a65005: Emit 3-D Secure lifecycle and typed user prompts. Let agents submit only caller-supplied checkout 3DS codes through `submitChallengeCode`, with one retry when the ACS offers the code form again, then terminal denial. App approval waits for the user; timeout or denial never retries Pay. Codes are excluded from events, logs and errors.

  Offer code prompts when the ACS form appears with no pending frame navigation. Wait for document completion and a two-second no-code settle window before asking for bank-app approval.

  Bind each code prompt to its document. Settle submitted responses for two seconds before retry or denial, including inline rejections. Submit reactive forms through their live controls and reserve attempts after a Verify click or uncertain CDP execution.

  Recognize initially disabled Verify controls, exclude alternate submit actions, follow only the original ACS HTTP redirect chain, and refuse same-origin checkout code prompts.

  Wait for ACS verification requests to finish before the two-second rejection window. Queue rejection behind received challenge responses, re-prompt replacement documents on the same attempt, and rewrite an entry-replaced input once before clicking. Pending navigation resets bank-app classification.

  Classify code inputs independently of submit readiness. Support form-associated external Verify controls and method alternatives, exclude disabled fieldsets, honor native validation opt-outs, and preserve proven refusals before any verification trigger, including native validation failures.

  Require an eligible Verify for rejection evidence. Exclude transparent controls and refuse incompatible numeric codes before entry.

  Run entry, deferred replacement settlement and Verify within one browser function. Wait 800 ms after each entry. Skip Verify when entry triggers submission, frame navigation or a challenge-frame request containing the caller argument verbatim or URL-encoded, regardless of method or resource type; telemetry without the argument does not suppress Verify. Preserve frame navigation state while the challenge request body is still being decoded.

  Use monotonic receipt deadlines for prompt and submission eligibility as well as passive responses, with private protocol correlation. Keep later starts eligible behind unconfirmed starts, retain challenges after failed end continuations, and suppress ends for dropped starts.

  Match complete raw or decoded 3DS request values, including base64, before Verify.
  Authorize queued entry against the attached challenge before typing.
  Recheck browser expiry before entry and click; settle rejection only after
  submission and ignore zero-area or collapsed challenge controls.

  Recheck live form validity after the final submission checkpoint, retaining the
  entered attempt if validity changes there. Use browser monotonic time for app
  and rejection settlement. Document promptless handoff and session restore cleanup.

  Refuse browser entry when an authorization reply arrives more than 500 ms after its request.

## 0.9.1

### Patch Changes

- 339b23f: Relay Adyen secured-field payments in JSON, nested JSON strings, URL-encoded forms and multipart forms without changing body bytes. Require all four observed placeholder ciphertexts in the Pay body; refuse unobserved ciphertexts and escaped ciphertexts that cannot be replaced byte for byte. Once secured-field blobs were observed, refuse any request whose body carries a ciphertext none of them match, whatever its field names, in the same tab, except Adyen's own calls whose decoded path names neither sessions nor payments. Formats other than top-level JSON also need a relay that swaps ciphertexts by hash; a relay that reads only a top-level JSON `paymentMethod` refuses them, and the request fails without sending card data.

## 0.9.0

### Minor Changes

- 9ca30f1: Remove `fillCard` (SAP-5470) and its types (`CardField`, `CardToFill`, `FillCardOptions`, `FillCardResult`, `FrameLike`, `LocatorLike`, `PageLike`). Breaking: its field guessing typed into card vaults' hidden decoy inputs (Shopify's expiry among them). Type the placeholder into the checkout's real card fields yourself; the README's "Typing the card" names Shopify's fields.

## 0.8.0

### Minor Changes

- c83793d: Adyen Pay now carries `adyen.placeholderBlobHashes` (SAP-5180): the sha256 hex of the four `encrypted*` blobs the page's secured-field iframes posted, observed passively in the page and never kept or logged as blobs. A Pay with any of the four unobserved fails locally with the new `adyen_placeholder_unobserved` reason and the relay is not asked. The interceptor now enables the `Page` and `Runtime` domains on armed targets.
- c83793d: Pay Adyen secured-fields checkouts through the payment relay (SAP-5180). The interceptor pauses an outgoing Adyen payment (`paymentMethod.encryptedCardNumber`, on the merchant's `/payments` call or Adyen's `/sessions/{id}/payments`) and relays it verbatim with `profileId: "adyen-checkout"` and `adyen: { clientKey }` (new optional `RelayRequest.adyen`). The relay encrypts the real card in place of the page's placeholder ciphertext and its response fulfils the page's request; a refusal fails it, so the placeholder's ciphertext is never sent on. `fillCard` types the placeholder into Adyen secured fields as on any other form.
- c83793d: Require an Adyen iframe or network signal from the same attach before relaying encrypted card payments (SAP-5180). Without one, fail locally with `unsupported_encrypted_checkout` without asking the relay. Confirmed Adyen checkouts keep the existing client-key and placeholder-hash checks; plain card requests are unchanged.

### Patch Changes

- f5a1932: Follow an Adyen payment through 3-D Secure (SAP-5281). When the relay answers a payment with `RedirectShopper`, `IdentifyShopper` or `ChallengeShopper`, the page's next details call from the same tab and checkout is watched: Adyen's own `/sessions/{id}/paymentDetails` is relayed as `adyen-checkout` with the same client key, so the relay records the final answer; a merchant's own `/payments/details` goes on unchanged with `interceptResponse`, and only its final code is reported once through the new optional `PaymentRelay.adyenResult` (`POST /v1/transactions/{id}/payment/adyen/result`) and emitted as `adyen_result`. Challenges are counted, so one payment's final answer never clears another's. The SDK never drives the challenge.
- c83793d: Take the Adyen client key only from the browser's own https requests to Adyen's checkoutshopper hosts (SAP-5180). A key the page puts in its DOM is never used; no key, or two different keys, fails the payment closed with `adyen_client_key`.
- f126ec4: Send the paying page's URL with the card relay (SAP-5356). The relay request carries an optional `pageUrl`, the top-level page's origin and path without query or fragment, so the relay can refuse a payment from a Shopify checkout other than the purchase's with `checkout_mismatch`. `pageUrl` is left out when only the frame's `ancestorOrigins` names the page, when it is off `pageOrigin`, or when it holds the placeholder. A refusal's `message` is kept and put on the `refused` event. Release only after the relay backend accepts `pageUrl` (sapiom/Sapiom#7106); an older backend answers 400.

## 0.7.0

### Minor Changes

- c5e91f1: Add `fillCard`, which types the purchase's placeholder card into a checkout's card form over a Playwright page without an LLM. It finds the fields in every frame by `autocomplete`, name, label and provider attributes (Shopify's card vault, Stripe Elements, Braintree hosted fields, Adyen secured fields, plain inputs and expiry selects), ignores the off-screen autofill copies card vaults put in each field's iframe, never types into a field whose name or id names an address or contact part unless its `autocomplete` says it is a card field (a billing- or shipping-prefixed field counts when its name or id names a card field), counts a bare `number`/`name` field only inside a card iframe on another origin (so on the page itself an unrecognised number field is reported missing, not guessed at), handles a combined MM/YY field or split month and year, types only into frames on the page origin, a built-in card-vault host or caller-listed origins, and reads each field back. It never logs or returns a card value and never presses Pay. Reword three README passages that used internal names.

### Patch Changes

- Updated dependencies [a81fcda]
  - @sapiom/analytics-core@0.4.0

## 0.6.1

### Patch Changes

- 15613e6: Forward Cookie headers for generic payment relays so merchant endpoints can use the browser session. Keep the Shopify profile header allowlist unchanged.
- 15613e6: Apply merchant `Set-Cookie` values from the relay response's optional `setCookies` field to the fulfilled payment response.

## 0.6.0

### Minor Changes

- 5cee5c4: Remove managed bank verification. `attachInterceptor` no longer registers a verification observer with the backend before a Shopify checkout, so attaching makes no extra request. `handle.verification`, the `verificationAdapter` option, the relay's `verification` transport and the `VerificationState`, `VerificationHandle` and `VerificationAdapterFactory` types are removed. Sapiom's backend never enabled the capability, so `handle.verification` was always absent with `httpPaymentRelay` or any relay that forwards to Sapiom. A custom `PaymentRelay` that supplied its own `verification` transport should drop it: the interceptor no longer reads it. A bank prompt stays in the checkout browser for the agent and the buyer to handle.

## 0.5.0

### Minor Changes

- 148d520: Add purchase-bound bank verification to the existing browser interceptor and relay credential
  channel, plus typed purchase verification responses and bounded transaction reads. Browser
  creation and ownership remain with the existing checkout integration.

  Match the backend's whole-number `maxWaitSeconds` range of 0 to 25 and keep HTTP
  deadlines active through response-body reads. Report body-read aborts as timeouts
  without retrying. Skip polling timers for verification sessions that register in
  a terminal state, and keep the adapter hook internal for now.

- 427aa77: Automatically observe supported Shopify merchant challenges on the existing browser, wait for the native completion callback and reconcile the same card-session receipt without repeating the checkout submission.

  Refuse another checkout submission when durable verification state already records a captured or launched challenge.

  Validate and bound the captured URL and single-field CReq form before reporting, preserve accepted protocol data exactly, and match the backend's 255-character card-session limit.

  Validate the CReq encoding, padding and supported message schema before capture. If optional verification registration fails, keep the existing checkout relay path available without a verification observer.

  Keep the native checkout on every registration error, including observer mismatches. With no optional observer, the interceptor preserves native Shopify submissions without blocking other merchant tabs. A registered observer retains its capture and takeover fences; the SDK never initiates another Pay to resolve uncertainty.

  Resolve challenge ancestry across browser sessions and support the verified current Shopify receipt query alongside the prior version. Before managed capture, unsupported checkout shapes and definite capture refusals preserve the native browser flow. Ambiguous reports retain the capture fence even when a later retry is refused.

  Bind the native callback to the tracked checkout and cancel oversized callback/receipt response streams before buffering their complete bodies.

  Allow the tracked checkout to navigate within its merchant origin before opening its callback, and leave definite backend termination before capture to the native checkout.

  Keep subsequent bank requests native when polling has already ended an uncaptured observation. Captured or launched challenges and ambiguous in-flight capture reports retain their submission fences.

  Discard a pending receipt read when inspection switches to native checkout before that read completes.

## Unreleased

- Discard receipt reconciliation that finishes after the checkout has returned to native handling.

- Preserve native bank requests when polling has already ended an uncaptured checkout observation, while retaining captured and ambiguous-capture fences.

- Preserve managed callback binding across checkout navigation within its merchant origin, and preserve native checkout when the backend ends observation without capturing a challenge.

- Bind the merchant callback to its original checkout frame tree, bound streamed callback/receipt responses, and clean up browser regression fixtures when setup fails.

- Follow merchant authentication frame ancestry across browser sessions, support the verified current Shopify receipt query, and retain native checkout on definite non-captures. Ambiguous captures and durable bank handoffs remain fenced.

- Preserve native checkout on every optional registration failure, including HTTP 409 observer mismatches. An unavailable observer does not block this purchase or other merchant tabs; registered observers retain their capture and takeover fences.

- Preserve the existing checkout relay path when optional verification registration fails, including a timeout or an observer mismatch.

- Validate CReq base64url encoding, padding and the supported message schema before capturing a bank challenge.

- Block repeat Shopify submissions using the backend's durable challenge flags, including after an adapter instance is replaced.

- Bound and validate captured bank forms before reporting, preserve accepted payloads unchanged, and align card-session identifiers with the backend's 255-character limit.

- Continue supported Shopify bank verification on the original browser with a one-use native callback and correlated receipt observation.

- Add transaction-bound verification observation over the existing browser CDP and relay credential channel. Preserve card-send retry fences and separate interaction from authentication and payment evidence.
- Keep the verification adapter hook internal for now, and avoid starting a polling timer when registration already returns a terminal session.

## 0.4.0

### Minor Changes

- 5b0eb88: `attachInterceptor` now takes a DevTools discovery URL (`http://` or
  `https://`), as `chromium.connectOverCDP` does. It reads the WebSocket URL from
  `json/version/` under the URL's path, with the query kept. An `https://`
  discovery URL uses TLS and must name a `wss://` WebSocket URL. Before, an
  `https://` URL went out as plain HTTP to port 80, query string included.

  An `http://` or `https://` URL whose path ends in `/devtools/browser/<id>` or
  `/devtools/page/<id>` is connected directly over `ws://` or `wss://`, so an
  `http://` DevTools URL that worked before still works, also behind a proxy path
  prefix. Any other `http://` URL is now read as a discovery URL: if it pointed at
  a WebSocket at another path, pass it as `ws://` instead. A URL with any other
  scheme is now refused before a connection opens.

### Patch Changes

- 5b0eb88: `attachInterceptor` no longer says it accepts a Playwright browser or page.
  They have no `wsEndpoint()`, so they were always refused. With Playwright, pass
  the browser's CDP URL.

## 0.3.0

### Minor Changes

- 5b00bdb: `AttachOptions.profileId` is optional. Without it the interceptor relays a paused request to any checkout: the relay sends it to its own URL when that is https to a public host and finds the card fields by the placeholder's values. Without a profile every header is forwarded except the connection's, `cookie`, and the browser's `sec-fetch-*` and `sec-ch-*` hints. A paused request with a header the relay can't take (more than 32 headers, a name over 128 characters or a value over 8192), with or without a profile, fails with the new `FailureReason` `headers_unrelayable` instead of being relayed without that header. An empty `profileId` is refused at attach.

## 0.2.0

### Minor Changes

- b386258: Interceptor event URLs are origin-only, and refusal reasons on events are sanitized. CDP attach errors use fixed messages to avoid forwarding transport details.
- 8d77192: A refused event may include optional `retryable` and `requestId`. When `retryable` is missing, the event leaves it unset. The SDK does not invent it, and polling still follows only `relay_in_progress`.

  A reason on that event passes through when it matches `/^[a-z]+(_[a-z]+)*$/` and is at most 48 characters, including a reason this package does not list. Every other reason is `unrecognized`. `RefusalReason` is that open set. `KnownRefusalReason` names the reasons the relay emits today.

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

- 150bbd7: Better debug logging for browser-pay: an optional logger now receives browser step failures, and CDP errors name the method.
- Updated dependencies [1b9a5f6]
- Updated dependencies [a76b8bd]
  - @sapiom/analytics-core@0.3.0

## 0.1.1

### Patch Changes

- 28d38d7: Document that `injectionRef` is a UUID.
- 2129006: Hold a paused card request and post the same idempotency key again when the relay returns `relay_in_progress`, until the outcome is terminal or the relay deadline passes.
- dacee97: Retry a paused card relay on attempt timeout, transport failure, and router HTTP 502, 503, or 504, using the same idempotency key, until the total deadline. One attempt defaults to 25 seconds. The total wait defaults to 55 seconds.

## 0.1.0

### Minor Changes

- 9883adf: Add `@sapiom/browser-pay`. It pauses a held placeholder over CDP and posts David's relay body to `POST /v1/transactions/{id}/payment/relay`. The idempotency key is sha256 of method, URL, and body.

  The placeholder is `{ number, injectionRef }`. `PayLogger` only has `warn`. `failed.reason` is a closed set, and a match seen after detach is `detached`. `HttpRelayOptions` has no `timeoutMs`. `AttachOptions.timeoutMs` is the relay deadline. A non-2xx relay HTTP status is a transport failure and is not read as an outcome.

## 0.0.0

Initial package. The first published version is cut by Changesets. Pauses a held placeholder over CDP and relays it to `POST /v1/transactions/{id}/payment/relay`.
