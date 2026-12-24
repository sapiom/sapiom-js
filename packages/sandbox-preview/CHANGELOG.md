# @sapiom/sandbox-preview

## 0.2.0

### Minor Changes

- bc56d81: Upgrade zod to 4.6.7.

  `@sapiom/sandbox-preview` (`sandboxConfigBodySchema` and the other exported schemas) now exports zod 4 schemas. Their `parse` works whatever zod your project uses. To compose them with your own schemas and keep the types, use zod 4.6.7 or later, so your project and the package share one zod. On an older zod, including zod 3.25 through `import { z } from "zod/v4"`, `parse`, `z.infer` and nesting a schema as an object property type-check, but passing one to `z.array`, `z.union`, `z.record` or a `z.ZodType` parameter does not.

  Projects scaffolded by `sapiom agents init` now pin zod 4.6.7.

### Patch Changes

- @sapiom/tools@0.50.2

## 0.1.36

### Patch Changes

- Updated dependencies [542e257]
  - @sapiom/tools@0.50.0

## 0.1.35

### Patch Changes

- bc010c4: Git clone and push credentials are passed to `git` through the environment
  instead of the command line. Credential helpers and interactive prompts are
  disabled for those calls, so a rejected credential fails immediately (and
  `deploy` still re-mints an expired push credential once). Requires git 2.31 or
  newer: an older git now fails with a `GIT_TOO_OLD` error naming the version
  instead of an authentication failure. Only the password leaves the URL; the
  non-secret username stays, so a user's `insteadOf` rewrites apply as before.
- Updated dependencies [75e2bcc]
  - @sapiom/tools@0.49.0

## 0.1.34

### Patch Changes

- Updated dependencies [89f1829]
- Updated dependencies [a76b8bd]
- Updated dependencies [ec08398]
  - @sapiom/tools@0.48.0

## 0.1.33

### Patch Changes

- Updated dependencies [04ebfba]
  - @sapiom/tools@0.47.0

## 0.1.32

### Patch Changes

- Updated dependencies [ffc2d22]
- Updated dependencies [16d9e39]
  - @sapiom/tools@0.46.0

## 0.1.31

### Patch Changes

- Updated dependencies [bc61687]
- Updated dependencies [7741094]
- Updated dependencies [6714512]
  - @sapiom/tools@0.45.0

## 0.1.30

### Patch Changes

- Updated dependencies [a7731b9]
- Updated dependencies [a893708]
  - @sapiom/tools@0.44.0

## 0.1.29

### Patch Changes

- Updated dependencies [7f8c99e]
  - @sapiom/tools@0.43.0

## 0.1.28

### Patch Changes

- Updated dependencies [687a69b]
- Updated dependencies [173ddce]
  - @sapiom/tools@0.42.0

## 0.1.27

### Patch Changes

- Updated dependencies [772f154]
  - @sapiom/tools@0.41.0

## 0.1.26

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

## 0.1.25

### Patch Changes

- Updated dependencies [68c02c1]
- Updated dependencies [ccf480a]
- Updated dependencies [afa4569]
- Updated dependencies [0c6e945]
- Updated dependencies [85610db]
  - @sapiom/tools@0.39.0

## 0.1.24

### Patch Changes

- Updated dependencies [e32eb67]
- Updated dependencies [ca1580c]
  - @sapiom/tools@0.38.0

## 0.1.23

### Patch Changes

- Updated dependencies [6e5e2e1]
  - @sapiom/tools@0.37.0

## 0.1.22

### Patch Changes

- Updated dependencies [6ab81d9]
- Updated dependencies [7eb17c5]
  - @sapiom/tools@0.36.0

## 0.1.21

### Patch Changes

- Updated dependencies [44d7f76]
- Updated dependencies [5808e8f]
  - @sapiom/tools@0.35.0

## 0.1.20

### Patch Changes

- Updated dependencies [41ce013]
  - @sapiom/tools@0.34.0

## 0.1.19

### Patch Changes

- Updated dependencies [db81e32]
- Updated dependencies [9165f18]
- Updated dependencies [6fb3273]
  - @sapiom/tools@0.33.0

## 0.1.18

### Patch Changes

- Updated dependencies [065c9ca]
  - @sapiom/tools@0.32.0

## 0.1.17

### Patch Changes

- Updated dependencies [d7d480a]
  - @sapiom/tools@0.31.0

## 0.1.16

### Patch Changes

- Updated dependencies [5a8eeea]
- Updated dependencies [5a8eeea]
  - @sapiom/tools@0.30.0

## 0.1.15

### Patch Changes

- Updated dependencies [04b7df5]
  - @sapiom/tools@0.29.0

## 0.1.14

### Patch Changes

- Updated dependencies [b768b18]
- Updated dependencies [beb0f6f]
  - @sapiom/tools@0.28.0

## 0.1.13

### Patch Changes

- Updated dependencies [2b133e2]
- Updated dependencies [beb3139]
  - @sapiom/tools@0.27.0

## 0.1.12

### Patch Changes

- Updated dependencies [cc1ac0c]
  - @sapiom/tools@0.26.0

## 0.1.11

### Patch Changes

- Updated dependencies [27a1079]
  - @sapiom/tools@0.25.0

## 0.1.10

### Patch Changes

- Updated dependencies [a1e0e4f]
  - @sapiom/tools@0.24.0

## 0.1.9

### Patch Changes

- Updated dependencies [55cde7f]
  - @sapiom/tools@0.23.0

## 0.1.8

### Patch Changes

- Updated dependencies [68d2352]
  - @sapiom/tools@0.22.0

## 0.1.7

### Patch Changes

- Updated dependencies [d00b9e3]
  - @sapiom/tools@0.21.0

## 0.1.6

### Patch Changes

- Updated dependencies [4cf0156]
  - @sapiom/tools@0.20.0

## 0.1.5

### Patch Changes

- Updated dependencies [e446a4a]
  - @sapiom/tools@0.19.0

## 0.1.4

### Patch Changes

- Updated dependencies [afc77e3]
  - @sapiom/tools@0.18.0

## 0.1.2

### Patch Changes

- 41e9ecd: New package: the client flow for deploying a web-app preview to a Sapiom sandbox and getting a live URL.

  Reads the project's `sapiom.json` (`type: "sandbox"` resource), provisions the sandbox if needed, ships the code — either a local directory upload or a Sapiom git repository — and calls the server-side deploy op to build, start, and expose a public preview URL. Returns `{ name, url, status, logs }`; a non-`deployed` status carries the build/start log tail so a crash-on-boot is visible to fix and retry.

  Includes a zod-validated `sapiom.json` schema carrying a config version, so a malformed or hand-edited file fails with an actionable message rather than a confusing downstream error. Exposes `configureSandbox` (validate typed input and write the resource) and `checkSandboxes` (validate a project's sandbox resources without deploying) for building tooling on top.

- Updated dependencies [41e9ecd]
  - @sapiom/tools@0.17.2
