import assert from "node:assert/strict";
import test from "node:test";

import { publishWithRetry } from "./publish-mcp-registry.mjs";

const OK = { status: 0, output: "" };
const NOT_ON_NPM = {
  status: 1,
  output:
    'Error: publish failed: server returned status 400: {"code":"package_version_not_found","retryable":true}',
};
const REJECTED = {
  status: 1,
  output: 'Error: publish failed: {"code":"invalid_server"}',
};

function publisher(publishResults, login = OK) {
  const calls = [];
  return {
    calls,
    run(args) {
      calls.push(args[0]);
      return args[0] === "login" ? login : publishResults.shift();
    },
  };
}

const options = { delayMs: 0, log: () => {} };

test("retries with a new login until npm serves the version", async () => {
  const { run, calls } = publisher([NOT_ON_NPM, NOT_ON_NPM, OK]);
  assert.equal(await publishWithRetry({ ...options, run }), 0);
  assert.deepEqual(calls, [
    "login",
    "publish",
    "login",
    "publish",
    "login",
    "publish",
  ]);
});

test("fails when npm still does not serve the version at the last attempt", async () => {
  const { run, calls } = publisher([NOT_ON_NPM, NOT_ON_NPM, OK]);
  assert.equal(await publishWithRetry({ ...options, run, attempts: 2 }), 1);
  assert.equal(calls.length, 4);
});

test("does not retry any other registry error", async () => {
  const { run, calls } = publisher([REJECTED, OK]);
  assert.equal(await publishWithRetry({ ...options, run }), 1);
  assert.deepEqual(calls, ["login", "publish"]);
});

test("does not publish when the login fails", async () => {
  const { run, calls } = publisher([OK], { status: 2, output: "denied" });
  assert.equal(await publishWithRetry({ ...options, run }), 2);
  assert.deepEqual(calls, ["login"]);
});
