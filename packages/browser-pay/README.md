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

## Filling the card form

`fillCard(page, card)` types the placeholder into the checkout's card form, so the agent does not have to find and type into card fields itself. `page` is a Playwright page connected to the same browser with `chromium.connectOverCDP(cdpUrl)`; `card` is the placeholder's `number`, `expMonth`, `expYear` and `cvc`, plus an optional cardholder `name`.

```typescript
import {
  attachInterceptor,
  fillCard,
  httpPaymentRelay,
} from "@sapiom/browser-pay";

const handle = await attachInterceptor(cdpUrl, {
  relay,
  placeholder: { number, injectionRef },
});
// … the agent reaches the payment step …
const filled = await fillCard(page, { number, expMonth, expYear, cvc });
if (filled.ok) {
  await page
    .getByRole("button", { name: /pay now|place order|complete order/i })
    .click();
} else {
  // `filled.missing` names the fields it could not fill. Read the purchase before retrying or cancelling.
}
```

It looks in every frame, including one cross-origin iframe per field (Shopify's card vault, Braintree hosted fields, Adyen secured fields) and one iframe for all fields (Stripe Elements), and classifies inputs and selects by `autocomplete` (`cc-number`, `cc-exp`, `cc-exp-month`, `cc-exp-year`, `cc-csc`, `cc-name`), name, id, placeholder, label and provider attributes. Without `autocomplete`, a field whose name or id names an address or contact part (`street`, `cardholder_phone`) is never a card field; one that names only a form section (`billing_number`) is a card field only when its name or id also names a card field (`billing_card_number`); and a field named only `number` or `name` counts only inside a card iframe on another origin; on the page itself such a field is reported missing rather than guessed at. A card vault puts a copy of every card input in each field's iframe for autofill; `fillCard` types only into the copy a person could click (its centre is in the frame's viewport and nothing covers it). For a combined expiry it tries `MM/YY` and `MM/YYYY` (four digits first when the placeholder spells YYYY), then `MMYY`, and keeps the first one the field reads back without marking itself invalid (constraint validation, including the field's `pattern`, or `aria-invalid` after blur). It fills split month and year inputs or selects (numbers or month names) only when both exist, and reads a select back after its change handlers run. It waits up to `timeoutMs` (default 15 seconds) for card iframes that load after the page, types with a short delay so input masks keep up, and reads each field back.

It types only into frames on the page's own origin (including a `srcdoc` or `about:blank` frame the browser lets read its parent's document), on a built-in card-vault host over https (Shopify, Stripe, Braintree, Adyen, PayPal, Square, Checkout.com, Recurly, Chargebee, Spreedly, Authorize.net), or on an origin listed in `frameOrigins`. A frame on any other origin that holds card fields is not typed into and is named in `untrusted`, so an unrelated embedded iframe advertising card fields never receives the placeholder.

The result is `{ ok, filled, missing, unconfirmed, origins, untrusted }`. `ok` is true when the number, the security code and the expiry were each typed and read back. `missing` lists `number`, `expiry` or `cvc` when one was not found or did not read back; `unconfirmed` lists fields found whose read-back differed; `origins` names the frame origin each field was filled in. The result never contains a card value, and `fillCard` never logs one.

`fillCard` does not press Pay; the caller keeps that step. A checkout's own field scripts can still send card data while it types, so `ok: false` does not prove nothing was sent: read the purchase (`payment_submitted` means the card may have reached the merchant) before retrying the fill or cancelling the purchase.

It throws a `TypeError`, whose message carries no card values, before touching any field when the number, security code or expiry is not usable. Before typing into a frame it checks the frame is still on the origin it was found on, and after the last field it reads every field back once more, so a field a later handler reset is reported in `unconfirmed`. A field whose click is blocked (covered or detached) passes to the next matching field.

## Adyen secured fields

Encrypted payments require an iframe/target URL or network request to an exact HTTPS Adyen checkoutshopper host observed during the same attach, even if it carries no client key. Without that signal, a request with `paymentMethod.encryptedCardNumber` fails locally with `unsupported_encrypted_checkout` and the relay is not asked; plain card requests keep their existing flow.

