# @sapiom/orchestration

## 0.15.0

### Minor Changes

- bc56d81: Keep the type declarations valid on the zod versions the peer range starts from.

  The package is now built with zod 4.6.7. To keep its declarations compiling on zod 3.25 and zod 4.0 with `skipLibCheck: false`, `agentManifestSchema` types the `transitions` element as a `ZodUnion` of the same four objects, where it was a `ZodDiscriminatedUnion`. Validation and the parsed type are unchanged. Code that reads that nested schema as a `ZodDiscriminatedUnion`, or reads its `discriminator`, no longer type-checks, so this is a minor release.

### Patch Changes

- @sapiom/tools@0.50.2

## 0.14.14

### Patch Changes

- Updated dependencies [542e257]
  - @sapiom/tools@0.50.0

## 0.14.13

### Patch Changes

- Updated dependencies [75e2bcc]
  - @sapiom/tools@0.49.0

## 0.14.12

### Patch Changes

- 1b9a5f6: Stop linking docs.sapiom.ai pages that no longer exist. The `sapiom-agent-authoring` skill, its scaffold copies and the `@sapiom/agent` README drop links to the agent quick start, authoring guide, MCP setup, call-surface, credentials and signals guides. The first-run telemetry notice drops its link to a `/telemetry` page that never existed. Links to `/capabilities` pages are unchanged.
- Updated dependencies [89f1829]
- Updated dependencies [a76b8bd]
- Updated dependencies [ec08398]
  - @sapiom/tools@0.48.0

## 0.14.11

### Patch Changes

- Updated dependencies [04ebfba]
  - @sapiom/tools@0.47.0

## 0.14.10

### Patch Changes

- Updated dependencies [ffc2d22]
- Updated dependencies [16d9e39]
  - @sapiom/tools@0.46.0

## 0.14.9

### Patch Changes

- Updated dependencies [bc61687]
- Updated dependencies [7741094]
- Updated dependencies [6714512]
  - @sapiom/tools@0.45.0

## 0.14.8

### Patch Changes

- Updated dependencies [a7731b9]
- Updated dependencies [a893708]
  - @sapiom/tools@0.44.0

## 0.14.7

### Patch Changes

- Updated dependencies [7f8c99e]
  - @sapiom/tools@0.43.0

## 0.14.6

### Patch Changes

- Updated dependencies [687a69b]
- Updated dependencies [173ddce]
  - @sapiom/tools@0.42.0

## 0.14.5

### Patch Changes

- Updated dependencies [772f154]
  - @sapiom/tools@0.41.0

## 0.14.4

### Patch Changes

- Updated dependencies [3a22965]
- Updated dependencies [89d91d4]
- Updated dependencies [21f060b]
- Updated dependencies [0e4dce3]
- Updated dependencies [97c2c61]
- Updated dependencies [c4411a0]
- Updated dependencies [92ab6df]
- Updated dependencies [8a38f6d]
- Updated dependencies [06adb78]
  - @sapiom/tools@0.40.0

## 0.14.3

### Patch Changes

- Updated dependencies [68c02c1]
- Updated dependencies [ccf480a]
- Updated dependencies [afa4569]
- Updated dependencies [0c6e945]
- Updated dependencies [85610db]
  - @sapiom/tools@0.39.0

## 0.14.2

### Patch Changes

- Updated dependencies [e32eb67]
- Updated dependencies [ca1580c]
  - @sapiom/tools@0.38.0

## 0.14.1

### Patch Changes

- Updated dependencies [6e5e2e1]
  - @sapiom/tools@0.37.0

## 0.14.0

### Minor Changes

