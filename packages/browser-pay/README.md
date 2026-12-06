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

## Before Place order

Use `findInFrames(page, { role: "button", name })` for nested iframe buttons.
It returns a visible, enabled candidate whose centre hit, by Chrome's own geometry
and hit test through every frame, including OOPIFs, lands on the candidate or a
non-interactive, non-embedded descendant.
It does not run or inspect page script, so script that cancels or stops events
is out of scope, as is anything inside a closed shadow root, which page script
cannot see, and a role or disabled state that a custom element sets only through
ElementInternals, which are not attributes.
Embedded, disabled, covered, clipped, or pointer-blocked matches are skipped
in DOM/frame order, within one deadline.
Without Chrome CDP access, discovery fails closed with `ElementNotFoundError`.
It never clicks, scrolls, focuses, or dispatches input.
Read `totalText` from the TOTAL element only, not a paragraph.
Accept one amount with one currency marker, optionally after one label below.
Labels are case-insensitive, with optional trailing colon. No other words fit.
Currency qualifiers such as `US $` or `Canadian dollars` are unsupported.
A bare `$` passes only when the transaction is in a dollar currency (USD, CAD, AUD, NZD, SGD, HKD and other `$` dollars), and a bare `¥` only for JPY or CNY. A bare symbol never stands in for any other currency; otherwise it is a currency mismatch.

| Total labels         |
| -------------------- |
| Total                |
| Order total          |
| Grand total          |
| Total due            |
| Amount due           |
| Montant total        |
| Total TTC            |
| Total de la commande |
| Gesamtsumme          |
| Total a pagar        |

Read `cardText` from the card element only. Its case-insensitive grammar accepts
an optional brand, optional words below, an optional single colon after the final
prefix word, masks (`• * · x X . -`), then exactly four trailing ASCII digits.
Whitespace is allowed. Unlisted words, including expiry/month names, refuse.

| Card prefix            | Allowed values                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------- |
| Optional brand         | Visa, Mastercard, American Express, Amex, Discover, CB, Carte Bancaire, JCB, Maestro    |
| Optional words/phrases | card, carte, credit, debit, ending, ending in, ends in, se terminant par, finissant par |

Both fields refuse 13+ Unicode decimal digits, including single space, NBSP,
narrow NBSP, dash, dot, comma, or apostrophe separators, even without `last4`.
Mismatch amounts with more than nine integer digits are redacted as `unsupported`.
Call `assertBeforeSubmit(approved, { totalText, cardText })` with the transaction's
`purchase.total` and placeholder's `last4`. On mismatch, do not submit.
Stop for the human. Keep merchant selectors in your own code.

### Placing the order once

Use [place-order-once.ts](examples/place-order-once.ts) with a persistent journal.
After any non-success at Place order, read order history, report it, and stop for the human.
Never retry automatically; retry only after explicit human confirmation for that transaction.
The journal records the attempt before clicking, so a crash blocks the next run.
A crash can leave a `.lock` directory; inspect history before removing that lock by hand.
See [amazon-fr.ts](examples/amazon-fr.ts) for a review-first recipe; `PLACE_ORDER=1` enables submission.
Only a human may set `HUMAN_CONFIRMED_RETRY=<transactionId>` after inspecting history.
The recipe pauses for 3-D Secure before each click and rejects hidden or competing total/card evidence.
Pending/error wording or an unconfirmed reference stops for human review; unreadable history returns `historyUnavailable: true`.

### The checkout browser

Start a separate headed Chrome profile, then open the merchant cart in that window.

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="$HOME/.sapiom-checkout-chrome" --remote-debugging-port=9222
```

Use stock `@sapiom/browser-pay` and Playwright on the same `CDP_URL` (default `http://127.0.0.1:9222`).
Run `npx tsx examples/amazon-fr.ts` from this package with `TRANSACTION_ID`, `INJECTION_REF`, `PLACEHOLDER_NUMBER`, `SAPIOM_API_KEY`, `APPROVED_TOTAL` (for example `13.59`), and `APPROVED_CURRENCY` (`EUR`).
Complete sign-in, OTP, captcha, and 3-D Secure yourself in the window when requested, then rerun after checking order history.

