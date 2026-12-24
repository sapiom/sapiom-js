# @sapiom/cli

## 23.0.0

### Major Changes

- 7a3ca40: Remove the `sapiom dev` launcher and its optional dependency. Use `sapiom agents init` to create a project in a new or empty directory and `sapiom agents check` to validate it.

### Patch Changes

- 7a3ca40: Fix the local MCP server failing to start after `sapiom login`. The CLI and the MCP server share `~/.sapiom/credentials.json`; the MCP server now accepts a file that has no `environments` map, and the CLI keeps the MCP server's keys when it saves a login.
- bc56d81: Upgrade zod to 4.6.7.

  `@sapiom/sandbox-preview` (`sandboxConfigBodySchema` and the other exported schemas) now exports zod 4 schemas. Their `parse` works whatever zod your project uses. To compose them with your own schemas and keep the types, use zod 4.6.7 or later, so your project and the package share one zod. On an older zod, including zod 3.25 through `import { z } from "zod/v4"`, `parse`, `z.infer` and nesting a schema as an object property type-check, but passing one to `z.array`, `z.union`, `z.record` or a `z.ZodType` parameter does not.

  Projects scaffolded by `sapiom agents init` now pin zod 4.6.7.

- Updated dependencies [7a3ca40]
- Updated dependencies [7a3ca40]
- Updated dependencies [bc56d81]
  - @sapiom/analytics-core@0.5.0
  - @sapiom/agent-core@0.18.0
  - @sapiom/sandbox-preview@0.2.0

## 22.0.2

### Patch Changes

- Updated dependencies [fcfdf9d]
  - @sapiom/agent-core@0.17.0
  - @sapiom/harness@0.23.2

## 22.0.1

### Patch Changes

- 5d037df: Scaffolded agent projects no longer include a `CLAUDE.md`. `AGENTS.md` is the only agent-instruction file in each project; Claude Code reads it directly. Comments that pointed to `CLAUDE.md` now point to `AGENTS.md`.
- Updated dependencies [5d037df]
  - @sapiom/agent-core@0.16.3

## 22.0.0

### Patch Changes

- Updated dependencies [862d04b]
- Updated dependencies [a81fcda]
  - @sapiom/agent-core@0.16.2
  - @sapiom/analytics-core@0.4.0

## 21.0.2

### Patch Changes

- bc010c4: The CLI no longer reads `host` from a project's `sapiom.json`. The API host now
  comes only from `SAPIOM_HOST`, `--host`, `--target` or `sapiom config set-target`,
  and otherwise defaults to production. A `host` still present in `sapiom.json`
  prints a one-line warning on stderr naming the host actually used.
  `SapiomConfig.host` is kept as a deprecated, ignored field so existing files
  still parse.
- Updated dependencies [bc010c4]
- Updated dependencies [bc010c4]
  - @sapiom/agent-core@0.16.1
  - @sapiom/sandbox-preview@0.1.35
  - @sapiom/agent@0.14.13

## 21.0.1

### Patch Changes

- Updated dependencies [1b9a5f6]
- Updated dependencies [a76b8bd]
  - @sapiom/agent-core@0.16.0
  - @sapiom/agent@0.14.12
  - @sapiom/analytics-core@0.3.0
  - @sapiom/sandbox-preview@0.1.34

## 19.0.0

### Patch Changes

- @sapiom/agent@0.14.8
- @sapiom/agent-core@0.15.4
- @sapiom/sandbox-preview@0.1.30

## 17.1.0

### Minor Changes

- 5bb66c6: Emit custom events from the SDK, the CLI and the MCP — the start verb next to
  `signal`'s resume verb.

  `emitEvent({ type, payload, id? })` posts to `POST /v1/workflows/events`
  and returns the receipt verbatim: `{ receiptId, outcome, duplicate, fireIds }`.
  It fans out by type to every active `event` trigger the tenant armed and starts
  0..N new runs. `outcome: "unmatched"` is a success, not an error — nothing
  subscribes to that type. `id` is the sender's dedup identity, so reposting
  it returns the original receipt and starts nothing new; omit it and every call
  is a distinct event. `sapiom agents emit <type> --payload <json> [--event-id
<id>]` and `sapiom_dev_agents_emit_event` wrap it, and `parseEventPayload`
  rejects a payload that is not a JSON object, which the run-input fold would
  otherwise drop silently.

  Events start runs, signals resume them, so `signal()` stays the resume verb and
  now surfaces the server's `message` next to `matched` — `matched` counts the
  runs that actually resumed, so it under-reports a partial fanout and a `0` does
  not prove nothing was waiting.

