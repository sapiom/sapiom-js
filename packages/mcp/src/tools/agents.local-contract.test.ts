import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { ResolvedEnvironment } from "../credentials.js";
import { register } from "./agents.js";

const env: ResolvedEnvironment = {
  name: "production",
  appURL: "https://app.sapiom.ai",
  apiURL: "https://api.sapiom.ai",
  services: {},
  credentials: null,
};

describe("local agent tool contracts", () => {
  it("describes the real local boundary and current coding stub paths", () => {
    const descriptions = new Map<string, string>();
    const schemas = new Map<string, Record<string, { description?: string }>>();
    const server = {
      registerTool: vi.fn(
        (
          name: string,
          {
            description,
            inputSchema,
          }: {
            description: string;
            inputSchema: { shape: Record<string, { description?: string }> };
          },
        ) => {
          descriptions.set(name, description);
          schemas.set(name, inputSchema.shape);
        },
      ),
    } as unknown as McpServer;

    register(server, env);

    const check = descriptions.get("sapiom_dev_agents_check") ?? "";
    expect(check).toContain("no Sapiom account or service call to validate");
    // The one request it does make is named honestly — what it reads, that it is
    // anonymous and best-effort, and that it never fails the check (SAP-3181).
    expect(check).toContain("platform-rules stamp differs");
    expect(check).toContain("best-effort anonymous read");
    expect(check).not.toMatch(/offline|instant/i);

    const runLocal = descriptions.get("sapiom_dev_agents_run_local") ?? "";
    expect(runLocal).toContain("models.coding.launch");
    expect(runLocal).not.toContain("agent.coding.launch");
    expect(runLocal).toContain("Author code is ordinary local code");
    expect(runLocal).not.toContain("instant");
    // A launched child agent's stubbed result is what the paused parent resumes
    // with, and the {} fallback is named for pauses no stubbed launch produced.
    expect(runLocal).toContain("agents.launch");
    expect(runLocal).toContain("AgentRunResultPayload");
    expect(runLocal).toContain("resumes with {}");

    const stubs =
      schemas.get("sapiom_dev_agents_run_local")?.stubs?.description ?? "";
    expect(stubs).toContain("not a sequence of responses");
    expect(stubs).not.toContain("<response> | [<response>]");

    const deploy = descriptions.get("sapiom_dev_agents_deploy") ?? "";
    expect(deploy).toContain("current local source");
    expect(deploy).toContain("including uncommitted source");
    expect(deploy).toContain("metered cloud build");
    expect(deploy).not.toContain("current git commit");
  });
});
