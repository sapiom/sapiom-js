import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

vi.mock("@sapiom/agent-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sapiom/agent-core")>()),
  runLocalFromDir: vi.fn(),
}));

import { runLocalFromDir } from "@sapiom/agent-core";

import type { ResolvedEnvironment } from "../credentials.js";
import { register } from "./agents.js";

const env: ResolvedEnvironment = {
  name: "production",
  appURL: "https://app.sapiom.ai",
  apiURL: "https://api.sapiom.ai",
  services: {},
  credentials: null,
};

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function runLocalHandler(): ToolHandler {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    tool: vi.fn(
      (name: string, _desc: string, _schema: unknown, handler: ToolHandler) => {
        handlers.set(name, handler);
      },
    ),
  } as unknown as McpServer;
  register(server, env);
  return handlers.get("sapiom_dev_agents_run_local")!;
}

describe("sapiom_dev_agents_run_local", () => {
  it("returns the run trace when a step output holds a bigint", async () => {
    vi.mocked(runLocalFromDir).mockResolvedValue({
      outcome: "completed",
      output: { amount: 1_000_000n },
      steps: [],
      unusedStubs: [],
      stubWarnings: [],
    } as unknown as Awaited<ReturnType<typeof runLocalFromDir>>);

    const result = await runLocalHandler()({ dir: "/tmp/agent" });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      data: {
        outcome: "completed",
        output: { amount: "[unserializable: 1000000n]" },
      },
    });
  });
});