### Patch Changes

- 89d91d4: The platform-rules stamp is now written into a project's `AGENTS.md` when it is scaffolded, from the release constants in `@sapiom/agent-core`, instead of being hard-coded in every template and gallery example. Scaffold output is unchanged: a new project still carries a concrete `<!-- sapiom-authoring-rules release=… digest=… -->` and `sapiom_dev_agents_check` still warns when it differs from the served copy. Gallery examples, `examples/AUTHORING.md` and the `@sapiom/tools` JSDoc keep the pointer to the served rules but no longer record a release, so a content release touches the two constants and the four skill copies only.
- Updated dependencies [89d91d4]
- Updated dependencies [5bb66c6]
- Updated dependencies [06adb78]
  - @sapiom/agent-core@0.15.0
  - @sapiom/agent@0.14.4
  - @sapiom/sandbox-preview@0.1.26

## 17.0.0

### Patch Changes

- Updated dependencies [0c6e945]
- Updated dependencies [85610db]
  - @sapiom/agent-core@0.14.3
  - @sapiom/agent@0.14.3
  - @sapiom/sandbox-preview@0.1.25

## 16.0.0

### Patch Changes

- 4c9bafb: Stop restating the platform rules in npm-shipped files; point at the served copy
  and stamp the pointer (SAP-3181).

  The rules that are true of Sapiom regardless of the installed SDK — one-off call
  vs agent, the capability catalog, database lifetime, trigger kinds, App Links,
  which capability calls an LLM, composing deployed agents, platform vocabulary —
  are served by the Sapiom API at `GET /v1/agents/authoring-rules`. Every copy
  this repo used to ship of them was frozen at publish or scaffold time and could
  never be corrected; that is how the 7-day database claim and the two-kind
  trigger list reached customers.

  - The `sapiom-agent-authoring` skill's platform chapters are now a short
    summary plus a pointer to the served section, bracketed by
    `<!-- section: … -->` markers. The authoring mechanics (step model, directives, `ctx.shared`,
    pause/resume, stubs) are unchanged.
  - Every scaffolded `AGENTS.md` (both `@sapiom/agent-core` templates, the
    `@sapiom/cli` template and all gallery examples) and `examples/AUTHORING.md`
    carry a one-paragraph pointer and a stamp:
    `<!-- sapiom-authoring-rules release=… digest=… -->`.
  - `@sapiom/tools`' JSDoc on the `model` field of `llm.run`, `llm.submit`,
    `models.run` and `models.coding.run` points at the served rule instead of
    restating it.
  - `sapiom_dev_agents_check` reads the stamps in the project's `AGENTS.md` and
    skill, makes one best-effort anonymous read of the served endpoint's
    `X-Sapiom-Content-*` headers, and warns when a stamp differs from the served
    copy. No stamp means no request; unreachable means no warning. The wording is
    "differs from", never "older than" — digests do not order.
  - `@sapiom/agent-core` exports the stamp vocabulary
    (`AUTHORING_RULES_*`, `parseAuthoringRulesStamp`,
    `renderAuthoringRulesStamp`, `authoringRulesDriftWarning`), and
    `node scripts/authoring-rules-stamp.mjs --from-served` moves every stamp in
    the repo to the current release at once.

- Updated dependencies [421439b]
- Updated dependencies [4c9bafb]
- Updated dependencies [5d18ba3]
  - @sapiom/agent@0.14.0
  - @sapiom/agent-core@0.14.0

## 15.0.0

### Patch Changes

- Updated dependencies [e690f7c]
  - @sapiom/agent-core@0.13.5
  - @sapiom/agent@0.13.2
  - @sapiom/sandbox-preview@0.1.22

## 12.0.0

### Patch Changes

- @sapiom/agent@0.13.1
- @sapiom/agent-core@0.13.4
- @sapiom/sandbox-preview@0.1.21

## 11.0.0

### Patch Changes

- Updated dependencies [917c930]
- Updated dependencies [917c930]
  - @sapiom/agent@0.13.0
  - @sapiom/agent-core@0.13.3
  - @sapiom/sandbox-preview@0.1.20

## 7.0.4

### Patch Changes

- 52efab3: `sapiom-agent-authoring` skill + scaffold `AGENTS.md`: system-design teaching for multi-stage builds. New "Composing Deployed Agents" section — one agent per PROJECT; a multi-stage system is several small projects composed via `ctx.sapiom.agents.run`, with a worked coordinator example — and the scaffold's "keep exactly one `defineAgent` export" rule now says so inline, so it reads as a per-project rule rather than a design instruction to inline every stage. Also drops the "pass `smart` if you must pin" no-op from the label rule (omitting `model` is the recommendation; `smart` already is the default).
- Updated dependencies [555475d]
- Updated dependencies [52efab3]
  - @sapiom/agent@0.12.0
  - @sapiom/agent-core@0.13.0

