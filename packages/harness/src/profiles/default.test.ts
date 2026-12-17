import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

import { DEFAULT_SYSTEM_PROMPT, resolveKnownSystemPrompt } from "./default.js";

const sha256 = (content: string) =>
  createHash("sha256").update(content, "utf8").digest("hex");

// Pin the offline prompt independently of the version a server currently serves.
const PINNED_PROMPT_DIGEST =
  "e90f507e64559154da04b5e4280aeef034e4c5ee4afc21841d28be551ed7fac2";

const legacy = readFileSync(
  new URL("./fixtures/legacy-system-prompt.md", import.meta.url),
  "utf8",
).trim();

describe("DEFAULT_SYSTEM_PROMPT", () => {
  it("pins the bundled offline prompt", () => {
    expect(sha256(DEFAULT_SYSTEM_PROMPT)).toBe(PINNED_PROMPT_DIGEST);
  });

  it("keeps the Studio orientation the prompt exists to deliver", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Agent Studio");
    // The two Sapiom servers are named by ROLE, never by alias (SAP-3179). Studio registers
    // them as `sapiom` / `sapiom-dev` (mcp-config.ts); the MCP primer the local server
    // hands the same session tells a plain Claude Code user to register `sapiom-direct`
    // / `sapiom`. A Studio session reads both, so an alias in either text is wrong for
    // the reader of the other. The backend's cross-surface guard holds both texts to
    // the same two role phrases.
    expect(DEFAULT_SYSTEM_PROMPT).toMatch(/the local authoring server/i);
    expect(DEFAULT_SYSTEM_PROMPT).toMatch(/the hosted capability server/i);
    expect(DEFAULT_SYSTEM_PROMPT).toContain("sapiom_dev_agents_");
    expect(DEFAULT_SYSTEM_PROMPT).toContain(".sapiom/harness-context.json");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Local Run, Prod Run, and Deploy");
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain("sapiom_send_feedback");
  });

  it("orients to the project map without delaying a clear first request", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("agent-map");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("shared project Agent Map");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("clear task");
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain("two Sapiom MCP servers");
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain("The two MCPs");
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain("then stop");
  });

  it("teaches Vault semantics, agents.launch, receipts/replay, and App Link webhooks (SAP-3180)", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("ctx.sapiom.vault.get");
    expect(DEFAULT_SYSTEM_PROMPT).toContain(
      "agent code cannot write the Vault",
    );
    expect(DEFAULT_SYSTEM_PROMPT).toContain("ctx.sapiom.agents.launch");
    // The routes are named by what they do and deferred to the sapiom-dev primer, never
    // spelled with their REST prefix: this prompt is Agent Studio visible text and subject
    // to scripts/agent-studio-terminology-check.mjs.
    expect(DEFAULT_SYSTEM_PROMPT).toContain("receipts REST routes");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("replay a receipt or a fire");
    expect(DEFAULT_SYSTEM_PROMPT).not.toMatch(/workflows?/i);
    expect(DEFAULT_SYSTEM_PROMPT).toContain("webhooksEnabled");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("/hook/<path>");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("byte-exact");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("60 s");
  });
});

describe("known served-prompt compatibility", () => {
  it("pins the one historical revision that is safe to upgrade", () => {
    expect(sha256(legacy)).toBe(
      "f9128ff6afed47242b7bc7946b2e1dab20627171371191cdd2c45537198ce8ed",
    );
    expect(resolveKnownSystemPrompt(`\n${legacy}\n`)).toBe(
      DEFAULT_SYSTEM_PROMPT,
    );
  });

  it("never replaces unknown, custom, or newer remote guidance", () => {
    for (const prompt of [
      "custom profile",
      DEFAULT_SYSTEM_PROMPT,
      `${legacy}\nNew runtime instructions from the backend.`,
    ]) {
      expect(resolveKnownSystemPrompt(prompt)).toBe(prompt);
    }
  });

  it("upgrades the legacy prompt without losing its workspace instructions", () => {
    const prompt = resolveKnownSystemPrompt(legacy);
    const workspace = legacy
      .slice(
        legacy.indexOf("**Your current workspace state"),
        legacy.indexOf("**In your very first reply"),
      )
      .trim();
    expect(workspace.length).toBeGreaterThan(100);
    expect(prompt).toContain(workspace);
    expect(prompt).not.toContain("sapiom_send_feedback");
  });

  it("keeps every legacy LLM call-surface claim while extending the paragraph", () => {
    for (const claim of [
      "one-shot call → `ctx.sapiom.llm.run`",
      "platform-driven multi-turn loop → `ctx.sapiom.models.run`",
      "dispatching a deployed agent by slug →\n`ctx.sapiom.agents.run`",
      "Structured output = tool-use/schema output",
      "**Omit `model` entirely**",
      "Raw provider ids are never\nhonored",
    ]) {
      expect(legacy).toContain(claim);
      expect(DEFAULT_SYSTEM_PROMPT).toContain(claim);
    }
  });
});