- 421439b: A defaulted field is no longer required at any depth in an input schema

  A step's published `inputSchema` listed a field as `required` even when it
  carried a Zod `.default()`, as long as the field sat inside a nested object, an
  array item, or a union/intersection branch. An AJV pre-gate then rejected a
  **partial** input for those fields while an entirely omitted input validated —
  so `{ opts: {} }` failed where `{}` passed, contradicting the authoring guidance
  that a default makes a field omissible. A `.prefault()` field stayed required at
  every depth for the same reason.

  `zodToJsonSchema` now converts in Zod's `io: "input"` mode — the mode that
  describes what a caller may SEND — and runs the result through a new exported
  `normalizeInputJsonSchema`, which drops defaulted keys from `required` and
  strips `additionalProperties: false` on every schema node it can reach.

  **If you call `zodToJsonSchema` directly**, its output changes: a smaller
  `required` set, no `additionalProperties: false` from `z.strictObject()`, a
  `.pipe()`/`.transform()` described by its input type rather than its output
  type, and a schema containing a `.transform()` now converting successfully where
  it previously threw `Transforms cannot be represented in JSON Schema`. Every
  change is in the "what may a caller send" direction. If you need the
  value-a-parse-returns schema instead, call `z.toJSONSchema(schema)` yourself.

  Also:

  - `stepInputContract` / `workflowInputContract` return the same normalized
    schema the manifest publishes, so a displayed contract (a Run form, inspect
    tooling) agrees with what a pre-gate enforces.
  - `@sapiom/agent-runtime`'s step-input pre-gate normalizes the manifest it is
    handed, so an agent deployed on an earlier version accepts a partial nested
    input without being redeployed. A `.prefault()` field still needs a redeploy —
    the older schema records no `default` keyword for it to key off.

### Patch Changes

- Updated dependencies [4c9bafb]
  - @sapiom/tools@0.36.1

## 0.13.2

### Patch Changes

- Updated dependencies [6ab81d9]
- Updated dependencies [7eb17c5]
  - @sapiom/tools@0.36.0

## 0.13.1

### Patch Changes

- Updated dependencies [44d7f76]
- Updated dependencies [5808e8f]
  - @sapiom/tools@0.35.0

## 0.13.0

### Minor Changes

- 917c930: Add `PACKAGE_INVENTORY_PROTOCOL`, `packageInventorySchema`, and the public package-inventory types for validating versioned working-tree and immutable-bundle agent inventories.

### Patch Changes

- Updated dependencies [41ce013]
  - @sapiom/tools@0.34.0

## 0.12.2

### Patch Changes

- db81e32: Step code can now tell a local trace from a deployed run, and the stub Postgres DSN no longer points at a host that might answer.

  `AgentExecutionContext` gains `isLocalTrace?: boolean` — `true` under `run_local`, and set by nothing else. The deployed step runner does not set it, so `input.dryRun ?? ctx.isLocalTrace` reads as live in production; the name is qualified precisely because that absence is load-bearing.

  Use it for the I/O `run_local` cannot stub — a raw Postgres socket, third-party HTTP, any client holding its own connection. Resolve it once in the entry step and carry it in `ctx.shared`, since `input` downstream is the previous step's output:

  ```ts
  // entry step
  const dryRun = input.dryRun ?? ctx.isLocalTrace ?? false;
  ctx.shared.set("dryRun", dryRun);
  ```

  An explicit `{ "dryRun": false }` still forces the live path. Capability calls (`ctx.sapiom.*`) are already stubbed locally and need no guard.

  Separately, the stub `database.get` / `database.create` DSN now uses a host in the reserved `.invalid` TLD (RFC 6761) instead of `localhost`. A template that dialed the old DSN reached whatever Postgres happened to be listening on the author's own machine and failed with an opaque TLS error; it now fails at name resolution on any conforming resolver. Treat this as a backstop rather than a guard — a resolver that hijacks NXDOMAIN can still return an address — and gate the dial on `ctx.isLocalTrace`.

- Updated dependencies [db81e32]
- Updated dependencies [9165f18]
- Updated dependencies [6fb3273]
  - @sapiom/tools@0.33.0

## 0.12.1

### Patch Changes

- Updated dependencies [065c9ca]
  - @sapiom/tools@0.32.0

## 0.12.0

### Minor Changes

