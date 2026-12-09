# @sapiom/browser-pay

Browser Pay for Sapiom Pay. The agent types a governance placeholder into checkout. This package pauses that request over CDP and hands it to Sapiom's payment relay (`POST /v1/transactions/{id}/payment/relay`). The browser is fulfilled with the processor's response, or the request fails. The placeholder is never continued.

## Sequence

1. The agent creates a checkout: UCP `create_checkout`, or, at any other checkout, a transaction with `browser-checkout` request facts (the merchant origin and the total it will pay) funded by a card.
2. Governance arms a placeholder and returns it (with `continue_url` for UCP).
3. The agent opens a browser session and drives checkout, typing the placeholder.
4. `attachInterceptor` pauses the card request, including inside a payment iframe.
5. A match is `POST /v1/transactions/{transactionId}/payment/relay`.
6. The page receives the processor status, headers, and body. A terminal refusal, an unknown outcome, or a relay error fails the paused request. `relay_in_progress` keeps the request paused and asks again with the same idempotency key.

An agent that gives up before paying cancels the purchase, which revokes the placeholder: a UCP checkout with `POST /v1/transactions/{transactionId}/ucp/checkout/cancel`, a browser-checkout purchase with `POST /v1/transactions/{transactionId}/cancel`. The browser-checkout cancel answers 409 `card_relayed` once the card was relayed; the payment is spent, and the agent completes the transaction instead.

## Typing the card

The agent types the placeholder into the checkout's own card fields. Card vaults put hidden decoy inputs next to the real ones, so target each real field by its frame and name. At a Shopify checkout each field is the one input without `data-honeypot-field` in its own `checkout.pci.shopifyinc.com` frame (`/number-`, `/expiry-`, `/verification_value-`, `/name-` in the frame path; input `name` `number`, `expiry`, `verification_value`, `name`). Focus it with `element.focus()` and type with `page.keyboard.type`: an overlay can intercept a click on the expiry.

## Processor recognition

Registered processor handlers only recognize held requests and select forwarded headers. The interceptor checks all handlers and refuses multiple claims; handlers cannot send, retry or fulfill requests. Frame membership and placeholder-origin checks use the interceptor's isolated-world contexts. Transport, duplicate waiters, correlation and request uncertainty remain shared. Adyen retains its existing secured-field path; unmatched requests retain generic handling.

A changed ciphertext has a different request identity but retains the same injection and named profile. The backend's purchase admission remains authoritative after an unknown send; recognition never grants another dispatch or falls back to a different route after refusal.

## Adyen secured fields

Encrypted payments require an iframe/target URL or network request to an exact HTTPS Adyen checkoutshopper host observed during the same attach, even if it carries no client key. Without that signal, a request that gives a value to `encryptedCardNumber`, `encryptedExpiryMonth`, `encryptedExpiryYear` or `encryptedSecurityCode` (case-insensitively, as a JSON member, a form field such as `paymentMethod[encryptedCardNumber]`, or a multipart part, including escaped or percent-encoded text) fails locally with `unsupported_encrypted_checkout` and the relay is not asked; plain card requests keep their existing flow.