## Typing the card

The agent types the placeholder into the checkout's own card fields. Card vaults put hidden decoy inputs next to the real ones, so target each real field by its frame and name. At a Shopify checkout each field is the one input without `data-honeypot-field` in its own `checkout.pci.shopifyinc.com` frame (`/number-`, `/expiry-`, `/verification_value-`, `/name-` in the frame path; input `name` `number`, `expiry`, `verification_value`, `name`). Focus it with `element.focus()` and type with `page.keyboard.type`: an overlay can intercept a click on the expiry.

## Adyen secured fields

Encrypted payments require an iframe/target URL or network request to an exact HTTPS Adyen checkoutshopper host observed during the same attach, even if it carries no client key. Without that signal, a request that gives a value to `encryptedCardNumber`, `encryptedExpiryMonth`, `encryptedExpiryYear` or `encryptedSecurityCode` (case-insensitively, as a JSON member, a form field such as `paymentMethod[encryptedCardNumber]`, or a multipart part, including escaped or percent-encoded text) fails locally with `unsupported_encrypted_checkout` and the relay is not asked; plain card requests keep their existing flow.

Adyen secured fields encrypt the typed card inside Adyen's iframes, so the payment request carries only ciphertext of the placeholder. The interceptor recognises JSON (top-level, flat keys, or JSON inside a string), URL-encoded forms and multipart forms by a value given to a secured-field name or an observed compact JWE blob, and sends Pay to the relay with `profileId: "adyen-checkout"` and `adyen: { clientKey, placeholderBlobHashes }`, whatever `profileId` the attach names. The body goes verbatim; the relay finds each ciphertext by its hash and swaps it in place, so every other byte stays as the page sent it. A relay that still reads only a top-level JSON `paymentMethod` refuses the other formats (`card_fields_invalid`), so the request fails and no card data is sent. Only POSTs to the current page origin or the relay's allowed Adyen sessions destinations are relayed; other destinations fail locally with `destination_not_allowed`. A request to the page's own origin (the merchant's endpoint) forwards headers like a request without a profile, so its session `Cookie` and any CSRF header go too; a request to any other origin (Adyen's) forwards only `accept`, `content-type` and `origin`. Both send the page origin as `origin` when the request carries none. The relay encrypts the real card to that client key, swaps the supplied encrypted fields, sends the request, and its status, body and `Set-Cookie` values fulfil the page's request, so the page sees Adyen's own answer (authorised, refused, or a 3-D Secure action). A refusal fails the page's request: the placeholder's ciphertext is never sent on.

The client key comes only from the browser's own requests to Adyen, never from the page's DOM: an https request to exactly `checkoutshopper-test.adyen.com` or a live host (`checkoutshopper-live.adyen.com`, `-live-us`, `-live-au`, `-live-apse`, `-live-in`), including a secured-field iframe's URL, that names it in a `clientKey` query parameter, a `/securedfields/{clientKey}/` or `/clientKeys/{clientKey}` path, or an `x-client-key` header. The key must be `test_` or `live_` and up to 64 letters and digits, `test_` only from the test host and `live_` only from a live one. When no key, or two different keys, were seen in one attach, the payment fails with `adyen_client_key` and the relay is not asked.

The relay swaps only blobs this browser's secured fields produced. On every page and iframe it arms, the interceptor enables the `Page` and `Runtime` domains and installs the watcher script and its binding in the isolated world `sapiom-adyen-watch`. The script runs before page scripts in new documents; for frames already loaded before attach, `Page.createIsolatedWorld` creates that world and the script runs there too. Page scripts never see the binding, and binding calls from any other execution context are ignored. The script only listens for the `encryption` messages Adyen's secured-field iframes post to the page (a trusted `message` event from a checkoutshopper origin above whose `data` is the JSON string `{ "action": "encryption", "fieldType": …, "numKey": …, "<fieldType>": [{ "type": …, "encryptedFieldName": …, "blob": … }] }`, as adyen-web 6 sends it); it never alters, stops or re-sends them. For each of `encryptedCardNumber`, `encryptedExpiryMonth`, `encryptedExpiryYear` and `encryptedSecurityCode` the interceptor keeps the sha256 hex of the latest blob, hashed as it arrives; the blob itself is not kept. A Pay sends them as `adyen.placeholderBlobHashes`. When any of the four was never observed or is absent from the raw Pay body, any compact JWE in the body was not observed, or an escape or encoding hides a ciphertext from byte-for-byte replacement, the payment fails with `adyen_placeholder_unobserved` and the relay is not asked. Once any blob was observed, a request whose body carries a compact JWE that matches none of them is taken for a Pay too, whatever its field names (H&M, for one, posts `adyenCreditCardValues.encryptedAdyenForm.encryptedAdyenCardNumber` to its own `/en_us/v2/checkout/proceed`), so it fails the same way and the placeholder's ciphertext never reaches the merchant. Observed blobs are kept per tab, so another tab's requests are not judged against them. Requests to an `adyen.com` host whose percent-decoded path (in any letter case) contains neither `sessions` nor `payments` are exempt, and a path that can't be decoded is not: Adyen's bin lookup carries an `encryptedBin` ciphertext that no secured-field message announced. Neither blobs nor hashes appear in events or logs.

After a payment the relay answered `RedirectShopper`, `IdentifyShopper` or `ChallengeShopper`, the buyer completes 3-D Secure in the page; the SDK never drives it. The next `POST` from the same tab to Adyen's own `/sessions/{id}/paymentDetails` for that session is relayed the same way (`adyen-checkout`, the same client key, no card fields), so the relay records the final answer and the page gets it. A merchant's own `/payments/details` (or `/sessions/{id}/paymentDetails` on its origin) on the same origin is sent on by its server, out of the relay's sight: that one request is continued unchanged with CDP's `interceptResponse`, the page gets its answer unchanged, and only a final code is posted to `POST /v1/transactions/{transactionId}/payment/adyen/result` with `x-api-key` and `{ "injectionRef", "resultCode", "pspReference"? }` through the optional `PaymentRelay.adyenResult`, then emitted as `adyen_result` with `resultCode`, the page's HTTP `status` and `reported`. `reported` is `false` when the backend refuses, answers `pending` (it did not accept the result), the call fails or outlasts `attemptTimeoutMs`, or the relay has no `adyenResult`; the page is never affected, and the answer's body is never logged or put in an event. Challenges are tracked per tab and checkout, with each details call bound to the challenge that admitted it; a stale answer cannot close a newer challenge. Only `Authorised`, `Refused`, `Error` and `Cancelled` close a challenge; `Pending`, `Received`, action codes and unknown answers leave it open for a later details call. Merchant details watches follow same-origin HTTP redirects to the final response, including when a redirect changes the method to `GET`; redirect bodies are not read or reported. A hop to another origin drops the watch and takes the ordinary request path. Each challenged payment's final merchant answer is reported once, and a final answer to another payment closes none. A details call with no open challenge, from another tab, or once `detach()` starts, goes on untouched; `detach()` waits for an answer that already paused. A challenging Pay answer Chrome refused to hand the page opens no challenge; one whose hand-off Chrome never confirmed may have reached the page and opens one. Both emit `relayed_unfulfilled`. If no details answer comes, nothing more is reported.

## 3-D Secure challenges

Browser Pay observes urlencoded or no-content-type form POSTs to any ACS. Field names are case-insensitive.
`challenge` starts on `creq` (3DS2) or `PaReq` (3DS1). Its `origin` is the ACS origin.
`challenge_ended` follows `cres` or `PaRes`. Its `origin` is the notification origin.
Each page has an independent challenge and deadline. Optional `pageId` is its top-level CDP target ID, captured at receipt; absent if unknown.
State and deadlines follow receipt order. Events wait for their request's successful continuation and earlier events.
An open challenge ends even if start fields repeat. Mixed start/end forms while idle open nothing.
On `challenge`, stop driving the page and hand the headed window to the buyer.
For a managed session, hand over its live view. Never read or type the code.
Wait for `challenge_ended`, then read the page's result. It does not confirm payment.
`challenge_timeout` covers a missing response or failed response continuation. `challengeTimeoutMs` defaults to 600,000 ms.
A response received before the deadline wins if its continuation succeeds; timeout delivery waits for that result.
A failed continuation retains the original deadline. Each delivered challenge has one terminal event while attached and connected.
Detach or CDP disconnect clears observations and timers without further lifecycle events. Timers do not keep Node alive.
Timeout `origin` is the ACS origin. Never press Pay again or retry after this event.
Check the merchant's order history and stop for the human.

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

The relay records every request it is asked to send (host, path, header names, the body's shape and where the card fields were, never a value). It refuses `destination_not_allowed` for a URL that isn't https to a public host or a method other than POST, and `card_fields_invalid` when the placeholder's number isn't in the body exactly once, a card field can't be told apart from another holding the same value, or a card number shows up in the URL or headers. A form that encrypts card fields in the page never shows the placeholder, so it can't be relayed this way; Adyen secured fields use the `adyen-checkout` profile instead (see above). A provider may decline a card sent from the card vault's servers rather than the user's browser.

`baseUrl` must be https, or plain http to a loopback host (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Any other `http://` URL makes `httpPaymentRelay` throw a `CredentialChannelError` before a request is sent. On a trusted private network, set `SAPIOM_ALLOW_INSECURE_HTTP=1`. Redirects from the relay are always refused.

Call `handle.on` after `attachInterceptor` resolves. Events emitted while attach was running, including a target that could not arm Fetch, are delivered to that first subscriber.

An optional `logger` receives `browser step failed` when arming `Fetch.enable` fails, and when a nested auto-attach, resume, `Target.getTargets`, existing-frame attach, or close fails.

A request is relayed when the held placeholder number appears in the URL or body. An exact match counts, and so do digits split by spaces or dashes, including the URL-encoded and JSON-escaped forms of those separators. `placeholder` is `{ number, injectionRef }`. `injectionRef` is a UUID. Sapiom decides whether the number is valid when the relay receives it. A paused request that does not hold the placeholder is continued.

A relayed response fails the paused request only when that response contains the held placeholder number.

Identical in-flight retries (same method, URL, and body) share one relay poll, including the backoff. This holds across tabs: one placeholder pays once, so a second tab sending the same request gets the first tab's outcome, and the relay sees only the first tab's `pageUrl`. `AttachOptions.timeoutMs` is the total deadline. It defaults to 55 seconds: two 25 second attempts plus backoff, so a first attempt cut near the router limit can still be read back by a second POST. `AttachOptions.attemptTimeoutMs` is one POST. It defaults to 25 seconds so the client aborts before a router cuts the socket at 30 seconds. While the relay answers `relay_in_progress`, or an attempt times out, or the transport fails, or the router returns 502, 503, or 504, the same key is posted again after a bounded backoff. At the deadline the paused request fails with `timeout`. A relay that ignores abort still fails when the deadline passes. One waiter's timeout does not abort a later waiter of the same flight. A terminal refusal is logged once. `outcome: "unknown"` is not sent again. HTTP 502, 503, and 504 retries are how `httpPaymentRelay` classifies a failure. A custom relay is retried when the attempt abort rejects its promise.

Captcha widgets, extension pages, and workers are not paused. A blank iframe, including `about:blank`, stays paused so a navigation onto the card URL cannot slip through. A placeholder that shows up on any other page or iframe is relayed.

Child iframes are auto-attached with `waitForDebuggerOnStart`. `Fetch.enable` runs on each child session before it is resumed. An iframe that already exists is attached before `attachInterceptor` resolves. A paused request whose CDP session was never attached is failed.

`detach()` fails in-flight paused requests before it disables Fetch. A process crash or a dropped CDP socket can still let Chrome continue those requests. WebSocket frames, client-side-encrypted card payloads other than Adyen's, and worklet targets are not visible to this check.

`examples/attach.ts` is the agent-side script. It is not published.
