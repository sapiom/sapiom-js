# @sapiom/browser-pay

With Sapiom Browser Pay, an agent pays at a merchant's checkout without the real card: it types a placeholder card. This package pauses the request that carries the placeholder, and Sapiom sends it on with the real card in its place.

## Install

```bash
npm install @sapiom/browser-pay
```

## Quickstart

You need:

- A Sapiom purchase that is ready to pay, and the user key that created it. See [Make a purchase](https://docs.sapiom.ai/transactions/make-a-purchase).
- A Chromium browser with a Chrome DevTools Protocol (CDP) URL. See [Local browser](https://docs.sapiom.ai/transactions/browsers/local).
- The merchant's checkout open in that browser, at the card form.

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

// The purchase holds the placeholder card.
const purchase = await fetch(`${baseUrl}/v1/transactions/${transactionId}`, {
  headers: { "x-api-key": apiKey },
}).then((res) => res.json());
const { placeholder } = purchase.payment;

// 1. Attach to the browser before anything types in a card field.
const handle = await attachInterceptor(cdpUrl, {
  relay: httpPaymentRelay({ baseUrl, apiKey, transactionId }),
  placeholder: {
    number: placeholder.number,
    injectionRef: placeholder.injectionRef,
  },
});
handle.on((event) => console.log("Sapiom Browser Pay:", event.type));

// 2. The agent types the placeholder like any card, and pays.
const browser = await chromium.connectOverCDP(cdpUrl);
const page = browser.contexts()[0].pages()[0];
const expiry = `${String(placeholder.expMonth).padStart(2, "0")}/${String(placeholder.expYear).slice(-2)}`;
await page.fill("#card-number", placeholder.number);
await page.fill("#card-expiry", expiry);
await page.fill("#card-cvc", placeholder.cvc);
await page.click("#pay");

// 3. Report the order number that the merchant's confirmation page shows.
const orderNumber = await page.locator("#order-number").innerText();
await handle.detach();
await reportOrder({
  baseUrl,
  apiKey,
  transactionId,
  status: "placed",
  orderNumber,
});
await browser.close();
```

If the script stops after it clicks pay, do not run it again. [Read the purchase](https://docs.sapiom.ai/transactions/confirm-and-recover) to see whether the card was sent.

## Reference

The [Sapiom Browser Pay SDK reference](https://docs.sapiom.ai/api-reference/browser-pay-sdk) has every option, event and failure reason, 3-D Secure, and the rules for order reports. [First purchase](https://docs.sapiom.ai/first-purchase) has a complete script that buys from the Sapiom test store.