- 555475d: Make `ctx.shared.set()` on the SDK's `InMemoryContextStore` an atomic
  whole-snapshot quota gate. `runLocal` now constructs this store with step
  context; hosts that have not adopted this store version may enforce the contract
  only at execution boundaries during rollout. The store measures the complete
  candidate as compact JSON UTF-8 before committing it, so oversized writes throw
  `CTX_SHARED_SIZE_LIMIT_EXCEEDED` and retain the previous state.

  Publish the bounded `CTX_SHARED_SERIALIZATION_FAILED` terminal error contract
  for circular references, BigInt values, throwing `toJSON` methods, and other
  `JSON.stringify` failures. Completion serializers and runners recognize the
  new code through the closed platform-error registry and fail the step on its
  current attempt without retrying. Ordinary JSON omission and coercion semantics
  remain unchanged.

  **Breaking:** `InMemoryContextStore.set()` can now throw synchronously for an
  oversized or unserializable candidate. Existing local agents that wrote such
  state now fail non-retryably on attempt 0. Migrate bulk state to durable storage
  and keep only compact, JSON-compatible values or references in `ctx.shared`. If
  a store is seeded with legacy invalid state, replace an offending key with a
  value small enough to bring the complete candidate within the quota;
  `TypedContextStore` has no `delete()` operation.

## 0.11.0

### Minor Changes

- 9afeda9: Add a closed, versioned retry-classification contract for platform-owned step
  errors. `CTX_SHARED_SIZE_LIMIT_EXCEEDED` and
  `STEP_INPUT_VALIDATION_FAILED` now settle executions terminally without
  consuming workflow retries; unknown, author, and capability errors keep the
  legacy retry behavior.

  `StepInputValidationError` now exposes a dedicated bounded wire payload with
  stable `code`, `version`, `stepName`, and `retryable: false` fields while its
  ordinary JSON representation continues carrying raw Zod issues for in-process
  callers. Hosts receive a normalizing `parseNonRetryableStepErrorPayload`
  registry plus `serializeStepCompletionError()` for completion reporters, and
  may implement the additive atomic active-dispatch failure capability required
  for terminal settlement. Older stores omit that capability and retain the
  legacy retry path.

## 0.10.2

### Patch Changes

- Updated dependencies [d7d480a]
  - @sapiom/tools@0.31.0

## 0.10.1

### Patch Changes

- Updated dependencies [5a8eeea]
- Updated dependencies [5a8eeea]
  - @sapiom/tools@0.30.0

## 0.10.0

### Minor Changes

- af764cd: Publish the authoritative 256 KiB `ctx.shared` whole-snapshot contract from
  `@sapiom/agent`: `CTX_SHARED_QUOTA_CONTRACT`,
  `MAX_SHARED_SNAPSHOT_BYTES`, `measureCtxSharedSnapshotBytes`,
  `findCtxSharedSizeViolation`, `CtxSharedSizeLimitExceededError`,
  `ctxSharedSizeLimitExceededPayloadSchema`, and
  `isCtxSharedSizeLimitExceededPayload`, plus the
  `CtxSharedSizeLimitPhase`, `CtxSharedSizeViolation`,
  `CtxSharedSizeLimitExceededPayload`, and
  `CtxSharedSizeLimitExceededErrorOptions` types.

  `@sapiom/agent-runtime` now publicly exports `stepCompletionErrorSchema`,
  preserves compatible structured quota payloads through protocol-1 parsing, and
  re-exports the canonical compatibility limit.

  Structured quota payloads include the reporting contract `version` and retain
  unknown non-empty future phases during mixed-version rollouts; current error
  construction remains limited to the three published enforcement phases.

  This release defines measurement and error contracts; it does not make
  `ctx.shared.set()` an atomic size gate or add local/final host-boundary
  enforcement by itself. Host versions must adopt the contract. Authoring skills,
  scaffolds, and MCP guidance now document compact ID/reference usage and that
  enforcement can vary during rollout.

## 0.9.6

### Patch Changes

- Updated dependencies [04b7df5]
  - @sapiom/tools@0.29.0

## 0.9.5

### Patch Changes

- Updated dependencies [b768b18]
- Updated dependencies [beb0f6f]
  - @sapiom/tools@0.28.0

## 0.9.4

### Patch Changes

- Updated dependencies [2b133e2]
- Updated dependencies [beb3139]
  - @sapiom/tools@0.27.0

## 0.9.3

### Patch Changes

- Updated dependencies [cc1ac0c]
  - @sapiom/tools@0.26.0

## 0.9.2