Adyen secured fields encrypt the typed card inside Adyen's iframes, so the payment request carries only ciphertext of the placeholder. The interceptor recognises JSON (top-level, flat keys, or JSON inside a string), URL-encoded forms and multipart forms by a value given to a secured-field name or an observed compact JWE blob, and sends Pay to the relay with `profileId: "adyen-checkout"` and `adyen: { clientKey, placeholderBlobHashes }`, whatever `profileId` the attach names. The body goes verbatim; the relay finds each ciphertext by its hash and swaps it in place, so every other byte stays as the page sent it. A relay that still reads only a top-level JSON `paymentMethod` refuses the other formats (`card_fields_invalid`), so the request fails and no card data is sent. Only POSTs to the current page origin or the relay's allowed Adyen sessions destinations are relayed; other destinations fail locally with `destination_not_allowed`. A request to the page's own origin (the merchant's endpoint) forwards headers like a request without a profile, so its session `Cookie` and any CSRF header go too; a request to any other origin (Adyen's) forwards only `accept`, `content-type` and `origin`. Both send the page origin as `origin` when the request carries none. The relay encrypts the real card to that client key, swaps the supplied encrypted fields, sends the request, and its status, body and `Set-Cookie` values fulfil the page's request, so the page sees Adyen's own answer (authorised, refused, or a 3-D Secure action). A refusal fails the page's request: the placeholder's ciphertext is never sent on.

The client key comes only from the browser's own requests to Adyen, never from the page's DOM: an https request to exactly `checkoutshopper-test.adyen.com` or a live host (`checkoutshopper-live.adyen.com`, `-live-us`, `-live-au`, `-live-apse`, `-live-in`), including a secured-field iframe's URL, that names it in a `clientKey` query parameter, a `/securedfields/{clientKey}/` or `/clientKeys/{clientKey}` path, or an `x-client-key` header. The key must be `test_` or `live_` and up to 64 letters and digits, `test_` only from the test host and `live_` only from a live one. When no key, or two different keys, were seen in one attach, the payment fails with `adyen_client_key` and the relay is not asked.

The relay swaps only blobs this browser's secured fields produced. On every page and iframe it arms, the interceptor enables the `Page` and `Runtime` domains and installs the watcher script and its binding in the isolated world `sapiom-adyen-watch`. The script runs before page scripts in new documents; for frames already loaded before attach, `Page.createIsolatedWorld` creates that world and the script runs there too. Page scripts never see the binding, and binding calls from any other execution context are ignored. The script only listens for the `encryption` messages Adyen's secured-field iframes post to the page (a trusted `message` event from a checkoutshopper origin above whose `data` is the JSON string `{ "action": "encryption", "fieldType": …, "numKey": …, "<fieldType>": [{ "type": …, "encryptedFieldName": …, "blob": … }] }`, as adyen-web 6 sends it); it never alters, stops or re-sends them. For each of `encryptedCardNumber`, `encryptedExpiryMonth`, `encryptedExpiryYear` and `encryptedSecurityCode` the interceptor keeps the sha256 hex of the latest blob, hashed as it arrives; the blob itself is not kept. A Pay sends them as `adyen.placeholderBlobHashes`. When any of the four was never observed or is absent from the raw Pay body, any compact JWE in the body was not observed, or an escape or encoding hides a ciphertext from byte-for-byte replacement, the payment fails with `adyen_placeholder_unobserved` and the relay is not asked. Once any blob was observed, a request whose body carries a compact JWE that matches none of them is taken for a Pay too, whatever its field names (H&M, for one, posts `adyenCreditCardValues.encryptedAdyenForm.encryptedAdyenCardNumber` to its own `/en_us/v2/checkout/proceed`), so it fails the same way and the placeholder's ciphertext never reaches the merchant. Observed blobs are kept per tab, so another tab's requests are not judged against them. Requests to an `adyen.com` host whose percent-decoded path (in any letter case) contains neither `sessions` nor `payments` are exempt, and a path that can't be decoded is not: Adyen's bin lookup carries an `encryptedBin` ciphertext that no secured-field message announced. Neither blobs nor hashes appear in events or logs.

After a payment the relay answered `RedirectShopper`, `IdentifyShopper` or `ChallengeShopper`, the buyer completes 3-D Secure with the agent through the challenge API below. The next `POST` from the same tab to Adyen's own `/sessions/{id}/paymentDetails` for that session is relayed the same way (`adyen-checkout`, the same client key, no card fields), so the relay records the final answer and the page gets it. A merchant's own `/payments/details` (or `/sessions/{id}/paymentDetails` on its origin) on the same origin is sent on by its server, out of the relay's sight: that one request is continued unchanged with CDP's `interceptResponse`, the page gets its answer unchanged, and only a final code is posted to `POST /v1/transactions/{transactionId}/payment/adyen/result` with `x-api-key` and `{ "injectionRef", "resultCode", "pspReference"? }` through the optional `PaymentRelay.adyenResult`, then emitted as `adyen_result` with `resultCode`, the page's HTTP `status` and `reported`. `reported` is `false` when the backend refuses, answers `pending` (it did not accept the result), the call fails or outlasts `attemptTimeoutMs`, or the relay has no `adyenResult`; the page is never affected, and the answer's body is never logged or put in an event. Challenges are tracked per tab and checkout, with each details call bound to the challenge that admitted it; a stale answer cannot close a newer challenge. Only `Authorised`, `Refused`, `Error` and `Cancelled` close a challenge; `Pending`, `Received`, action codes and unknown answers leave it open for a later details call. Merchant details watches follow same-origin HTTP redirects to the final response, including when a redirect changes the method to `GET`; redirect bodies are not read or reported. A hop to another origin drops the watch and takes the ordinary request path. Each challenged payment's final merchant answer is reported once, and a final answer to another payment closes none. A details call with no open challenge, from another tab, or once `detach()` starts, goes on untouched; `detach()` waits for an answer that already paused. A challenging Pay answer Chrome refused to hand the page opens no challenge; one whose hand-off Chrome never confirmed may have reached the page and opens one. Both emit `relayed_unfulfilled`. If no details answer comes, nothing more is reported.

## 3-D Secure challenges

Browser Pay observes urlencoded or no-content-type form POSTs to any ACS. Field names are case-insensitive.
`challenge` starts on `creq` (3DS2) or `PaReq` (3DS1). Its `origin` is the ACS origin.
`challenge_ended` follows `cres` or `PaRes`. Its `origin` is the notification origin.
Each page has an independent challenge and deadline. Optional `pageId` is its top-level CDP target ID, captured at receipt; absent if unknown.
State and deadlines follow monotonic receipt time. Events wait for their request's successful continuation and earlier events. A dropped start emits neither a handoff nor an end; another start remains eligible until the first continuation succeeds.
An open challenge ends even if start fields repeat. Mixed start/end forms while idle open nothing. When available, private 3DS2 transaction IDs or 3DS1 `MD` correlate responses to their challenge; mismatched responses cannot close a newer challenge. Missing correlation retains per-page matching. Correlation values never enter events or logs.
On `challenge`, pause checkout automation. Wait for `challenge_prompt` with `origin`, optional `pageId`, `kind: "app" | "code"` and `attempt: 1 | 2`.
If no `challenge_prompt` arrives within a few seconds of `challenge`, hand the live window to the buyer instead of waiting for `challengeTimeoutMs`. Same-origin or unclassifiable ACS pages need this handoff.
Once you hand the window to the buyer, ignore any later `challenge_prompt` for that challenge and never call `submitChallengeCode` for it. Keep listening for lifecycle events and read the payment result.
An app challenge may later emit a `code` prompt when the bank offers a fallback such as SMS. App classification requires a complete document and 2000 ms without a code form; loading or scheduled navigation resets that window.
For `kind: "app"`, tell the user to approve in their bank app, then wait for challenge end.
The prompt's `origin` is the ACS origin, including an HTTP redirect of the original challenge request. Show this origin to the user when asking for their code. The ACS document must have a different origin from the top-level checkout page; same-origin documents receive no prompt and submission is refused.
For `kind: "code"`, ask the user for their checkout 3DS code. Pass only their reply to `await handle.submitChallengeCode(pageId, code)`.
The method types that argument into the ACS form and submits. It returns `false` without a code-bearing error when unavailable, invalid, busy or terminal.
The SDK identifies code challenges from exactly one visible, enabled text/password/tel/number input associated with a form, including fieldset disablement. Visible inputs and controls require a positive-area client rectangle and computed visibility `visible`. Zero opacity, including through ancestors, makes them invisible. Number inputs accept only caller arguments consisting entirely of ASCII digits; incompatible arguments refuse before entry without consuming the attempt. Classification does not require a submit control. At submission, controls associated through the form or an external `form` attribute are considered. Controls labeled resend, send again, new code, cancel, back, another method, other method or try another way are excluded (case-insensitive). Exactly one remaining visible submit control is required; it must become enabled after entry before clicking. Ambiguous controls cause submission to return `false` without typing; the agent then hands the browser window to the user. Enter and `requestSubmit` are never fallbacks. It inspects only that ACS frame's structure, never input values.
Use a fresh Chrome `--user-data-dir` for each checkout and delete that profile after Chrome stops. This avoids retaining codes in session restore files.
If checkout reuses a persistent Chrome profile, type 3DS codes only if you will remove that Chrome profile's `Sessions/` directory after Chrome stops (`Default/Sessions/Session_*` and `Default/Sessions/Tabs_*`, verified on Chrome 158), plus legacy `Current Session`, `Current Tabs`, `Last Session`, and `Last Tabs` files if present in that profile directory. Otherwise, hand the live window to the buyer.
Codes must come only from the user's message. Never fetch, guess, autofill or read them from the page, storage, SMS, email or another source. Never log the argument. This exception applies only to checkout 3DS; other OTP/2FA handling is unchanged.
After submission, the interceptor waits for the ACS document to finish loading with no pending navigation and no in-flight requests started by that ACS frame after submission. It then requires a code input with exactly one eligible, enabled Verify control for 2000 ms of network quiet without a challenge response. After attempt 1 this prompts attempt 2; after attempt 2 it emits `challenge_denied`. Input replacement alone does not indicate rejection. Already-received CRes/PaRes observations precede rejection settlement, including pending body reads; A later request continues independently of earlier observation body reads.
Each code prompt belongs to its exact document instance. Before submission, a replacement eligible ACS document with a code form emits a fresh prompt with the same attempt number. Prompts and submission wait for loading or scheduled frame navigation to clear. Submission checks the pinned document before typing; readiness never silently transfers to an unprompted document.
Entry, an 800 ms debounce window after each entry, microtask/animation-frame settlement, replacement handling and Verify run in one browser function. The debounce window covers short delayed entry handlers; arbitrary later timers remain outside that window. If entry replaces the input, the function writes the same caller argument into the replacement once with the same events and reselects the control. Another replacement refuses before clicking. A submit event, challenge-frame navigation, or a request from that frame containing the caller argument in its URL or body suppresses Verify, regardless of method or resource type. Matching compares whole decoded URL query and form field values or JSON string/number leaves with the caller argument or its standard/URL-safe base64 (padding optional), compares only in memory during the call, and reads an omitted request body through CDP only when `hasPostData` is true. Substrings never count. Entry-triggered verification skips the click, returns `false`, and reserves the attempt while waiting. A connected, enabled Verify click consumes the attempt even without a `submit` event. A proven refusal before any verification trigger preserves the attempt, including native validation failure. Forms with `noValidate` or Verify controls with `formNoValidate` skip that validation gate. A CDP error or timeout after invocation reserves the attempt because execution may continue; `false` alone does not authorize resending.
Encrypted or otherwise transformed payloads remain undetectable; such an ACS may receive Verify after its own auto-submit.
The browser rechecks the receipt deadline immediately before each code entry and Verify click.
An authorization reply sent before detach cannot be withdrawn; the browser refuses entry if it arrives later than 500 ms after its request.
If the form becomes invalid after entry, at the final check before Verify, the SDK skips Verify but still uses the attempt: the code is already typed and the page or ACS may submit it on its own, so it is never resent into the same attempt.
`submitChallengeCode` refuses after challenge end, timeout, denial, detach, or while awaiting a submitted code's result. Missing `pageId` or unavailable ACS frame prevents submission.
`challenge_ended` is not payment success. Read the payment result from the page, `adyen_result`, or the order; that result decides.
Adyen's real TEST ACS ends on a wrong code with `challenge_ended` and payment `Refused`, without a re-ask. `Refused` after a code is final for this checkout; never retry Pay.
Attempt 2 is offered only when the ACS itself offers the code form again.
`challenge_timeout` covers a missing response or failed response continuation. `challengeTimeoutMs` defaults to 600,000 ms.
A response received before the deadline wins if its continuation succeeds; timeout delivery waits for that result. A response received at or after the deadline cannot beat timeout, even if the timer callback runs late.
A failed end continuation retains the original deadline and permits another timely successful response. Each delivered challenge has one terminal event while attached and connected.
Detach or CDP disconnect clears observations and timers without further lifecycle events. Timers do not keep Node alive.
Timeout `origin` is the ACS origin. Treat timeout or `challenge_denied` as denied. Never press Pay again or retry after either event.
Check the merchant's order history and stop for the human.

## Report the order

A relay at add-card does not mean the purchase was charged.
After the merchant's confirmation shows an order number, report it:

```ts
import { reportOrder } from "@sapiom/browser-pay";

const order = await reportOrder({
  baseUrl,
  apiKey,
  transactionId,
  status: "placed",
  orderNumber: "ORDER-123",
  charged: { amount: "19.95", currency: "EUR" }, // Optional actual charge.
  screenshot: { page }, // Optional Playwright page or page-scoped CDP session.
  signal: AbortSignal.timeout(25_000),
});
```

Alternatively, use `not_placed` only when you know no order exists:

```ts
await reportOrder({ baseUrl, apiKey, transactionId, status: "not_placed" });
```

Only one report per purchase is accepted. A second different report returns
HTTP 409 `report_conflict`. `not_placed` keeps the purchase in progress.
`placed` requires a trimmed, non-blank `orderNumber` of at most 128 characters.
`charged` is optional and only valid with `placed`. Use a positive decimal string
(up to 12 integer and 4 fractional digits) and a three-letter uppercase ISO 4217 currency.
The SDK checks only the shape of the code; the backend refuses codes that are not
ISO 4217 with HTTP 400 `invalid_report`.
A different currency is accepted with `matchesPaymentCurrency: false` and
`exceedsAuthorized: null`. The same currency reports whether the amount exceeds
the authorization. Reporting changes no spend, budget, or amount label.
The result is `{ status, orderNumber, charged, screenshot, reportedAt }`.
`orderNumber`, `charged`, and `screenshot` can be null. `reportedAt` is an ISO timestamp.
`charged` includes `amount`, `currency`, `matchesPaymentCurrency`, and `exceedsAuthorized`.
`screenshot` includes only `contentType`, `bytes`, and `sha256`, never a storage key.

Capture ONLY the merchant's order confirmation page after the order number shows.
Never capture the payment form or any page with card fields.
Sapiom does not OCR or scrub pixels. Confirmation pages normally show only a masked card.
Accepts PNG/JPEG up to 2 MiB. The SDK checks only the file signature,
matching `contentType`, and size. The backend fully decodes and re-encodes images,
strips metadata, and may reject them with `invalid_screenshot`.
The tenant reads the image through `GET /v1/transactions/:id/order/screenshot`.

For existing bytes, pass `screenshot: { contentType: "image/png", data }` with
`Uint8Array`, `Buffer`, or canonical base64 `data`. JPEG uses `"image/jpeg"`.
`{ page }` captures the visible viewport as PNG. For a CDP connection, pass
`{ page: connection, sessionId }` for the selected page session.
Reports that fail the SDK's local checks, and screenshots with unsupported type,
signature mismatch or oversize, throw `TypeError` before any HTTP request.
Identical repeats return the first stored answer. Corrections require a human in the dashboard.
Reports are not retried automatically. HTTP failures throw `RelayHttpError` with
`status`, sanitized lowercase `code`, and `retryable` when the server supplies it.
Screenshot failures include `invalid_screenshot` and `screenshot_storage_unavailable`.
The latter is retryable and records nothing.
Two hours after the relay completed without a `placed` report, including after
`not_placed`, the purchase reads outcome unknown.
A late `placed` report changes it to paid.
Never retry Place order on silence. Check the merchant's order history and stop for the human.
The former `outcome` and `merchantOrderRef` names were unreleased and have no aliases.

## A typed placeholder that no request carried

Some processors' scripts encrypt the card in the page, so no request holds the placeholder and nothing is relayed. The SDK cannot pay at such a checkout. It reports the outcome. In the isolated world `sapiom-adyen-watch`, a second script listens for `input` and `change` events and compares each field's digits with the placeholder number's. The comparison runs in the page: on the first match the script calls its binding with a fixed string, and a field's value never crosses CDP. A field in a closed shadow root or drawn on a canvas is not seen.

When the number was typed and no request was held during the attach (no `paused` event), `detach()` calls the optional `PaymentRelay.handoverReport` before it closes the connection, waits at most 5 seconds (`attemptTimeoutMs` when that is shorter), and emits `{ type: "not_sent", url, reported }`. `url` is the origin of the frame the number was typed in. `reported` is `true` when the call resolved, also when the backend already had a report for the placeholder. It is `false` when the call failed or timed out, when the relay has no `handoverReport`, when no host could be named, and when the typed frame's own host is one the report leaves out. Nothing else about `detach()` changes, and one attach reports at most once. A process that exits without calling `detach()` reports nothing.

`httpPaymentRelay` sends the report as `POST /v1/transactions/{transactionId}/payment/handover-report` with `x-api-key`. A backend without the endpoint answers 404, which gives `reported: false`.

```json
{
  "injectionRef": "550e8400-e29b-41d4-a716-446655440000",
  "reason": "placeholder_not_sent",
  "typedFrameHost": "pay.processor.example",
  "frameHosts": ["shop.example", "pay.processor.example"],
  "scriptHosts": ["js.processor.example", "cdn.shop.example"],
  "sdkVersion": "0.10.0"
}
```

Every host is a lowercase hostname, with no scheme, port, path or query. `typedFrameHost` is the frame the number was first typed in, read from that frame, or from its target's URL when the frame has no http(s) origin, or the first of `frameHosts` when neither names a host. `frameHosts` holds at most 16 hosts: the pages and iframes attached when the number was typed, then those attached at `detach()`, pages first. An iframe that shares its page's CDP target is not listed. `scriptHosts` holds at most 48: the hosts of script requests paused since attach. A host is left out when it is longer than 128 characters, has a character outside `a-z`, `0-9`, `.` and `-`, or holds 13 or more digits in a row once `.` and `-` are removed. The answer is `{ "recorded": true }`, or `{ "recorded": false }` when the placeholder already had a report.

The report says the number was typed and no request was held. A checkout abandoned after typing, and a card sent over a WebSocket or from a worker, report the same as a card encrypted in the page.

## Relay contract

`POST /v1/transactions/{transactionId}/payment/relay` with `x-api-key`. `transactionId` is only in the path. The JSON body is:

```json
{
  "injectionRef": "550e8400-e29b-41d4-a716-446655440000",
  "profileId": "shopify-card-vault",
  "pageOrigin": "https://shop.example",
  "pageUrl": "https://shop.example/checkouts/cn/<token>/en-us",
  "request": {
    "method": "POST",
    "url": "https://checkout.pci.shopifyinc.com/sessions",
    "headers": { "content-type": "application/json" },
    "body": "<paused request body, placeholder included>"
  },
  "idempotencyKey": "<sha256 hex of method, url, and body>"
}
```

`injectionRef` is a UUID. `profileId` is sent only when `AttachOptions.profileId` is set, or as `adyen-checkout` for an Adyen secured-fields payment, which also carries `"adyen": { "clientKey": "test_…", "placeholderBlobHashes": { "encryptedCardNumber": "<sha256 hex>", … } }` and no placeholder in its body; without it the relay sends the request to its own URL when that is https to a public host, and finds the card fields in a JSON or form body by the placeholder's values. `pageOrigin` is the top-level page origin. `pageUrl` is the top-level page's origin and path (`location.origin + location.pathname`), read from the top page, or from its target URL when that read fails; its query and fragment are never sent. It is left out when there is no top page to read (a frame's `location.ancestorOrigins` has no path), when it isn't on `pageOrigin`, or when it holds the placeholder. For a Shopify UCP purchase the relay compares the page's `/checkouts/cn/<token>` with the purchase's checkout and refuses `checkout_mismatch` when they differ; without `pageUrl` it sends as before. `headers` is a lowercased string map. With a profile this client sends only `accept`, `content-type`, and `shopify-identification-signature`. Without one it sends every header except the connection's, `host`, `content-length`, and the browser's `sec-fetch-*` and `sec-ch-*` hints. That includes `Cookie`, `Authorization`, and any other credential the checkout sends with its payment request, since the relay has to send the same request on; the relay records their names, never their values. The relay takes at most 32 headers, each name at most 128 characters and each value at most 8192. For generic requests, a `Cookie` value over 8192 characters first loses pairs whose names are exactly `_ga`, `_gid`, `_gat`, `_fbp`, `_fbc`, `_ttp`, `_clck`, or `_clsk`, or start with `_ga_`, `_gat_`, `_gcl_`, `_hj`, `_uet`, `ajs_`, `amplitude`, `amp_`, `mp_`, `_tt_`, or `_pin_`. Empty pairs are dropped on this trim path; an empty result omits `Cookie`. Fitting cookies stay unchanged. If the remaining cookie still exceeds the value limit (even from a single non-analytics cookie), or would exceed the header count, the whole `Cookie` header is omitted and payment still relays. When a paused request has any other header past those limits, it fails with `headers_unrelayable` and nothing is relayed: a request missing a header (a CSRF token, an authorization) could be refused after the card was sent. `idempotencyKey` is sha256 of method, URL, and body, separated by NUL. It is not sent as a header. Shopify's card iframe retries share one key. Do not log or persist `request.headers` or `request.body`.

Success:

```json
{
  "outcome": "relayed",
  "response": {
    "status": 200,
    "headers": { "content-type": "application/json" },
    "setCookies": ["session=abc; Path=/; HttpOnly"],
    "body": "<processor body>"
  }
}
```

`response.body` is the string the page should read. `response.headers` is a string map. Hop-by-hop headers are dropped because CDP sends the body bytes itself. `response.setCookies` is optional: the merchant's raw `Set-Cookie` values, one per entry and never comma-joined. Each becomes its own `Set-Cookie` header on the fulfilled response, with or without a profile, so the browser stores the cookies and sends them on its next request. If `response.headers` also contains `set-cookie`, both entries are emitted; `setCookies` is applied last, so it wins in the cookie jar. A relay response whose `setCookies` is not an array of strings is rejected like any other malformed response. Browser Pay never logs cookie values. End to end this works only when the Sapiom relay backend and Basis Theory return the merchant's `Set-Cookie` values in `setCookies`; until then the field is absent and nothing changes.

Refusal, nothing forwarded. `retryable`, `requestId` and `message` are optional. A relay may omit any of them. `message` is the agent's next step in plain text; it never names the request, the card or the page.

```json
{
  "outcome": "refused",
  "reason": "checkout_mismatch",
  "retryable": false,
  "requestId": "req_example",
  "message": "Cancel this purchase and create a new one."
}
```

### Known refusal reasons

- `unknown_injection`
- `injection_expired`
- `payment_released`
- `key_rotated`
- `already_relayed`
- `relay_in_progress`
- `card_removed`
- `payment_not_authorized`
- `total_changed`
- `destination_not_allowed`
- `card_fields_invalid`
- `merchant_mismatch`
- `provider_unavailable`
- `merchant_unavailable`
- `card_unavailable`
- `payments_stopped`
- `sapiom_error`
- `relaying_under_other_key`
- `stale_generation`
- `checkout_mismatch`

### Checkouts that send the card more than once

Some checkouts send the card to their processor in more than one request, for example one when the buyer continues past the card form and another when the buyer places the order. The interceptor keeps no count of sends. Relayable held requests that differ in method, URL, or body have different idempotency keys, and each is posted to the relay on its own; the relay alone decides whether a later one is sent. The relay may refuse a later request with a reason such as `already_relayed` or `checkout_mismatch`, and only that request fails; an earlier request the relay answered stays fulfilled. Requests identical in method, URL, and body share one key, as before: overlapping ones share one relay call, and after an `unknown` outcome an identical request fails without another relay call within the same interceptor instance. A new attachment has fresh local state; durable admission remains the backend’s responsibility. Requests that fail local validation, such as an oversized non-Cookie header, fail before any relay call.

### Refusal event

On the `refused` event, a reason passes through when it matches `/^[a-z]+(_[a-z]+)*$/` and is at most 48 characters. The SDK replaces every other reason with `unrecognized`. `httpPaymentRelay().relay()` still returns the reason, `requestId` and `message` the relay sent, after it drops a non-boolean `retryable`, a `requestId` or `message` that is empty or not a string, and any other key.

If you do not handle a reason, stop and read the purchase.

On the event, `message` is present when the relay sent one and it holds neither the placeholder nor a run of 13 or more digits. It is not logged.

`retryable` is optional. If it is missing, the relay did not say whether to try again. The SDK does not invent `retryable` and does not retry on it. Only `relay_in_progress` keeps the pause. The paused request stays open and the same idempotency key is posted again until the outcome is terminal or the deadline passes.

On that event, `requestId` is present only when it passes these checks. The id is 1 to 64 characters from `[A-Za-z0-9_-]`. It has no run of 13 or more digits. Removing `_` and `-` does not leave only digits when the result is 13 to 19 characters. A longer all-digit result, including the nil UUID, is kept. The id does not contain the held placeholder after every character outside `[A-Za-z0-9]` is removed from the placeholder and `_` and `-` are removed from the id. The SDK omits any other id. `requestId` is not logged. An id-shaped secret is not distinguishable from a request id.

Event `url` is origin-only (`scheme://host[:port]`), with any held placeholder masked. An opaque origin uses its scheme (for example, `about:`); an unparseable URL is `""`. Paths, queries, fragments, and userinfo are never included. Attach errors use fixed messages and do not include transport details. CDP command failures and timeouts name the method that was sent (`CDP command failed: Target.setAutoAttach`, `CDP command timed out: Target.setAutoAttach`) and do not include the browser's error text.

No answer after the send:

```json
{ "outcome": "unknown" }
```

The injection is consumed. The paused request fails and the same body is not sent again.

A redirect, a non-2xx HTTP status other than 502, 503, or 504, or an unreadable body fails the paused browser request. The payment relay returns HTTP 200 for every outcome, so a 401 or 500 is not read as `unknown` or `refused`. It is not fulfilled with the error JSON. A transport error, a per-attempt timeout, and a router HTTP 502, 503, or 504 are posted again with the same idempotency key. If fulfill fails, the paused request is failed and the agent event is `relayed_unfulfilled`.

## What an agent does

```typescript
import { attachInterceptor, httpPaymentRelay } from "@sapiom/browser-pay";

const handle = await attachInterceptor(cdpUrl, {
  relay: httpPaymentRelay({
    baseUrl: process.env.SAPIOM_BASE_URL ?? "https://api.sapiom.ai",
    apiKey: process.env.SAPIOM_API_KEY,
    transactionId,
  }),
  profileId: "shopify-card-vault",
  placeholder,
});
```

`cdpUrl` is the browser's CDP WebSocket URL (`ws://` or `wss://`) or its DevTools discovery URL (`http://` or `https://`, such as `http://localhost:9222`). For a discovery URL, the SDK reads the WebSocket URL from `json/version/` under the URL's path, with the query kept. An `https://` discovery URL must name a `wss://` WebSocket URL. The SDK connects to the WebSocket URL that the discovery endpoint names, so trust the discovery endpoint as much as the browser. An `http://` or `https://` URL whose path ends in `/devtools/browser/<id>` or `/devtools/page/<id>`, also behind a proxy path prefix, is connected directly. Any other scheme is refused before a connection opens. A Puppeteer `Browser` or `Page` also works when its `wsEndpoint()` gives that URL; a browser launched with `pipe: true` has none and is refused. A Playwright `Browser` or `Page` has no `wsEndpoint()` and is refused with an error that says so. A Playwright `BrowserServer` does have a `wsEndpoint()`, but that URL speaks Playwright's own protocol, not CDP, so attach fails with a CDP error (`CDP command failed: Target.setAutoAttach`), not with that message. With Playwright, attach to the CDP URL, then connect Playwright to the same URL with `chromium.connectOverCDP(cdpUrl)`. For an `http(s)://…/devtools/…` URL, give Playwright its `ws://` or `wss://` form, because `connectOverCDP` reads every `http(s)` URL as a discovery URL.

For a Shopify checkout, `profileId: "shopify-card-vault"` keeps the recorded profile's stricter checks. For any other checkout, leave `profileId` out:

```typescript
const handle = await attachInterceptor(cdpUrl, {
  relay: httpPaymentRelay({ baseUrl, apiKey, transactionId }),
  placeholder,
});
```

On `checkout_mismatch` the card was paid from a checkout page other than the purchase's, and nothing was sent. Do not retry the payment on that page. Cancel the purchase, and create a new one under a new idempotency key only if the cancel result's `nextAction` says to. If the cancel times out, reports `change_unconfirmed`, leaves the checkout open or its `nextAction` is for a person (`actor: human`), stop: do not repeat the cancel, create another purchase or pay, and tell the user the outcome is unconfirmed. A person resolves it with the merchant, keeping the cancel request and its idempotency key. At a password-protected store, Shopify sends a browser without the store's password cookie to `/password`, and reopening `continueUrl` then opens a new, empty checkout. Enter the store password before opening the new purchase's `continueUrl`.

The relay records every request it is asked to send (host, path, header names, the body's shape and where the card fields were, never a value). It refuses `destination_not_allowed` for a URL that isn't https to a public host or a method other than POST, and `card_fields_invalid` when the placeholder's number isn't in the body exactly once, a card field can't be told apart from another holding the same value, or a card number shows up in the URL or headers. A form that encrypts card fields in the page never shows the placeholder, so it can't be relayed this way; Adyen secured fields use the `adyen-checkout` profile instead (see above), and any other is reported at `detach()` as `not_sent`. A provider may decline a card sent from the card vault's servers rather than the user's browser.

`baseUrl` must be https, or plain http to a loopback host (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Any other `http://` URL makes `httpPaymentRelay` throw a `CredentialChannelError` before a request is sent. On a trusted private network, set `SAPIOM_ALLOW_INSECURE_HTTP=1`. Redirects from the relay are always refused.

Call `handle.on` after `attachInterceptor` resolves. Events emitted while attach was running, including a target that could not arm Fetch, are delivered to that first subscriber.

The optional `logger` also receives `request body unreadable` with fixed fields: `reason` (`missing_network_id`, `command_failed`, `empty_body_reply`, `multipart_file_omitted`, `text_not_exact`), `source` (`inline`, `entries`, `network`, `none`), `recognition` (`before_match`, `after_match`), and `category` (`xhr`, `fetch`, `document`, `ping`, `unknown`, `other`). The category comes from CDP resource type; it does not identify payment traffic or a processor. `before_match` means the body could not be read before matching; `after_match` means the reader could not establish that a recognized candidate’s original bytes were preserved exactly. Decoded text containing U+FFFD is conservatively refused even when it could be a literal character. These diagnostics contain no request data or browser identifiers and do not change refusal behavior. A filtering logger must explicitly allow this event and its bounded fields.

An optional `logger` receives `browser step failed` when arming `Fetch.enable` fails, and when a nested auto-attach, resume, `Target.getTargets`, existing-frame attach, or close fails.

A request is relayed when the held placeholder number appears in the URL or body. An exact match counts, and so do digits split by spaces or dashes, including the URL-encoded and JSON-escaped forms of those separators. `placeholder` is `{ number, injectionRef }`. `injectionRef` is a UUID. Sapiom decides whether the number is valid when the relay receives it. A paused request that does not hold the placeholder is continued.

A relayed response fails the paused request only when that response contains the held placeholder number.

Identical in-flight retries (same method, URL, and body) share one relay poll, including the backoff. This holds across tabs: one placeholder pays once, so a second tab sending the same request gets the first tab's outcome, and the relay sees only the first tab's `pageUrl`. `AttachOptions.timeoutMs` is the total deadline. It defaults to 55 seconds: two 25 second attempts plus backoff, so a first attempt cut near the router limit can still be read back by a second POST. `AttachOptions.attemptTimeoutMs` is one POST. It defaults to 25 seconds so the client aborts before a router cuts the socket at 30 seconds. While the relay answers `relay_in_progress`, or an attempt times out, or the transport fails, or the router returns 502, 503, or 504, the same key is posted again after a bounded backoff. At the deadline the paused request fails with `timeout`. A relay that ignores abort still fails when the deadline passes. One waiter's timeout does not abort a later waiter of the same flight. A terminal refusal is logged once. `outcome: "unknown"` is not sent again. HTTP 502, 503, and 504 retries are how `httpPaymentRelay` classifies a failure. A custom relay is retried when the attempt abort rejects its promise.

Captcha widgets, extension pages, and workers are not paused. A blank iframe, including `about:blank`, stays paused so a navigation onto the card URL cannot slip through. A placeholder that shows up on any other page or iframe is relayed.

Child iframes are auto-attached with `waitForDebuggerOnStart`. `Fetch.enable` runs on each child session before it is resumed. An iframe that already exists is attached before `attachInterceptor` resolves. A paused request whose CDP session was never attached is failed.

`detach()` fails in-flight paused requests before it disables Fetch. A process crash or a dropped CDP socket can still let Chrome continue those requests. WebSocket frames, client-side-encrypted card payloads other than Adyen's, and worklet targets are not visible to this check, and the SDK cannot pay through them. When the placeholder number was typed and no request was held, `detach()` reports that outcome and emits `not_sent` (see [A typed placeholder that no request carried](#a-typed-placeholder-that-no-request-carried)).

`examples/attach.ts` is the agent-side script. It is not published.

## Bolt document session (inactive)

`BoltDocumentSession` implements the key/continuation boundary; `attachInterceptor` does not register it. An integrating handler must pass the current CDP session, frame, loader and held injection identity on every call, relay document events, and call `close()` on detach or purchase cancellation. It must obtain both same-environment key responses before substituting the page's key response. Call `keyFulfilled` only after CDP confirms the substitute response reached the page; until then capture refuses. A failed substitution must close the session.

`capture` verifies the exact sealed held placeholder by re-encryption, without opening arbitrary page ciphertext. The original sealed body and a document/request/key binding go through the existing authorized relay; the placeholder is never sent to Bolt. `continue` accepts only a matching token projection, reseals it to the page's original sender and destroys the substitute secret. Keys expire after two minutes. A changed request needs a new authorized lifecycle; identical capture retries retain one binding. The protected response handle never enters this SDK contract.

The backend adapter, shared dispatcher registration, protected reactor installation and live merchant acceptance remain separate release dependencies. This export alone does not enable Bolt checkout.
### Local request correlation

Set `requestCorrelation: true` on `attachInterceptor` to attach a local numeric `requestOrdinal` to `paused`, `failed`, `refused`, `relayed`, and `relayed_unfulfilled` request events and to `request body unreadable` logger fields. Ordinals start at one for each interceptor handle, increase for each new request pause, and are not CDP identifiers. Scope them to that handle; they are not globally unique. An exact duplicate notification while a request remains active retains its ordinal and produces no extra relay call. A later pause, including a redirect or reused CDP ID, gets a new ordinal.

`RelayCallOptions.requestOrdinal` identifies the original request that started a relay flight. Terminal events carry `relayRequestOrdinal` once a request has joined a flight: identical concurrent requests have distinct `requestOrdinal` values but share the original `relayRequestOrdinal` and one relay call. Polls keep the original ordinal. Map known request semantics in your in-process relay wrapper under that original ordinal; an unbound read failure remains unclassified. These fields never enter the backend relay DTO. Wrappers must forward the optional relay options to preserve correlation.

`relayed` follows confirmed `Fetch.fulfillRequest`; `relayed_unfulfilled` means delivery to the page failed or is uncertain. Neither event establishes a merchant order. URLs on events remain origins only. Correlation is off by default and does not change relay, retry or fulfillment behavior.

### Selecting registered processors

`processorProfiles: [{ profileId: "cardconnect", environment: "test" }]` selects caller-known released processor/environment pairs. Environments are `test` or `live`. Omitted/empty selection enables no new registered processors. This setting is copied at attachment and never sent as backend authorization. Ordinary unrelated traffic continues; positively recognized held-placeholder traffic for an unselected environment fails as `unsupported_encrypted_checkout` before relay. Recognition still checks all handlers and refuses ambiguity. There is no fallback after relay refusal or uncertainty. The existing `profileId` route override and generic/Adyen behavior are independent.
