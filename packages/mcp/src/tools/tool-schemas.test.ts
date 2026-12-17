/**
 * The JSON Schemas MCP clients see for tools built from zod shapes. The SDK
 * converts a shape at `tools/list` time, so this pins the fields clients rely on
 * (properties, required, types) whatever zod version produces them.
 *
 * Every tool that takes arguments has a strict input: it advertises
 * `additionalProperties: false`, and a call with an argument the tool does not
 * declare is refused before the handler runs. A tool that takes none ignores
 * extra keys.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { ResolvedEnvironment } from "../credentials.js";
import { register as registerAgents } from "./agents.js";
import { register as registerAppManage } from "./app-manage.js";
import { register as registerAppPublish } from "./app-publish.js";
import { register as registerAuthenticate } from "./authenticate.js";
import { register as registerFeedback } from "./feedback.js";
import { register as registerMap } from "./map.js";
import { register as registerSandbox } from "./sandbox.js";
import { register as registerStatus } from "./status.js";

// Signed out: a tool that passes argument validation answers NOT_AUTHENTICATED.
vi.mock("../credentials.js", () => ({
  readCredentials: vi.fn(async () => null),
}));

const env: ResolvedEnvironment = {
  name: "production",
  appURL: "https://app.sapiom.ai",
  apiURL: "https://api.sapiom.ai",
  services: {},
  credentials: null,
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Registers every tool module, as `server.ts` does. */
async function connect(): Promise<Client> {
  const server = new McpServer({ name: "sapiom-dev", version: "0.0.0" });
  registerAuthenticate(server, env);
  registerStatus(server, env);
  registerAgents(server, env);
  registerSandbox(server, env);
  registerAppPublish(server, env);
  registerAppManage(server, env);
  registerFeedback(server, env);
  registerMap(server, env);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe("tool input schemas over tools/list", () => {
  it("sapiom_dev_sandbox_configure exposes the sandbox body as a JSON Schema object", async () => {
    const { tools } = await (await connect()).listTools();
    const configure = tools.find(
      (tool) => tool.name === "sapiom_dev_sandbox_configure",
    )!;
    const schema = configure.inputSchema as {
      type: string;
      properties: Record<
        string,
        { type?: string; additionalProperties?: { type?: string } }
      >;
      required?: string[];
    };

    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties).sort()).toEqual([
      "build",
      "dir",
      "env",
      "name",
      "port",
      "source",
      "start",
      "tier",
      "ttl",
    ]);
    expect([...(schema.required ?? [])].sort()).toEqual([
      "name",
      "port",
      "source",
      "start",
    ]);
    expect(schema.properties.env).toMatchObject({
      type: "object",
      additionalProperties: { type: "string" },
    });

    const feedback = tools.find(
      (tool) => tool.name === "sapiom_send_feedback",
    )!;
    expect(feedback.inputSchema.type).toBe("object");
    expect(feedback.inputSchema.required).toEqual(["message"]);
  });

  it("answers an argument of the wrong type with an error result", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mcp-tool-schemas-"));
    temps.push(dir);

    const result = await (
      await connect()
    ).callTool({
      name: "sapiom_dev_sandbox_configure",
      arguments: {
        dir,
        name: "web",
        source: { kind: "upload" },
        start: "node server.js",
        port: "x",
      },
    });

    expect(result.isError).toBe(true);
  });

  it("sapiom_dev_agents_emit_event accepts an omitted payload", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const emit = tools.find(
      (tool) => tool.name === "sapiom_dev_agents_emit_event",
    )!;
    expect(emit.inputSchema.required).toEqual(["type"]);

    const result = await client.callTool({
      name: "sapiom_dev_agents_emit_event",
      arguments: { type: "heartbeat.tick" },
    });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).error.code).toBe("NOT_AUTHENTICATED");
  });

  it("advertises additionalProperties: false on every tool that takes arguments", async () => {
    const { tools } = await (await connect()).listTools();

    expect(tools.length).toBeGreaterThan(20);
    const takesNone = (tool: (typeof tools)[number]) =>
      Object.keys(tool.inputSchema.properties ?? {}).length === 0;
    expect(
      tools
        .filter(takesNone)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([
      "sapiom_authenticate",
      "sapiom_dev_app_list",
      "sapiom_logout",
      "sapiom_status",
    ]);
    const open = tools
      .filter(
        (tool) =>
          !takesNone(tool) && tool.inputSchema.additionalProperties !== false,
      )
      .map((tool) => tool.name);
    expect(open).toEqual([]);
  });

  it("refuses an undeclared argument instead of dropping it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mcp-tool-schemas-"));
    temps.push(dir);
    const client = await connect();

    // A tool registered through registerTool: without the extra key this call
    // reaches the handler and answers NOT_AUTHENTICATED.
    const emit = await client.callTool({
      name: "sapiom_dev_agents_emit_event",
      arguments: { type: "heartbeat.tick", payloads: {} },
    });
    expect(emit.isError).toBe(true);
    const emitText = (emit.content as Array<{ text: string }>)[0]!.text;
    expect(emitText).toContain("payloads");
    expect(emitText).not.toContain("NOT_AUTHENTICATED");

    // A sandbox tool, registered directly: a misspelled `port` must not write
    // a config without it.
    const configure = await client.callTool({
      name: "sapiom_dev_sandbox_configure",
      arguments: {
        dir,
        name: "web",
        source: { kind: "upload" },
        start: "node server.js",
        port: 3000,
        prot: 3000,
      },
    });
    expect(configure.isError).toBe(true);
    expect((configure.content as Array<{ text: string }>)[0]!.text).toContain(
      "prot",
    );
  });

  it("runs a zero-argument tool on empty arguments and ignores an extra key", async () => {
    const client = await connect();

    for (const args of [{}, { random_string: "x" }]) {
      const result = await client.callTool({
        name: "sapiom_status",
        arguments: args,
      });
      expect(result.isError).toBeFalsy();
      expect((result.content as Array<{ text: string }>)[0]!.text).toContain(
        "Not authenticated",
      );
    }
  });
});