Adyen secured fields encrypt the typed card inside Adyen's iframes, so the payment request carries only ciphertext of the placeholder. `fillCard` types the placeholder into them like any other card form. The interceptor pauses any request whose JSON body has a string `paymentMethod.encryptedCardNumber` (the merchant's own `/payments` call, or Adyen's `/sessions/{id}/payments`) and sends it to the relay with `profileId: "adyen-checkout"` and `adyen: { clientKey }`, whatever `profileId` the attach names. The body goes verbatim. Only POSTs to the current page origin or the relay's allowed Adyen sessions destinations are relayed; other destinations fail locally with `destination_not_allowed`. A request to the page's own origin (the merchant's endpoint) forwards headers like a request without a profile, so its session `Cookie` and any CSRF header go too; a request to any other origin (Adyen's) forwards only `accept`, `content-type` and `origin`. Both send the page origin as `origin` when the request carries none. The relay encrypts the real card to that client key, swaps the four `paymentMethod.encrypted*` fields and the brand, sends the request, and its status, body and `Set-Cookie` values fulfil the page's request, so the page sees Adyen's own answer (authorised, refused, or a 3-D Secure action). A refusal fails the page's request: the placeholder's ciphertext is never sent on. A body whose `paymentMethod` is nested deeper than the top level is not recognised and goes on unchanged, so the payment is declined.

The client key comes only from the browser's own requests to Adyen, never from the page's DOM: an https request to exactly `checkoutshopper-test.adyen.com` or a live host (`checkoutshopper-live.adyen.com`, `-live-us`, `-live-au`, `-live-apse`, `-live-in`), including a secured-field iframe's URL, that names it in a `clientKey` query parameter, a `/securedfields/{clientKey}/` or `/clientKeys/{clientKey}` path, or an `x-client-key` header. The key must be `test_` or `live_` and up to 64 letters and digits, `test_` only from the test host and `live_` only from a live one. When no key, or two different keys, were seen in one attach, the payment fails with `adyen_client_key` and the relay is not asked.

The relay swaps only blobs this browser's secured fields produced. On every page and iframe it arms, the interceptor enables the `Page` and `Runtime` domains and installs the watcher script and its binding in the isolated world `sapiom-adyen-watch`. The script runs before page scripts in new documents; for frames already loaded before attach, `Page.createIsolatedWorld` creates that world and the script runs there too. Page scripts never see the binding, and binding calls from any other execution context are ignored. The script only listens for the `encryption` messages Adyen's secured-field iframes post to the page (a trusted `message` event from a checkoutshopper origin above whose `data` is the JSON string `{ "action": "encryption", "fieldType": …, "numKey": …, "<fieldType>": [{ "type": …, "encryptedFieldName": …, "blob": … }] }`, as adyen-web 6 sends it); it never alters, stops or re-sends them. For each of `encryptedCardNumber`, `encryptedExpiryMonth`, `encryptedExpiryYear` and `encryptedSecurityCode` the interceptor keeps the sha256 hex of the latest blob, hashed as it arrives; the blob itself is not kept. A Pay sends them as `adyen.placeholderBlobHashes`. When any of the four was never observed, the payment fails with `adyen_placeholder_unobserved` and the relay is not asked. Neither blobs nor hashes appear in events or logs.

After a payment the relay answered `RedirectShopper`, `IdentifyShopper` or `ChallengeShopper`, the agent completes 3-D Secure in the page; the SDK never drives it. The next `POST` from the same tab to Adyen's own `/sessions/{id}/paymentDetails` for that session is relayed the same way (`adyen-checkout`, the same client key, no card fields), so the relay records the final answer and the page gets it. A merchant's own `/payments/details` (or `/sessions/{id}/paymentDetails` on its origin) on the same origin is sent on by its server, out of the relay's sight: that one request is continued unchanged with CDP's `interceptResponse`, the page gets its answer unchanged, and only a final code is posted to `POST /v1/transactions/{transactionId}/payment/adyen/result` with `x-api-key` and `{ "injectionRef", "resultCode", "pspReference"? }` through the optional `PaymentRelay.adyenResult`, then emitted as `adyen_result` with `resultCode`, the page's HTTP `status` and `reported`. `reported` is `false` when the backend refuses, answers `pending` (it did not accept the result), the call fails or outlasts `attemptTimeoutMs`, or the relay has no `adyenResult`; the page is never affected, and the answer's body is never logged or put in an event. Challenges are tracked per tab and checkout, with each details call bound to the challenge that admitted it; a stale answer cannot close a newer challenge. Only `Authorised`, `Refused`, `Error` and `Cancelled` close a challenge; `Pending`, `Received`, action codes and unknown answers leave it open for a later details call. Merchant details watches follow same-origin HTTP redirects to the final response, including when a redirect changes the method to `GET`; redirect bodies are not read or reported. A hop to another origin drops the watch and takes the ordinary request path. Each challenged payment's final merchant answer is reported once, and a final answer to another payment closes none. A details call with no open challenge, from another tab, or once `detach()` starts, goes on untouched; `detach()` waits for an answer that already paused. A challenging Pay answer Chrome refused to hand the page opens no challenge; one whose hand-off Chrome never confirmed may have reached the page and opens one. Both emit `relayed_unfulfilled`. If no details answer comes, nothing more is reported.

## Scam-merchant checks

Once per placeholder, just before its first card request is relayed, the interceptor reads the checkout page and posts it to `POST /v1/transactions/{transactionId}/payment/merchant-risk` through the optional `PaymentRelay.merchantRisk` (`httpPaymentRelay` has it): the page's URL and title, every block of text with why a buyer would not see it, field labels and types, frames (and which ones are hidden), scripts, what each inline script does (whether it reads card fields, sends data out or is obfuscated, and the sites it names; never its code), forms, links, and the redirects the tab followed to reach it. It is anonymized before it leaves the page, by an allow-list: only the words Sapiom's checks read leave (the words of their patterns and the brand names a title is checked against), with numbers, prices and currencies; every other word is sent as x's, letter for letter (`Ada` → `Xxx`). So a buyer's name, address or note never leaves, however the page shows it. Before that, every email keeps only its domain (`[email@gmail.com]`), every phone number becomes `[phone]`, and what the buyer's fields hold is masked as a whole. No field value is sent but for a quantity's number and whether an address was filled by the page rather than typed; URLs keep only their origin and path (an email or long number in a path masked), and the placeholder is masked. Sapiom's checks record what they find (hidden instructions for the agent, a fake card field, a total that differs, a look-alike store and more); nothing comes back and the agent is told nothing.

It is observe only and off the payment's path: the request is relayed without waiting for the report, and a report that fails, is refused or outlasts `attemptTimeoutMs` changes nothing and sends the agent no event (a warning is logged), and `detach()` ends a report still in flight. A relay without `merchantRisk` reports nothing and installs nothing; with it, a small script in each watched page records which fields received typing (the fields, never what was typed).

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
