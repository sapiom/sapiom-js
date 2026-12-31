# @sapiom/core

[![npm version](https://badge.fury.io/js/%40sapiom%2Fcore.svg)](https://www.npmjs.com/package/@sapiom/core)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

> ⚠️ **Beta Status:** Currently in v0.x. API may change before v1.0.0. Production-ready and actively maintained.

Core SDK for Sapiom API providing HTTP client adapters, transaction management, and automatic payment handling.

## Features

- ✅ **Lightweight core** - Minimal footprint with focused functionality
- ✅ **HTTP client agnostic** - Works with Axios, Fetch, Node HTTP
- ✅ **Automatic payment handling** - Handles 402 Payment Required flows
- ✅ **Pre-emptive authorization** - Protect endpoints before access
- ✅ **TypeScript native** - Full type safety
- ✅ **Tree-shakeable** - Only bundle what you use
- ✅ **Node.js 18+** - Uses native fetch

## Installation

```bash
npm install @sapiom/core
# or
pnpm add @sapiom/core
# or
yarn add @sapiom/core
```

## Quick Start

### Direct API Client

```typescript
import { SapiomClient } from "@sapiom/core";

const client = new SapiomClient({
  apiKey: process.env.SAPIOM_API_KEY,
  baseURL: "https://api.sapiom.ai", // optional
});

// Create a transaction
const transaction = await client.transactions.create({
  service: "api",
  action: "call",
  resource: "completion",
  qualifiers: {
    model: "gpt-4",
    tokens: 1000,
  },
});

// Check transaction status
console.log(client.transactions.isAuthorized(transaction)); // boolean
```

### Axios Integration

For Axios integration, install the separate package:

```bash
npm install @sapiom/axios axios
```

```typescript
import axios from "axios";
import { withSapiom } from "@sapiom/axios";

const client = withSapiom(
  axios.create({
    baseURL: "https://api.example.com",
  }),
  {
    apiKey: process.env.SAPIOM_API_KEY,
  },
);

// Automatically handles 402 payment flows
const response = await client.get("/premium-endpoint");
```

See [@sapiom/axios](../axios/README.md) for complete documentation.

### Fetch Integration

For Fetch API integration, install the separate package:

```bash
npm install @sapiom/fetch
```

```typescript
import { createFetch } from "@sapiom/fetch";

const safeFetch = createFetch({
  apiKey: process.env.SAPIOM_API_KEY,
});

// Drop-in replacement for native fetch
const response = await safeFetch("https://api.example.com/data");
```

See [@sapiom/fetch](../fetch/README.md) for complete documentation.

### Node.js HTTP/HTTPS

For Node.js HTTP/HTTPS integration, install the separate package:

```bash
npm install @sapiom/node-http
```

```typescript
import { createClient } from "@sapiom/node-http";

const client = createClient({
  apiKey: process.env.SAPIOM_API_KEY,
});

const response = await client.request({
  method: "GET",
  url: "https://api.example.com/data",
});
```

See [@sapiom/node-http](../node-http/README.md) for complete documentation.

## API Reference

### SapiomClient

#### Constructor

```typescript
new SapiomClient(config: SapiomClientConfig)
```

**Config options:**

- `apiKey: string` - Required: Your Sapiom API key
- `baseURL?: string` - Optional: API base URL (default: https://api.sapiom.ai)
- `servicesDomain?: string` - Optional: Services domain for gateway clients (default: services.sapiom.ai)
- `timeout?: number` - Optional: Request timeout in ms (default: 30000)
- `headers?: Record<string, string>` - Optional: Additional headers
- `allowInsecureHttp?: boolean` - Optional: Let the API key travel over plain `http://` to a non-loopback host, for a trusted private network (default: false)

The API key only travels over `https://`, or plain `http://` to a loopback host (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Any other `http://` `baseURL` or `servicesDomain` (a Docker service name, a LAN IP) makes every request fail with a `CredentialChannelError` before anything is sent. On a trusted private network, opt in with `allowInsecureHttp: true` or `SAPIOM_ALLOW_INSECURE_HTTP=1`. Redirects to another origin never carry the key.

#### Methods

##### Managed checkout

For organizations with `managed-checkouts` enabled, `client.checkouts` lets
Sapiom handle the cart, approval, payment and order confirmation. Access and
store support are gated separately. Use a server-side API key with
`org.transactions.write` to create or cancel and `org.transactions.read` to
read. A disabled organization gets a 404.

Save a unique key and the exact request securely **before** calling `create`.
The key identifies one intended purchase. The SDK sends it only as the
`Idempotency-Key` header (1–255 characters after trimming).

```typescript
import { SapiomClient, type CreateCheckoutRequest } from "@sapiom/core";

const client = new SapiomClient({ apiKey: process.env.SAPIOM_API_KEY! });

async function startCheckout(savedKey: string) {
  const request: CreateCheckoutRequest = {
    idempotencyKey: savedKey,
    merchant: { origin: "https://shop.example" },
    lineItems: [{ url: "https://shop.example/products/pen", quantity: 1 }],
    buyer: { email: "buyer@example.com", first_name: "Alex", last_name: "Lee" },
    fulfillment: {
      address: {
        street_address: "1 Example St",
        address_locality: "San Francisco",
        address_region: "CA",
        postal_code: "94105",
        address_country: "US",
      },
    },
    limits: { maxTotal: { amount: "15.00", currency: "USD" } },
    funding: { source: "external_card" },
  };
  return client.checkouts.create(request);
}

async function readOrder(checkoutId: string) {
  const checkout = await client.checkouts.get(checkoutId);
  const { order } = checkout;
  if (
    checkout.status === "completed" &&
    order?.outcome === "confirmed" &&
    order.id?.trim()
  ) {
    return { orderId: order.id };
  }
  return { checkout };
}
```

Include 1–64 items, each with either a product `url` or a `merchantItemId`.
The USD limit includes tax and shipping. Funding can reference a saved `paymentMethodId`
or use `source: "external_card"` with an optional `paymentCardId`. Never send
raw card details. Keep personal data and secrets out of `metadata`, which
anyone who can read the checkout can see.

All three methods return a `CheckoutResponse` from the REST `data` field.
Creation is asynchronous (HTTP 202). Save `checkout.id` for subsequent calls.

- For `nextAction.type === "wait"`, wait `retryAfterSeconds` before reading
  again. For `approval` or `buyer_security_code`, share the hosted link, if
  present, only with the indicated person. Keep these links out of logs.
- For `closed`, inspect `nextAction.reason` and `message`. Even a `completed`
  checkout can have an unknown order. Only count a purchase as successful
  when it is completed with a confirmed order and a nonempty order ID.
  Investigate uncertain outcomes with the merchant. **Never pay again to
  obtain confirmation.**
- To cancel before payment starts, call `await client.checkouts.cancel(checkoutId)`.
  A successful cancellation returns `closed` with reason `purchase_canceled`.
  Canceling again returns the same result. A 409 `payment_started` or
  `checkout_ended` means cancellation was refused. Read the same checkout.

The SDK never automatically retries either write. If the create response
is lost and you have no ID, recover with the **identical request and key**.
Reusing the key with different terms returns 409 `idempotency_conflict`.
HTTP refusals throw `CheckoutHttpError` with `status` and, when provided,
`code`, `field`, `requestId`, `cardReason` or `budget`.

##### transactions.create()

```typescript
await client.transactions.create({
  service: string;
  action: string;
  resource: string;
  qualifiers?: Record<string, any>;
  paymentData?: PaymentData;
  metadata?: Record<string, any>;
})
```

##### transactions.get()

```typescript
await client.transactions.get(transactionId);
await client.transactions.get(transactionId, {
  since: previous.version,
  maxWaitSeconds: 25,
});
```

`maxWaitSeconds` accepts whole numbers from 0 to 25; invalid values are rejected
before a request is sent. Omit it or pass 0 for an immediate read. For a bounded
wait, pass the previous purchase `version` as `since` to wait for a change. The
request timeout includes five seconds beyond the server wait and preserves a
larger configured client timeout. The deadline covers reading the response body.

##### transactions.update()

A browser purchase can be revised on the same transaction ID while it needs a
revision, is waiting for approval, or is authorized but unused. Change the actual
cart first. Sapiom records your replacement statement and evaluates fresh payment
authority; it does not operate or verify the browser.

```typescript
const current = await client.transactions.get(transactionId);
const body = {
  version: current.version!,
  purchase: {
    type: "browser_checkout" as const,
    merchant: { origin: "https://store.example" }, // preserve the entire merchant
    total: { amount: "0.40", currency: "USD" },
    claimedLineItems: [{ title: "Single pen", quantity: 1 }],
  },
};
const options = { idempotencyKey: crypto.randomUUID() };
const updated = await client.transactions.update(transactionId, body, options);
// Follow updated.nextAction: acceptance does not mean payment is authorized.
```

Send a full replacement `purchase`, preserving the merchant, currency and funding.
The read view's `purchase.lineItems` maps to `purchase.claimedLineItems` on update.
Use a new key for new terms. If a browser update response is lost, read the purchase
or retry the **identical body, version and key**. A stale version requires a fresh
read and a new key. UCP uses `{ version, checkout }` on the same method; an uncertain
merchant update requires reconciliation, not an automatic retry.

A response with `status: "needs_revision"` or `nextAction.type: "revise"` requires
revised terms, with refusing rules in `nextAction.reasons`. To check for either
signal, use `isRevisionRequired(transaction)` from `@sapiom/core`; the poller and
the HTTP integrations use the same check. The poller returns
this decision immediately. The authorizer
throws `TransactionRevisionRequiredError`, carrying the transaction and reasons
(or returns the decision with `throwOnDenied: false`). Fetch, Axios and Node HTTP
integrations also throw this error in both fail-open and fail-closed modes, before
sending the protected request. They never edit or resubmit a purchase themselves.
The same check applies when Fetch creates a transaction after an HTTP 402: it
stops before reauthorizing or retrying that payment and keeps the purchase open.

##### Helper Methods

```typescript
client.transactions.isAuthorized(transaction): boolean
client.transactions.isCompleted(transaction): boolean
client.transactions.requiresPayment(transaction): boolean
client.transactions.getPaymentDetails(transaction): PaymentDetails | null
```

##### vault

```typescript
// Store one secret under an external ref
await client.vault.set("agent-123", "OPENAI_API_KEY", {
  value: "sk-...",
});

// Read one secret. Missing keys return null.
const openaiKey = await client.vault.get("agent-123", "OPENAI_API_KEY");

// Read a subset of secrets from the same ref
const secrets = await client.vault.getMany("agent-123", [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
]);

// Remove one key
await client.vault.deleteKey("agent-123", "OPENAI_API_KEY");
```

## HTTP Integrations

### Configuration Options

All HTTP integrations accept a config object:

```typescript
{
  sapiom: {
    apiKey: string;
    baseURL?: string;
    timeout?: number;
  },
  authorization?: {
    enabled?: boolean;
    authorizedEndpoints?: Array<{
      pathPattern: RegExp;
      service: string;
    }>;
    onAuthorizationPending?: (txId: string, endpoint: string) => void;
  },
  payment?: {
    enabled?: boolean;
    onPaymentRequired?: (txId: string, payment: PaymentDetails) => void;
  }
}
```

### Environment Variables

All integrations automatically read from environment:

- `SAPIOM_API_KEY` (required)
- `SAPIOM_BASE_URL` or `SAPIOM_API_URL` (optional)
- `SAPIOM_TIMEOUT` (optional, in milliseconds)
- `SAPIOM_ALLOW_INSECURE_HTTP=1` (optional) - let the API key travel over plain `http://` to a non-loopback host

## Error Handling

```typescript
try {
  const transaction = await client.transactions.create({...});
} catch (error) {
  if (error.response?.status === 401) {
    console.error('Authentication failed');
  } else if (error.response?.status === 402) {
    console.error('Payment required');
  } else if (error.response?.status === 403) {
    console.error('Access denied');
  }
}
```

## Advanced Usage

### Custom HTTP Adapter

```typescript
import type {
  HttpClientAdapter,
  HttpRequest,
  HttpResponse,
} from "@sapiom/core";

class MyCustomAdapter implements HttpClientAdapter {
  async request(config: HttpRequest): Promise<HttpResponse> {
    // Your custom HTTP logic
  }
}
```

### Payment Error Detection

```typescript
import { isPaymentRequiredError, extractX402Response } from "@sapiom/core";

if (isPaymentRequiredError(error)) {
  const x402Response = extractX402Response(error);
  console.log("Payment required:", x402Response);
}
```

## TypeScript Types

```typescript
import type {
  SapiomClientConfig,
  TransactionResponse,
  HttpClientAdapter,
  HttpRequest,
  HttpResponse,
  X402Response,
  X402PaymentRequirement,
} from "@sapiom/core";
```

## License

MIT © [Sapiom](../../LICENSE)

## Links

- [Documentation](https://docs.sapiom.ai)
- [GitHub](https://github.com/sapiom/sapiom-js)
- [NPM](https://www.npmjs.com/package/@sapiom/core)
- [Issues](https://github.com/sapiom/sapiom-js/issues)

### Vault read recovery

Vault reads (`get`, `getAll`, and `getMany`) retry transient server errors,
network failures, and read timeouts for up to **120 seconds total** by default.
The budget includes response-body reads and exponential backoff with jitter,
capped at five seconds between attempts. Authentication and other 4xx responses
are not retried. Writes and non-Vault requests retain their existing retry policy. A cut-off
successful response body now throws instead of resolving an empty object;
the generic policy does not replay that response.

```typescript
const client = new SapiomClient({
  apiKey: process.env.SAPIOM_API_KEY!,
  vaultReadRetry: { budgetMs: 180_000 }, // default: 120_000; false: one attempt
});
const controller = new AbortController();
const secrets = await client.vault.getAll("agent-123", {
  signal: controller.signal,
});
// Call controller.abort() to cancel an outstanding read, including its backoff.
```

`timeout` remains the per-attempt timeout, capped by the remaining read budget.
`vaultReadRetry: false` disables all automatic retries for Vault reads, even when
`retry.maxAttempts` is configured. The integration helpers also accept
`vaultReadRetry`. A longer budget can absorb a brief outage, but callers must
allow that time in their own deadline and adopt the updated SDK version.

The retry budget is a maximum wait, not a guarantee of attempts until its final
millisecond. After a failed attempt, if less than **50ms** remains before the
next attempt, the SDK stops and rethrows the last failure. This can skip a final
recovery opportunity but avoids replacing a useful server/network error with a
near-zero timeout. The first attempt is still allowed with a budget below 50ms.

Set `vaultBaseURL` to an exact Vault endpoint (including any path prefix) when
your deployment uses a custom URL. It overrides `servicesDomain` for Vault only;
the API endpoint and credential transport protections are unchanged. Vault reads
require valid JSON on successful responses: malformed JSON rejects instead of
being mistaken for an empty secret set.
