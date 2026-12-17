---
"@sapiom/sandbox-preview": minor
"@sapiom/agent-map": minor
"@sapiom/mcp": patch
"@sapiom/harness": patch
"@sapiom/cli": patch
"@sapiom/agent-core": patch
---

Upgrade zod to 4.6.7.

`@sapiom/sandbox-preview` (`sandboxConfigBodySchema` and the other exported schemas) and `@sapiom/agent-map` (`./host-protocol`) now export zod 4 schemas. Their `parse` works whatever zod your project uses. To compose them with your own schemas and keep the types, use zod 4.6.7 or later, so your project and the package share one zod. On an older zod, including zod 3.25 through `import { z } from "zod/v4"`, `parse`, `z.infer` and nesting a schema as an object property type-check, but passing one to `z.array`, `z.union`, `z.record` or a `z.ZodType` parameter does not.

Projects scaffolded by `sapiom agents init` now pin zod 4.6.7.
