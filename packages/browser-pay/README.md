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
  reportOrder,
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

  // 3. Report the order number that the merchant's confirmation page shows.
  const orderNumber = await page
    .locator("#order-number")
    .innerText({ timeout: 120_000 });
  await reportOrder({
    baseUrl,
    apiKey,
    transactionId,
    status: "placed",
    orderNumber,
  });
  console.log("Reported order", orderNumber);
} finally {
  await handle.detach();
  await browser.close();
}
```

If the script stops after it clicks pay, do not run it again. [Read the purchase](https://docs.sapiom.ai/transactions/confirm-and-recover) to see whether the card was sent.

## Report how checkout ended

Use `reportOutcome()` when the purchase includes `purchase.paymentTransactionId`. Save that ID before payment and keep it on retries. If the page times out after submission, report uncertainty and check the existing order.

```js
import { reportOutcome } from "@sapiom/browser-pay";

const { nextAction } = await reportOutcome({
  baseUrl,
  apiKey,
  transactionId,
  paymentTransactionId: purchase.paymentTransactionId,
  status: "unknown",
  stage: "submitted",
});
```

For `reconcile_checkout`, stop and check with the merchant. Never submit payment again because a report failed or timed out. If confirmation arrives later, report `placed` with the visible order number on the same attempt. For a definite stop, use `not_placed` with the blocker. Set `finalize: true` only to request cancellation before submission. Sapiom checks whether cancellation is safe.

## Reference

The [Sapiom Browser Pay SDK reference](https://docs.sapiom.ai/api-reference/browser-pay-sdk) has every option, event and failure reason, 3-D Secure, and the rules for order reports.
