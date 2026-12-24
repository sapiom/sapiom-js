# @sapiom/axios

## 0.5.9

### Patch Changes

- @sapiom/core@0.11.1

## 0.5.8

### Patch Changes

- Updated dependencies [0abf69f]
- Updated dependencies [a4e9ef2]
  - @sapiom/core@0.11.0

## 0.5.7

### Patch Changes

- e9c43de: Add versioned browser purchase updates with stable idempotency keys. Polling returns `needs_revision` with actionable reasons, and HTTP adapters block that policy decision even in failureMode open. Updates require the backend browser revision release and do not edit the merchant's cart.

  HTTP adapters stop on either the revision status or the revise action, including Fetch's on-demand transaction creation after an HTTP 402, before further authorization or retry.

  Export `isRevisionRequired(transaction)` from `@sapiom/core`, which checks for either revision signal; the poller and HTTP adapters use it.

- Updated dependencies [e9c43de]
  - @sapiom/core@0.10.0

## 0.5.6

### Patch Changes

- @sapiom/core@0.9.1

## 0.5.5

### Patch Changes

- Updated dependencies [1a3fd6f]
  - @sapiom/core@0.9.0

## 0.5.4

### Patch Changes

- Updated dependencies [148d520]
  - @sapiom/core@0.8.0

## 0.5.3

### Patch Changes

- Updated dependencies [8df73a6]
  - @sapiom/core@0.7.0

## 0.5.2

### Patch Changes

- Updated dependencies [a8068d8]
- Updated dependencies [a76b8bd]
  - @sapiom/core@0.6.0

## 0.5.1

### Patch Changes

- c0fef6d: Mark as deprecated. Sapiom has moved to a new agent-first platform. These packages remain published and receive maintenance fixes only — new projects should build on the new packages (`@sapiom/agent` and `@sapiom/tools`, with the `@sapiom/cli` and `@sapiom/mcp` developer tools). Adds a deprecation notice to each README.

## 0.5.0

### Minor Changes

- 658e8fb: New: SDK Identity Token Lifecycle. Adds automatic Sapiom-Identity JWT management across all SDK packages. The SDK lazily fetches identity tokens from POST /v1/auth/tokens, caches them in-memory, and attaches the Sapiom-Identity header to requests whose target hostname matches the token's aud claim (direct or subdomain match).

### Patch Changes

- Updated dependencies [658e8fb]
  - @sapiom/core@0.5.0

## 0.4.0

### Minor Changes

- c9ad2cb: formatting

### Patch Changes

- Updated dependencies [c9ad2cb]
  - @sapiom/core@0.4.0

## 0.3.0

### Minor Changes

- 70a05be: support streams for data uploads when retrying request
- 8423815: implement `@sapiom/mcp`, minor code formatting

### Patch Changes

- Updated dependencies [8423815]
  - @sapiom/core@0.3.0

## 0.2.2

### Patch Changes

- 797d633: Fix ESM imports in Node.js by adding `{"type": "module"}` package.json to dist/esm folders
- Updated dependencies [797d633]
  - @sapiom/core@0.2.2

## 0.2.1

### Patch Changes

- fix: add .js extensions to ESM imports for Node.js compatibility

  Node.js ESM requires explicit .js extensions in relative imports. This change ensures all packages work correctly when imported as ES modules in Node.js environments.

- Updated dependencies
  - @sapiom/core@0.2.1

## 0.2.0

### Minor Changes

- 19338bb: Add x402 V2 protocol support
  - Add V1/V2 union types (`X402ResponseV1`, `X402ResponseV2`, etc.) in `@sapiom/core`
  - Add type guards (`isV2Response`, `isV1Requirement`) and helpers (`getPaymentAmount`, `getResourceUrl`)
  - `PaymentRequiredError` now exposes `x402Version` and `isV2()`/`isV1()` methods
  - Axios/fetch interceptors send `PAYMENT-SIGNATURE` header for V2, `X-PAYMENT` for V1
  - Full backward compatibility with V1 protocol maintained

### Patch Changes

- Updated dependencies [19338bb]
  - @sapiom/core@0.2.0

## 0.1.2

### Patch Changes

- 5593157: Update documentation links, sapiom.com to sapiom.ai
- Updated dependencies [5593157]
  - @sapiom/core@0.1.2

## 0.1.1

- First public release

## 0.1.0

### Initial Release

- Axios integration with automatic 402 payment handling
- Pre-emptive authorization support
- Drop-in wrapper for Axios instances
- Full TypeScript support