## 7.0.3

### Patch Changes

- Updated dependencies [9afeda9]
  - @sapiom/agent@0.11.0
  - @sapiom/agent-core@0.12.2

## 7.0.2

### Patch Changes

- Updated dependencies [5a8eeea]
- Updated dependencies [00b8814]
- Updated dependencies [5a8eeea]
  - @sapiom/agent-core@0.12.0
  - @sapiom/agent@0.10.1
  - @sapiom/sandbox-preview@0.1.16

## 7.0.1

### Patch Changes

- Updated dependencies [af764cd]
  - @sapiom/agent@0.10.0
  - @sapiom/agent-core@0.11.4

## 7.0.0

### Patch Changes

- Updated dependencies [b1d791b]
  - @sapiom/agent-core@0.11.0

## 6.0.0

### Patch Changes

- f21f6a6: Hide the console window when opening the sign-in page on Windows.

- Updated dependencies [f21f6a6]
  - @sapiom/agent-core@0.10.7

## 5.0.0

### Patch Changes

- Updated dependencies [651c407]
- Updated dependencies [651c407]
  - @sapiom/agent-core@0.10.6

## 4.0.0

### Patch Changes

- Updated dependencies [19b8bbb]
  - @sapiom/agent-core@0.10.5

## 2.0.0

### Patch Changes

- 1000510: Describe deploy as a synthesized bundle of current local source, distinguish
  account-free local validation from metered cloud builds and production runs,
  and make execution inspection's cost-agnostic evidence boundary explicit.
- Updated dependencies [1000510]
- Updated dependencies [25fc26f]
  - @sapiom/agent-core@0.10.3

## 1.0.3

### Patch Changes

- 40d1c64: Use Agent and Agent run terminology in scaffolded and published authoring assets.
- Updated dependencies [40d1c64]
- Updated dependencies [be2b81b]
  - @sapiom/agent-core@0.10.0

## 1.0.2

### Patch Changes

- Updated dependencies [c8072cd]
  - @sapiom/agent@0.9.0
  - @sapiom/agent-core@0.9.13

## 1.0.1

### Patch Changes

- Updated dependencies [a1e0e4f]
- Updated dependencies [a1e0e4f]
  - @sapiom/agent@0.8.0
  - @sapiom/agent-core@0.9.12
  - @sapiom/sandbox-preview@0.1.10

## 1.0.0

### Patch Changes

- Updated dependencies [3f96e37]
- Updated dependencies [3f96e37]
  - @sapiom/agent@0.7.0
  - @sapiom/agent-core@0.9.10

## 0.4.2

### Patch Changes

- Updated dependencies [696f111]
- Updated dependencies [48fb35c]
- Updated dependencies [bf44229]
- Updated dependencies [ebfa0bc]
- Updated dependencies [58ec57f]
  - @sapiom/agent-core@0.9.2
  - @sapiom/analytics-core@0.2.1

## 0.4.1

### Patch Changes

- 41e9ecd: Add `sapiom sandbox preview [name]` (alias `sbx`): deploy a web-app preview from the current project to a Sapiom sandbox and print the live URL. Reads the sandbox's declared intent from `sapiom.json` (`type: "sandbox"`, singular-default when the project defines exactly one, or pass a name). A `failed` status prints the build/start logs so you can fix and re-run; `--json` emits the structured result.
- Updated dependencies [41e9ecd]
  - @sapiom/sandbox-preview@0.1.2

## 0.4.0

### Minor Changes

- 1d993b2: Emit anonymous `command.run` usage analytics via `@sapiom/analytics-core`.

  - One `command.run` event per executed command (commander `preAction`/`postAction`
    hooks), carrying the command path (e.g. `agents deploy`), the names of the
    flags used — never their values or positional arguments — the duration, and
    the exit status. Tokens and emails never reach event payloads; a signed-in
    credential (from `SAPIOM_API_KEY` or the stored session) is only attached as
    a delivery header for server-side identity enrichment.
  - Ships dark: without an explicitly configured collector endpoint the emitter
    is a silent no-op — zero network calls, zero disk writes, no notice. When
    enabled, analytics-core's one-time first-run notice explains the collection
    and the opt-outs (`SAPIOM_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`).
  - Zero behavior change: enqueue-only delivery (best-effort flush on process
    exit), identical command output and exit codes, and no new required
    configuration.

