import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";

const anthropicReply = JSON.stringify({
  id: "msg_test",
  type: "message",
  role: "assistant",
  model: "claude-haiku-4-5",
  content: [{ type: "text", text: "ok" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
});

test("npm start completes without the global crypto, as on Node 18", async () => {
  // Answers the model calls. Sapiom calls get a 404, and the SDK then runs
  // the agent without tracking.
  const server = createServer((req, res) => {
    req.resume();
    if (req.url !== "/v1/messages") return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(anthropicReply);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;

  try {
    const { stdout } = await promisify(execFile)("npm", ["start"], {
      cwd: new URL(".", import.meta.url),
      shell: process.platform === "win32",
      timeout: 60_000,
      env: {
        // Drops any LangSmith setting from the caller's shell, then turns
        // tracing off explicitly: index.ts loads .env, which may turn it on,
        // and dotenv never overrides a variable that is already set. Every
        // request then stays on the local stub.
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !/^LANG(CHAIN|SMITH)_/.test(key),
          ),
        ),
        LANGSMITH_TRACING_V2: "false",
        LANGCHAIN_TRACING_V2: "false",
        LANGSMITH_TRACING: "false",
        LANGCHAIN_TRACING: "false",
        // No proxy from the shell or from .env (set here, so dotenv keeps
        // these empty values): the calls and their keys go only to the stub.
        HTTP_PROXY: "",
        HTTPS_PROXY: "",
        ALL_PROXY: "",
        http_proxy: "",
        https_proxy: "",
        all_proxy: "",
        // Node 20+ defines the global `crypto`, so delete it before anything
        // loads. Node 18 defines it only with --experimental-global-webcrypto,
        // and before 18.18 rejects `--import`; the test then runs as is.
        ...(globalThis.crypto &&
          process.allowedNodeEnvironmentFlags.has("--import") && {
            NODE_OPTIONS:
              "--import data:text/javascript,delete%20globalThis.crypto",
          }),
        SAPIOM_API_KEY: "test",
        SAPIOM_API_URL: url,
        ANTHROPIC_API_KEY: "test",
        ANTHROPIC_BASE_URL: url,
      },
    });
    assert.match(stdout, /Demo Complete/);
  } finally {
    server.close();
  }
});
