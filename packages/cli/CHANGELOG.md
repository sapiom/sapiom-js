# @sapiom/cli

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
  - @sapiom/harness@0.23.1

## 22.0.0

### Patch Changes

- Updated dependencies [862d04b]
- Updated dependencies [a81fcda]
  - @sapiom/agent-core@0.16.2
  - @sapiom/harness@0.23.0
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
  - @sapiom/harness@0.22.1
  - @sapiom/analytics-core@0.3.0
  - @sapiom/sandbox-preview@0.1.34

## 21.0.0

### Patch Changes

- Updated dependencies [0aef14f]
- Updated dependencies [12fa3c9]
  - @sapiom/harness@0.22.0

## 20.0.0

### Patch Changes

- Updated dependencies [fe4a4fb]
- Updated dependencies [45c2846]
  - @sapiom/harness@0.21.0

## 19.0.0

### Patch Changes

- Updated dependencies [5a88d10]
- Updated dependencies [600ac11]
  - @sapiom/harness@0.20.0
  - @sapiom/agent@0.14.8
  - @sapiom/agent-core@0.15.4
  - @sapiom/sandbox-preview@0.1.30

## 18.0.0

### Patch Changes

- Updated dependencies [5a55a34]
- Updated dependencies [a879a93]
  - @sapiom/harness@0.19.0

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
  - @sapiom/harness@0.18.1

## 17.0.0

### Patch Changes

