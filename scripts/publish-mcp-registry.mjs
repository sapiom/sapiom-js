/**
 * Register packages/mcp/server.json with the MCP registry, from the Publish
 * workflow. The registry checks that the npm version exists, and npm can take
 * minutes to serve a version it has just accepted, so that one error is retried.
 * Any other failure stops at once.
 *
 *   node scripts/publish-mcp-registry.mjs <path to mcp-publisher>
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const MCP_DIR = fileURLToPath(new URL("../packages/mcp", import.meta.url));
const ATTEMPTS = 21; // 20 waits of 30s: up to 10 minutes for npm to catch up
const DELAY_MS = 30_000;

export async function publishWithRetry({
  run,
  attempts = ATTEMPTS,
  delayMs = DELAY_MS,
  log = console.log,
}) {
  for (let attempt = 1; ; attempt++) {
    // Log in each time: the registry token can expire during the wait.
    const login = run(["login", "github-oidc"]);
    if (login.status !== 0) return login.status ?? 1;

    const publish = run(["publish"]);
    if (publish.status === 0) return 0;
    if (
      !publish.output.includes('"package_version_not_found"') ||
      attempt === attempts
    ) {
      return publish.status ?? 1;
    }
    log(
      `npm does not serve this version yet (attempt ${attempt} of ${attempts}). Trying again in ${delayMs / 1000}s.`,
    );
    await sleep(delayMs);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  if (!process.argv[2]) throw new Error("Pass the path to mcp-publisher");
  const publisher = path.resolve(process.argv[2]);
  process.exitCode = await publishWithRetry({
    run(args) {
      const { status, stdout, stderr, error } = spawnSync(publisher, args, {
        cwd: MCP_DIR,
        encoding: "utf8",
      });
      if (error) throw error;
      process.stdout.write(stdout);
      process.stderr.write(stderr);
      return { status, output: stdout + stderr };
    },
  });
}
