# @sapiom/browser-pay

With Sapiom Browser Pay, an agent pays at a merchant's checkout without the real card: it types a placeholder card. This package pauses the request that carries the placeholder, and Sapiom sends it on with the real card in its place.

## Install

```bash
npm install @sapiom/browser-pay
```

## Quickstart

You need:

- A browser checkout purchase that is ready to pay, and the user key that created it. See [Make a purchase](https://docs.sapiom.ai/transactions/make-a-purchase).
- A Chromium browser with a Chrome DevTools Protocol (CDP) URL. See [Local browser](https://docs.sapiom.ai/transactions/browsers/local).
- The merchant's checkout open at the card form, in that browser's only tab.

This example is for a checkout with the card fields directly on its page. Many stores, including every Shopify store, put each field in its own frame, beside hidden decoy fields. For Shopify, start from the script in [First purchase](https://docs.sapiom.ai/first-purchase), which buys from the Sapiom test store.

The example drives the page with Playwright (`npm install playwright`). Save it as `pay.mjs`, replace the five selectors with the checkout's own, and run `node pay.mjs`.

```js
import { chromium } from "playwright";
import {
  attachInterceptor,
  httpPaymentRelay,
  reportOutcome,
} from "@sapiom/browser-pay";

const baseUrl = "https://api.sapiom.ai";
const {
  SAPIOM_USER_KEY: apiKey,
  TRANSACTION_ID: transactionId,
  CDP_URL: cdpUrl,
} = process.env;
if (!apiKey || !transactionId || !cdpUrl) {
  throw new Error("Set SAPIOM_USER_KEY, TRANSACTION_ID and CDP_URL.");
}

// The purchase holds the placeholder card once it is ready to pay.
const purchase = await fetch(`${baseUrl}/v1/transactions/${transactionId}`, {
  headers: { "x-api-key": apiKey },
}).then((res) => res.json());
if (purchase.nextAction?.type !== "payment_ready") {
  throw new Error("The purchase is not ready to pay.");
}
const { placeholder } = purchase.payment;

// 1. Attach to the browser before anything types in a card field.
const browser = await chromium.connectOverCDP(cdpUrl);
const handle = await attachInterceptor(cdpUrl, {
  relay: httpPaymentRelay({ baseUrl, apiKey, transactionId }),
  placeholder: {
    number: placeholder.number,
    injectionRef: placeholder.injectionRef,
    kind: placeholder.kind,
  },
});
handle.on((event) => console.log("Sapiom Browser Pay:", event.type));

try {
  // 2. The agent types the placeholder like any card, and pays.
  const page = browser.contexts()[0].pages()[0];
  const expiry = `${String(placeholder.expMonth).padStart(2, "0")}/${String(placeholder.expYear).slice(-2)}`;
  await page.fill("#card-number", placeholder.number);
  await page.fill("#card-expiry", expiry);
  await page.fill("#card-cvc", placeholder.cvc);
  await page.click("#pay");

  // 3. If the confirmation never appears, the order may still have gone through.
  const orderNumber = await page
    .locator("#order-number")
    .innerText({ timeout: 120_000 })
    .then((text) => text.trim())
    .catch(() => null);
  const { reportedOutcome, nextAction } = await reportOutcome({
    baseUrl,
    apiKey,
    transactionId,
    injectionRef: placeholder.injectionRef,
    ...(orderNumber
      ? { status: "placed", stage: "confirmed", orderNumber }
      : { status: "unknown", stage: "submitted" }),
  });
  console.log(reportedOutcome.status, nextAction.type);
} finally {
  await handle.detach();
  await browser.close();
}
```

If the script stops after it clicks pay, do not run it again. [Read the purchase](https://docs.sapiom.ai/transactions/confirm-and-recover) to see whether the card was sent.

## Cards the page sends itself

Always pass `placeholder.kind` to `attachInterceptor()`. The rest of your code is the same for every kind:

| `kind`                   | What the agent types                           | What Browser Pay does                                 |
| ------------------------ | ---------------------------------------------- | ----------------------------------------------------- |
| Missing or `placeholder` | A placeholder                                  | Pauses the request that carries it and relays it      |
| `network_token`          | A working card number issued for this purchase | Nothing. The page sends the card to its own processor |

For `network_token`, the handle emits no events, `submitChallengeCode()` returns `false`, and `detach()` has nothing to undo. Read the result from the page and call `reportOutcome()` as usual. Type the number and security code only into this store's card form, and never log them or show them to the user.

Any other `kind` throws an error that asks you to update the package.

## Report how checkout ended

Keep the original `placeholder.injectionRef` or the payment attempt's `paymentTransactionId`. Pass exactly one to `reportOutcome()`. Use `placed` for a visible order confirmation and include the order number when available. Use `not_placed` for a definite stop. Only request `finalize: true` if the checkout stopped before submission and you want to cancel it.

Use `unknown` if submission may have succeeded. Include the last stage you saw, a blocker if known and a brief sanitized description in `details`. Omit personal information, credentials and raw page contents. You can point to evidence you retain with `evidenceReference` (UUID).

Follow `nextAction`. For `reconcile_checkout`, check the existing order with the merchant. Never pay again to recover a missing response. If you supply a `reportId` (UUID), reuse it and the same evidence when retrying the report. Send a later confirmation with a new ID. The result reflects the strongest outcome recorded so far.

After a reconnect, read the same purchase. When `reportedOutcome.status` is `placed`, the reported `orderNumber` and `charged` total may be available there. These fields describe what the agent saw. They do not establish settlement.

Existing `reportOrder()` callers can keep using their original inputs and receipt.

## Reference

The [Sapiom Browser Pay SDK reference](https://docs.sapiom.ai/api-reference/browser-pay-sdk) has every option, event and failure reason, 3-D Secure, and the rules for order reports.