- Updated dependencies [bf4a404]
- Updated dependencies [afa4569]
- Updated dependencies [fe5b74d]
- Updated dependencies [d80b6c7]
- Updated dependencies [0c6e945]
- Updated dependencies [c71bc50]
- Updated dependencies [969caef]
- Updated dependencies [54c6362]
- Updated dependencies [c71bc50]
- Updated dependencies [c71bc50]
- Updated dependencies [79a52f9]
- Updated dependencies [4bbea8d]
- Updated dependencies [5f3f25b]
- Updated dependencies [d9d6b13]
- Updated dependencies [8a77b06]
- Updated dependencies [5e9aacd]
- Updated dependencies [5b61bac]
- Updated dependencies [85610db]
- Updated dependencies [c87678c]
  - @sapiom/harness@0.18.0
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
    `<!-- section: … -->` markers so a Studio session can splice the served text
    in. The authoring mechanics (step model, directives, `ctx.shared`,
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

- Updated dependencies [758ba40]
- Updated dependencies [7776065]
- Updated dependencies [c39980b]
- Updated dependencies [ad9789a]
- Updated dependencies [b260034]
- Updated dependencies [3a60ca7]
- Updated dependencies [2acd9bb]
- Updated dependencies [6c96a5b]
- Updated dependencies [a56328d]
- Updated dependencies [d26b29b]
- Updated dependencies [5602d4e]
- Updated dependencies [4da9937]
- Updated dependencies [84f5767]
- Updated dependencies [e28f255]
- Updated dependencies [768d9e4]
- Updated dependencies [d72433a]
- Updated dependencies [ec252d3]
- Updated dependencies [6b0b11f]
- Updated dependencies [ed89616]
- Updated dependencies [e6e510e]
- Updated dependencies [4b1ebc5]
- Updated dependencies [93fa8df]
- Updated dependencies [66542da]
- Updated dependencies [421439b]
- Updated dependencies [4c9bafb]
- Updated dependencies [4936ce9]
- Updated dependencies [df39da5]
- Updated dependencies [d775192]
- Updated dependencies [1a33894]
- Updated dependencies [b04ad4d]
- Updated dependencies [fc8b07b]
- Updated dependencies [fefb4f8]
- Updated dependencies [49e82a9]
- Updated dependencies [cf3e872]
- Updated dependencies [f618e7e]
- Updated dependencies [5602d4e]
- Updated dependencies [e40920e]
- Updated dependencies [0f28c4e]
- Updated dependencies [d07acd9]
- Updated dependencies [d2be8aa]
- Updated dependencies [f13cad3]
- Updated dependencies [2b9f75e]
- Updated dependencies [c343fd1]
- Updated dependencies [b177f49]
- Updated dependencies [48ab09f]
- Updated dependencies [bcd6167]
- Updated dependencies [9ddb57c]
- Updated dependencies [981c940]
- Updated dependencies [1bb065e]
- Updated dependencies [175fe2b]
- Updated dependencies [7df16bd]
- Updated dependencies [b460c9a]
- Updated dependencies [d7f5c04]
- Updated dependencies [42fcacc]
- Updated dependencies [7776065]
- Updated dependencies [5d18ba3]
- Updated dependencies [9b957ca]
- Updated dependencies [c2128f6]
- Updated dependencies [e59da42]
  - @sapiom/harness@0.17.0
  - @sapiom/agent@0.14.0
  - @sapiom/agent-core@0.14.0

## 15.0.0

### Patch Changes

- Updated dependencies [b4d6067]
- Updated dependencies [3d96d32]
- Updated dependencies [908b72c]
- Updated dependencies [f6dd638]
- Updated dependencies [fd9ec19]
- Updated dependencies [674ba1d]
- Updated dependencies [6468ead]
- Updated dependencies [e690f7c]
- Updated dependencies [55630a9]
- Updated dependencies [ff414ff]
- Updated dependencies [6707366]
  - @sapiom/harness@0.16.0
  - @sapiom/agent-core@0.13.5
  - @sapiom/agent@0.13.2
  - @sapiom/sandbox-preview@0.1.22

## 14.0.0

### Patch Changes

- Updated dependencies [7d947b1]
- Updated dependencies [d10f605]
- Updated dependencies [2b5ee34]
- Updated dependencies [aad9500]
- Updated dependencies [e0c1f47]
- Updated dependencies [58fb5cf]
- Updated dependencies [fe9d7d5]
- Updated dependencies [74884b1]
- Updated dependencies [d5c26ae]
- Updated dependencies [4622f40]
- Updated dependencies [9fadbae]
- Updated dependencies [73e7f46]
- Updated dependencies [e0c1f47]
- Updated dependencies [143787a]
- Updated dependencies [30dce20]
- Updated dependencies [69f2a6e]
- Updated dependencies [3d105bc]
- Updated dependencies [4aa4784]
- Updated dependencies [2168491]
- Updated dependencies [1cc232a]
- Updated dependencies [0cbdd86]
- Updated dependencies [e0c1f47]
- Updated dependencies [e0c1f47]
- Updated dependencies [40fe3e8]
- Updated dependencies [cf2369c]
- Updated dependencies [4af416a]
  - @sapiom/harness@0.15.0

## 13.0.0

### Patch Changes

- Updated dependencies [f3e9c20]
  - @sapiom/harness@0.14.0

## 12.0.0

### Patch Changes

- Updated dependencies [516f13a]
- Updated dependencies [d26f6f5]
- Updated dependencies [e9a847b]
- Updated dependencies [fb2486d]
- Updated dependencies [6864bdb]
- Updated dependencies [ae0a77e]
- Updated dependencies [31bdf89]
- Updated dependencies [1729542]
- Updated dependencies [189eaf1]
- Updated dependencies [ac9a35f]
- Updated dependencies [6bc9d58]
  - @sapiom/harness@0.13.0
  - @sapiom/agent@0.13.1
  - @sapiom/agent-core@0.13.4
  - @sapiom/sandbox-preview@0.1.21

## 11.0.0

### Patch Changes

- Updated dependencies [917c930]
- Updated dependencies [917c930]
- Updated dependencies [bf380c3]
- Updated dependencies [1107764]
- Updated dependencies [a7d4185]
- Updated dependencies [89430fa]
  - @sapiom/agent@0.13.0
  - @sapiom/harness@0.12.0
  - @sapiom/agent-core@0.13.3
  - @sapiom/sandbox-preview@0.1.20

## 10.0.0

### Patch Changes

- Updated dependencies [fc231c9]
- Updated dependencies [1d2ae02]
- Updated dependencies [e72d172]
- Updated dependencies [5745707]
- Updated dependencies [e5af82b]
  - @sapiom/harness@0.11.0

## 9.0.0

### Patch Changes

- Updated dependencies [f26d2cd]
  - @sapiom/harness@0.10.0

## 8.0.0

### Patch Changes

- Updated dependencies [37ab85b]
- Updated dependencies [b66ff0e]
- Updated dependencies [b66ff0e]
- Updated dependencies [37ab85b]
- Updated dependencies [37ab85b]
- Updated dependencies [b66ff0e]
- Updated dependencies [b66ff0e]
- Updated dependencies [b66ff0e]
  - @sapiom/harness@0.9.0

## 7.0.4

### Patch Changes

- 52efab3: `sapiom-agent-authoring` skill + scaffold `AGENTS.md`: system-design teaching for multi-stage builds. New "Composing Deployed Agents" section — one agent per PROJECT; a multi-stage system is several small projects composed via `ctx.sapiom.agents.run`, with a worked coordinator example — and the scaffold's "keep exactly one `defineAgent` export" rule now says so inline, so it reads as a per-project rule rather than a design instruction to inline every stage. Also drops the "pass `smart` if you must pin" no-op from the label rule (omitting `model` is the recommendation; `smart` already is the default).
- Updated dependencies [555475d]
- Updated dependencies [52efab3]
  - @sapiom/agent@0.12.0
  - @sapiom/agent-core@0.13.0
  - @sapiom/harness@0.8.5

## 7.0.3

### Patch Changes

- Updated dependencies [9afeda9]
  - @sapiom/agent@0.11.0
  - @sapiom/agent-core@0.12.2
  - @sapiom/harness@0.8.4

## 7.0.2

### Patch Changes

- Updated dependencies [5a8eeea]
- Updated dependencies [00b8814]
- Updated dependencies [5a8eeea]
  - @sapiom/harness@0.8.3
  - @sapiom/agent-core@0.12.0
  - @sapiom/agent@0.10.1
  - @sapiom/sandbox-preview@0.1.16

## 7.0.1

### Patch Changes

- Updated dependencies [af764cd]
  - @sapiom/agent@0.10.0
  - @sapiom/agent-core@0.11.4
  - @sapiom/harness@0.8.2

## 7.0.0

### Patch Changes

- Updated dependencies [bb0df7d]
- Updated dependencies [b1d791b]
- Updated dependencies [8ef5374]
- Updated dependencies [f5a67c2]
  - @sapiom/harness@0.8.0
  - @sapiom/agent-core@0.11.0

## 6.0.0

### Patch Changes

- f21f6a6: Windows: sessions create and deliver their prompt, the canvas refreshes, and nothing pops a console window

  The desktop app was unusable on Windows — every `POST /api/sessions` answered
  `500 {"error":"internal error"}`, and when a session did start, its first
  prompt never reached the agent. Root-caused on a real machine and fixed
  end to end.

  - **Sessions.** Claude Code's own native auto-updater had renamed the running
    `claude.exe` to `claude.exe.old.<ts>` inside the app-managed npm prefix and
    never written the replacement, so every spawn failed while `doctor` (which
    shells `where`) still reported the agent present. Boot now verifies the
    agent actually spawns, repairs the managed install when it doesn't, and sets
    `DISABLE_AUTOUPDATER` for installs the app owns. The refusal itself names
    the situation instead of "target could not be determined".
  - **The first prompt.** It is held until the session reports ready, which only
    happens when the generated `SessionStart` hook POSTs back — and Claude Code
    runs hooks through Git Bash on Windows, which cannot resolve a `.cmd`, so
    the desktop's `node.cmd`-only shims meant the hook never ran. The host now
    ships npm's extensionless sh shim too, a 20s hook-timeout fallback rescues a
    session whose hook chain is broken (gated on Claude's blocking-prompt
    screens so it can never answer a trust dialog), `emit.cjs` gets budgets a
    cold loopback survives (SessionStart only — the other hooks block the
    agent), and multi-line prompts are paste-wrapped under ConPTY, which hides
    the bracketed-paste announcement.
  - **Console windows.** The `sapiom-dev` MCP server was launched via `npx`,
    whose `cmd.exe` sat on screen as a persistent blank window; closing it
    killed the server and every later tool call hung. The app now installs
    `@sapiom/mcp` into its own prefix and launches it through the app binary
    (GUI subsystem — no console can exist), and every `child_process` call
    across the harness, agent-core, the MCP and the desktop passes
    `windowsHide`.
  - **Canvas.** `fs.watch` reports native separators, so the watcher's
    POSIX-literal comparison never matched on Windows and `canvas.reload` was
    never published — every canvas hot-reload was silently dead there (the
    "Preparing your agent" placeholder outliving a finished install was the
    visible symptom).
  - **Diagnosis.** 500s now carry the real message (and errno) instead of
    "internal error", the desktop tees its main-process log to
    `<userData>/logs/main.log`, and spawn failures map to actionable 4xx.
  - **Also:** Git is provisioned from git-for-windows' checksum-pinned MinGit
    when a Windows machine has none (template clone and deploy shell out to a
    real `git`); client-supplied `cwd` is normalized server-side and the SPA's
    path helpers understand both separators; gateway requests time out instead
    of hanging an MCP tool call for minutes; and the updater falls back to
    HTTP/1.1, names a GitHub 429 for what it is, and bounds every path that can
    reach GitHub.

- Updated dependencies [3cbe957]
- Updated dependencies [4edcbf5]
- Updated dependencies [f21f6a6]
  - @sapiom/harness@0.7.0
  - @sapiom/agent-core@0.10.7

## 5.0.0

### Patch Changes

- Updated dependencies [651c407]
- Updated dependencies [7bef8b2]
- Updated dependencies [651c407]
- Updated dependencies [95241fb]
- Updated dependencies [928a639]
- Updated dependencies [5c0c646]
- Updated dependencies [21bb3f0]
  - @sapiom/harness@0.6.0
  - @sapiom/agent-core@0.10.6

## 4.0.0

### Patch Changes

- Updated dependencies [19b8bbb]
- Updated dependencies [03d23c8]
- Updated dependencies [5aa3e01]
  - @sapiom/agent-core@0.10.5
  - @sapiom/harness@0.5.0

## 3.0.0

### Patch Changes

- Updated dependencies [38a7327]
- Updated dependencies [0b0784c]
- Updated dependencies [0b0784c]
- Updated dependencies [feaaeaa]
- Updated dependencies [2c4e8d9]
- Updated dependencies [58f8008]
- Updated dependencies [1b3c103]
  - @sapiom/harness@0.4.0

## 2.0.0

### Patch Changes

- 1000510: Describe deploy as a synthesized bundle of current local source, distinguish
  account-free local validation from metered cloud builds and production runs,
  and make execution inspection's cost-agnostic evidence boundary explicit.
- Updated dependencies [3ef1454]
- Updated dependencies [1000510]
- Updated dependencies [2485561]
- Updated dependencies [25fc26f]
- Updated dependencies [9addb66]
- Updated dependencies [533cc88]
- Updated dependencies [7ae67f6]
- Updated dependencies [cc2e4aa]
- Updated dependencies [baa6102]
  - @sapiom/harness@0.3.0
  - @sapiom/agent-core@0.10.3

## 1.0.3

### Patch Changes

- 40d1c64: Use Agent and Agent run terminology in scaffolded and published authoring assets.
- Updated dependencies [824eb1e]
- Updated dependencies [368125b]
- Updated dependencies [addb63c]
- Updated dependencies [40d1c64]
- Updated dependencies [9199e10]
- Updated dependencies [be2b81b]
- Updated dependencies [94584a2]
  - @sapiom/harness@0.2.6
  - @sapiom/agent-core@0.10.0

## 1.0.2

### Patch Changes

- Updated dependencies [c8072cd]
  - @sapiom/agent@0.9.0
  - @sapiom/agent-core@0.9.13
  - @sapiom/harness@0.2.5

## 1.0.1

### Patch Changes

- Updated dependencies [a1e0e4f]
- Updated dependencies [a1e0e4f]
  - @sapiom/agent@0.8.0
  - @sapiom/agent-core@0.9.12
  - @sapiom/sandbox-preview@0.1.10
  - @sapiom/harness@0.2.4

## 1.0.0

### Patch Changes

- Updated dependencies [3f96e37]
- Updated dependencies [3f96e37]
- Updated dependencies [c32f818]
- Updated dependencies [460bfc1]
- Updated dependencies [c32f818]
- Updated dependencies [b7f5b02]
- Updated dependencies [460bfc1]
- Updated dependencies [7b98507]
- Updated dependencies [b199f93]
- Updated dependencies [2d25205]
  - @sapiom/agent@0.7.0
  - @sapiom/harness@0.2.0
  - @sapiom/agent-core@0.9.10

## 0.4.2

### Patch Changes

- 1ff8d3c: Add `sapiom dev [dir]` command that launches the Sapiom Harness.

  Spawns `sapiom-harness` asynchronously with `stdio: 'inherit'` so the terminal is handed to the harness cleanly. SIGTERM and SIGHUP are forwarded to the child process; SIGINT is intentionally not re-sent (the TTY process group delivers it to both parent and child). If the child exits via a signal the parent exits with 128+signum per POSIX convention; non-zero exit codes are propagated via `process.exitCode`. Unknown flags (future harness flags) pass through verbatim without a CLI update.

  `@sapiom/harness` is an optional peer dependency (declared `>=0.1.1 <2`). When absent, a clear install hint is printed. The harness bin is located via `createRequire` bound to `process.argv[1]` so resolution is correct in ESM production; a `__filename` fallback covers the CJS test environment. The `[dir]` positional is never included in analytics payloads.

- Updated dependencies [696f111]
- Updated dependencies [48fb35c]
- Updated dependencies [95bfcd1]
- Updated dependencies [bf44229]
- Updated dependencies [dab6d44]
- Updated dependencies [ebfa0bc]
- Updated dependencies [0cc7cd5]
- Updated dependencies [a318f0b]
- Updated dependencies [c8c4746]
- Updated dependencies [97e8259]
- Updated dependencies [1ff8d3c]
- Updated dependencies [6d7ccd8]
- Updated dependencies [e0334ca]
- Updated dependencies [6c64501]
- Updated dependencies [58ec57f]
- Updated dependencies [1b355a4]
- Updated dependencies [a686143]
  - @sapiom/agent-core@0.9.2
  - @sapiom/analytics-core@0.2.1
  - @sapiom/harness@0.1.2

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
