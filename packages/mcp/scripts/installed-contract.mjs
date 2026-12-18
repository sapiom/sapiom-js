import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Resolve everything from the external consumer, including the public subpaths.
const consumer = process.cwd();
const require = createRequire(join(consumer, "package.json"));
const entry = require.resolve("@sapiom/mcp");
assert((await realpath(entry)).startsWith(consumer));
const { performBrowserAuth } = await import("@sapiom/mcp/auth");
const { describeProject } = await import("@sapiom/mcp/map");
assert.equal(typeof performBrowserAuth, "function");
assert.equal(typeof describeProject, "function");

const installed = createRequire(entry);
const load = (name) => import(pathToFileURL(installed.resolve(name)).href);
const { Client } = await load("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await load(
  "@modelcontextprotocol/sdk/client/stdio.js",
);

const testHome = join(consumer, "test-home");
await mkdir(join(testHome, ".sapiom"), { recursive: true });
await writeFile(
  join(testHome, ".sapiom/credentials.json"),
  JSON.stringify({
    currentEnvironment: "test",
    environments: {
      test: { appURL: "http://127.0.0.1:9", apiURL: "http://127.0.0.1:9" },
    },
  }),
);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [entry],
  cwd: consumer,
  env: {
    HOME: testHome,
    USERPROFILE: testHome,
    SAPIOM_ENVIRONMENT: "test",
    SAPIOM_TELEMETRY_DISABLED: "1",
  },
});
const stdio = new Client({ name: "installed-contract", version: "1" });
try {
  await stdio.connect(transport, { timeout: 8_000 });
  const tools = (await stdio.listTools()).tools;
  assert.equal(tools.length, 26);
  assert(!tools.some((tool) => tool.name === "sapiom_send_feedback"));
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
  assert(!tools.some((tool) => tool.name.includes("agent_map")));
  assert.match(stdio.getInstructions(), /sapiom_dev_agents_scaffold/);
  assert.doesNotMatch(
    stdio.getInstructions(),
    /Agent Studio|sapiom_dev_agent_map/i,
  );

  // Exercise the read-only map offline from the installed package.
  const result = await stdio.callTool({
    name: "sapiom_dev_map",
    arguments: { agents: [{ slug: "intake" }], platform: false },
  });
  assert(!result.isError);
  const map = JSON.parse(result.content[0].text);
  assert.equal(map.platform, "skipped");
  assert.equal(map.agents[0].slug, "intake");
} finally {
  await stdio.close();
}