### Patch Changes

- Updated dependencies [27a1079]
  - @sapiom/tools@0.25.0

## 0.9.1

### Patch Changes

- 9ba7b75: Fix: authored `description` (on `defineStep` and `defineAgent`) and step `capabilities` were silently dropped during manifest validation.

  `agentManifestSchema` is a `z.object()`, which strips keys it doesn't declare. The previous release added `description`/`capabilities` to the TS types and to `buildManifest`'s output, but not to the runtime schema — so `agentManifestSchema.parse()` (which `@sapiom/agent-core`'s `check()` runs on every manifest) discarded them.

  Adds `description` (step + workflow) and `capabilities` (step) to the schema as optional fields, so they survive validation and reach consumers. No behavior change for manifests that don't use them.

## 0.9.0

### Minor Changes

- c8072cd: Make the agent input contract first-class: `defineAgent({ inputSchema })`.

  `defineAgent` now accepts an optional agent-level `inputSchema` — one obvious place to declare "what this agent takes". When the entry step declares no `inputSchema` of its own, `defineAgent` folds the agent-level schema onto it, so the built manifest's entry step carries the JSON Schema (and the dashboard renders its fields) without any downstream change. Declaring a _different_ schema at both the agent level and on the entry step is now a build error with a clear message; declaring the identical schema object in both places is allowed.

  The schema is typed `ZodType<TInput>`, so the `defineAgent<TInput>` generic (hence the `run(def, input)` call site) is inferred from the same runtime schema that becomes the contract — the TS annotation and the runtime validation can no longer drift apart (SAP-2226).

  Existing agents that declare the schema on the entry step keep working unchanged.

## 0.8.0

### Minor Changes

- a1e0e4f: Add `resolveResourceHandle(input, { fallback, key? })` — the single seam a step reads its chosen resource handle from.

  A template declares which managed resource it opens (its `resources[].handle` in `template.json`) and Sapiom provisions it at deploy, but that declaration is a build-time artifact that never reaches step code. Templates therefore hardcoded the handle (`const DEFAULT_DB_HANDLE = "…"`) and re-read it in every step, so the declared handle and the opened handle were two independent literals that could drift, and nothing let a run open a different one.

  `resolveResourceHandle` reads the handle injected into the run's entry input — the seam the setup panel's settings (and, later, its "use my own" resource picker) drive — falling back to the code-side default that keeps a zero-setup run working. It is read-only and never throws, so it is safe to call from an entry step. This is the mechanism a declared / provisioned / picked handle flows through to become the one the run actually opens.

### Patch Changes

- Updated dependencies [a1e0e4f]
  - @sapiom/tools@0.24.0

## 0.7.1

### Patch Changes

- Updated dependencies [55cde7f]
  - @sapiom/tools@0.23.0

## 0.7.0

### Minor Changes

- 3f96e37: Add optional authoring fields to the workflow SDK.

  - `defineStep` gains `description` (a one-line summary of what the step does) and `capabilities` (the Sapiom capability ids the step declares it calls).
  - `defineAgent` gains `description` (a one-line summary of the whole workflow).

  All three are optional and flow through `buildManifest` into `AgentStepManifest` / `AgentManifest` as optional fields, so manifests emitted before this release keep validating unchanged. These fields do not change runtime behavior.

### Patch Changes

- Updated dependencies [5f875de]
  - @sapiom/tools@0.22.1

## 0.6.7

### Patch Changes

- Updated dependencies [68d2352]
  - @sapiom/tools@0.22.0

## 0.6.6

### Patch Changes

- Updated dependencies [d00b9e3]
  - @sapiom/tools@0.21.0

## 0.6.5

### Patch Changes

- Updated dependencies [4cf0156]
  - @sapiom/tools@0.20.0

## 0.6.4

### Patch Changes

- Updated dependencies [e446a4a]
  - @sapiom/tools@0.19.0

## 0.6.3

### Patch Changes

- Updated dependencies [afc77e3]
  - @sapiom/tools@0.18.0

## 0.6.2

### Patch Changes

- Updated dependencies [aee376a]
  - @sapiom/tools@0.17.0

## 0.6.1

### Patch Changes

- 020139a: `check()` now recognizes workflow definitions authored against the pre-rename SDK: `@sapiom/agent` exports `isLegacyOrchestrationDefinition`/`LEGACY_ORCHESTRATION_DEFINITION_BRAND` (the `Symbol.for('sapiom.orchestration.definition')` brand the old `defineOrchestration` attached), and `@sapiom/agent-core`'s `check()` accepts either brand in its export detection — the definition shape is unchanged by the rename, so manifests build identically. `check()` also gains a `typecheck` option (default `true`): pass `typecheck: false` to skip the project's `tsc --noEmit` when only the manifest/graph is needed (esbuild still surfaces bundle-level breakage).

## 0.6.0

### Minor Changes

- 7a9d57a: Rename the execution-context field `ctx.workflowName` → `ctx.agentName`.

  **Breaking:** a step that reads `ctx.workflowName` must now read `ctx.agentName`. The value is unchanged — the agent's name (slug).

## 0.5.0

### Minor Changes

- cc1261e: Rename the composition SDK to **agents** and the coding/LLM capability to **models**.

  **Breaking — the package names changed. Install the new names; the old ones are deprecated.**

  - Packages: `@sapiom/orchestration` → `@sapiom/agent`, `@sapiom/orchestration-core` → `@sapiom/agent-core`, `@sapiom/orchestration-runtime` → `@sapiom/agent-runtime`. (`@sapiom/create-orchestration` is retired — scaffold with the CLI or the developer MCP.)
  - API: `defineOrchestration` → `defineAgent`; `Orchestration*` types/errors → `Agent*`.
  - `@sapiom/tools`: the `agent` capability namespace is now `models` (e.g. `sapiom.models.coding`); the `orchestrations` namespace is now `agents`.
  - CLI: `sapiom orchestrations …` → `sapiom agents …`.
  - Developer MCP tools: `sapiom_dev_orchestrations_*` → `sapiom_dev_agents_*`.

### Patch Changes

- Updated dependencies [cc1261e]
  - @sapiom/tools@0.16.0

## 0.4.9

### Patch Changes

- Updated dependencies [8fd3f71]
  - @sapiom/tools@0.15.0

## 0.4.8

### Patch Changes

- Updated dependencies [aaf633c]
  - @sapiom/tools@0.14.0

## 0.4.7

### Patch Changes

- Updated dependencies [cc2bde2]
  - @sapiom/tools@0.13.0

## 0.4.6

### Patch Changes

- Updated dependencies [019ef30]
  - @sapiom/tools@0.12.0

## 0.4.5

### Patch Changes

- Updated dependencies [84e44e2]
  - @sapiom/tools@0.11.0

## 0.4.4

### Patch Changes

- Updated dependencies [6ebf569]
  - @sapiom/tools@0.10.0

## 0.4.3

### Patch Changes

- Updated dependencies [30bac1c]
- Updated dependencies [30bac1c]
- Updated dependencies [0361fa7]
  - @sapiom/tools@0.9.0

## 0.4.2

### Patch Changes

- Updated dependencies [2b94dff]
- Updated dependencies [ac71754]
- Updated dependencies [f078ed5]
  - @sapiom/tools@0.8.0

## 0.4.1

### Patch Changes

- Updated dependencies [a3cc368]
  - @sapiom/tools@0.7.0

## 0.4.0

### Minor Changes

- 56fd77d: Broaden `zod` peer support to `^3.25.76 || ^4.0.0` (was `^4.0.0`).

  The package now uses zod's v4 API via the `zod/v4` subpath internally (types, `z.toJSONSchema`) instead of importing from `zod` directly. That subpath ships in **both** zod 3.25.x and zod 4.x, so the package can be consumed on either — restoring support for zod-3.25 projects (which `^4.0.0` had excluded) while keeping zod 4 working. Author step schemas with `import { z } from "zod/v4"` (equivalent to `import { z } from "zod"` on zod 4).

  Non-breaking for existing zod-4 consumers: `zod/v4` and `zod` resolve to the same v4 implementation there.

## 0.3.0

### Minor Changes

- f41ab95: Declare `zod` as a `peerDependency` (`^4.0.0`) instead of a direct dependency, and remove the `z` / `ZodType` compatibility re-exports from the package entry.

  Step `inputSchema`s are zod schemas authored in the consumer's project and passed into this package, so there must be a single shared `zod` instance — bundling our own copy could otherwise cause type and `instanceof` mismatches against the consumer's `zod`. zod 4 is required; npm 7+ and pnpm install the peer automatically (consumers on older package managers should add `zod` alongside this package).

  The previous `export { z } from "zod"` shim only worked because the package bundled its own `zod`; with `zod` as a peer it would just re-export the consumer's own instance, so it has been removed. Import `z` from `zod` directly.

## 0.2.0

### Minor Changes

- b2c5612: Move the orchestration authoring SDK onto zod 4 via the bare `zod` import (no
  more `zod/v4` subpath), so installing is just:

  ```sh
  npm install @sapiom/orchestration
  ```

  `zod` is now a regular dependency rather than a peer. Author your step schemas
  with your own `import { z } from "zod"` as usual; a compatibility re-export
  (`import { z } from "@sapiom/orchestration"`) is available for projects pinned
  to an incompatible zod. Scaffolded projects now pin zod 4.

### Patch Changes

- Updated dependencies [b2c5612]
  - @sapiom/tools@0.6.0

## 0.1.9

### Patch Changes

- Updated dependencies [5c974b1]
  - @sapiom/tools@0.5.0

## 0.1.8

### Patch Changes

- Updated dependencies [e17b2d1]
  - @sapiom/tools@0.4.0

## 0.1.7

### Patch Changes

- Updated dependencies [704c9ac]
  - @sapiom/tools@0.3.0

## 0.1.6

### Patch Changes

- Updated dependencies [7f6859e]
  - @sapiom/tools@0.2.0

## 0.1.5

### Patch Changes

- 363270f: Generated step-input JSON Schemas no longer reject fields the schema doesn't declare.

  `z.toJSONSchema()` (Zod v4) marks every object as closed (`additionalProperties: false`), but a `z.object()` ignores keys it doesn't name when it parses, rather than rejecting them. `buildManifest` now strips the closed-object marker from the schemas it emits so the two behaviors match — a step keeps validating successfully when an input it receives carries extra fields the step's `inputSchema` doesn't name. Typed catchalls (`z.object().catchall(...)`) are preserved.

  Additive and non-breaking. If you previously added fields to a step's `inputSchema` only to admit extra incoming payload fields, that workaround is no longer required (though it remains harmless).

## 0.1.4

### Patch Changes

- 2f957ca: Depend on `@sapiom/tools` with a caret range (`^0.1`) instead of an exact
  version. The dependency was declared `workspace:*`, which publishes as the exact
  resolved version — so `@sapiom/orchestration@0.1.2` carried a hard `0.1.2` pin and
  forced a second copy of `@sapiom/tools` whenever a project used a newer patch
  (e.g. tools `0.1.3`), producing duplicate nominal types and `tsc` errors. A caret
  range lets the consumer's own `@sapiom/tools` (any `0.1.x`) satisfy and dedupe to
  a single copy, while still pulling tools in transitively so authoring types
  resolve out of the box.

## 0.1.3

### Patch Changes

- Updated dependencies [2126d96]
  - @sapiom/tools@0.1.3

## 0.1.2

### Patch Changes

- be3886e: Add the dispatch→pause→resume authoring surface for long-running capabilities.

  `@sapiom/tools`: new `DispatchHandle` contract + `CODING_RESULT_SIGNAL`; coding-run
  handles now carry a `dispatch` member, and `launch` forwards the engine-injected
  `SAPIOM_CAPABILITY_RESUME_TOKEN` as the `x-sapiom-workflow-token` header.

  `@sapiom/orchestration`: `pauseUntilSignal` accepts a `DispatchHandle |
Promise<DispatchHandle>` so a step can pause on a launched capability with
  `pauseUntilSignal(ctx.sapiom.agent.coding.launch(...), { resumeStep })`.

  Additive and non-breaking — standalone `agent.coding.launch` is unchanged.

- Updated dependencies [be3886e]
  - @sapiom/tools@0.1.2