### Patch Changes

- Updated dependencies [3f25008]
- Updated dependencies [55462b3]
- Updated dependencies [d661d57]
  - @sapiom/analytics-core@0.2.0
  - @sapiom/agent-core@0.9.0
  - @sapiom/agent@0.6.2

## 0.3.2

### Patch Changes

- Updated dependencies [020139a]
- Updated dependencies [3dfbd10]
  - @sapiom/agent@0.6.1
  - @sapiom/agent-core@0.8.0

## 0.3.1

### Patch Changes

- Updated dependencies [7a9d57a]
  - @sapiom/agent@0.6.0
  - @sapiom/agent-core@0.7.0

## 0.3.0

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
  - @sapiom/agent@0.5.0
  - @sapiom/agent-core@0.6.0

## 0.2.5

### Patch Changes

- f2f4fec: Bring `inspect()` / `listExecutions()` to REST `ExecutionProjection` parity (tree + per-node cost + trace refs), replacing the flat inspection shape.

  **Breaking (return shapes):**

  - `inspect(opts, client)` now resolves the decoded `ExecutionProjection` **directly** (previously `{ execution }`). It carries the dispatch tree (`traceRoot`/`traceParent`/`traceId`/`spanId`, `parentExecutionId`/`rootExecutionId`, typed `children`), per-step `spanId`/`events`/`dispatch`, and a structured `StepError` (`trace` is now a `StepErrorTrace` of source-mapped frames, not a string).
  - `listExecutions(client)` now resolves `ExecutionRef[]` **directly** (previously `{ executions }`).
  - The flat `ExecutionDetail` / `StepRecord` types are removed; import the new projection types (`ExecutionProjection`, `StepProjection`, `CostNode`, `ExecutionRef`, `DispatchRef`, `StepError`, `StepEvent`) instead.

  **Cost is honest, never fabricated:** `cost` is `CostNode | null` at run and step granularity. The execution-detail read is cost-agnostic today (authoritative cost lives at `/executions/:id/spend`), so an absent cost decodes to `null`, not a misleading `$0`. `authorizedUsd`/`capturedUsd`/`settleState` are never collapsed when cost is present.

  The engine must emit the corresponding fields (per-node cost, list lineage, named child edges) for the projection to be fully populated; until then `inspect()`/`listExecutions()` degrade honestly rather than throwing. SDK pins move in lockstep with the engine.

- Updated dependencies [f2f4fec]
  - @sapiom/orchestration-core@0.5.0

## 0.2.4

### Patch Changes

- a85e665: Add schedules: run a deployed orchestration on a recurring cron schedule or once at a set time.

  - `@sapiom/orchestration-core`: `createSchedule`, `listSchedules`, `getSchedule`, `cancelSchedule`, and `previewCron`.
  - `@sapiom/tools`: a `schedules` namespace (`create`, `list`, `get`, `cancel`).
  - `@sapiom/cli`: `sapiom orchestrations schedule create | list | inspect | cancel | preview`.
  - `@sapiom/mcp`: schedule tools — create, inspect (list/detail + recent fires), cancel, and cron preview.

- Updated dependencies [a85e665]
- Updated dependencies [ae1df3c]
  - @sapiom/orchestration-core@0.4.0

## 0.2.3

### Patch Changes

- Updated dependencies [56fd77d]
  - @sapiom/orchestration@0.4.0
  - @sapiom/orchestration-core@0.3.4

## 0.2.2

### Patch Changes

- Updated dependencies [f41ab95]
  - @sapiom/orchestration@0.3.0
  - @sapiom/orchestration-core@0.3.3

## 0.2.1

### Patch Changes

- Updated dependencies [b2c5612]
  - @sapiom/orchestration@0.2.0
  - @sapiom/orchestration-core@0.3.2

## 0.2.0

### Minor Changes

- eb5dca2: Add a `staging` environment to host resolution. `resolveHost` maps the `staging` target (alias `dev`) to the staging API host, and the MCP server resolves `SAPIOM_ENVIRONMENT=staging`/`dev`/`prod` from built-in presets without requiring a `~/.sapiom/credentials.json` entry. A file-defined environment still takes precedence.

### Patch Changes

- @sapiom/orchestration@0.1.9
- @sapiom/orchestration-core@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [e17b2d1]
- Updated dependencies [e17b2d1]
  - @sapiom/orchestration-core@0.3.0
  - @sapiom/orchestration@0.1.8

## 0.1.1

### Patch Changes

- Updated dependencies [704c9ac]
  - @sapiom/orchestration-core@0.2.0
  - @sapiom/orchestration@0.1.7
