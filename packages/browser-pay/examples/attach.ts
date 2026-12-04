/**
 * What an agent platform runs: attach the interceptor to a headed browser's
 * CDP URL and let the agent's own driver use that same URL. The browser keeps
 * its own identity and User-Agent (see "The checkout browser" in README.md).
 *
 * Set CDP_URL to use a browser you started yourself, such as the local Chrome
 * from "The checkout browser" (CDP_URL=http://127.0.0.1:9222). Without
 * CDP_URL the script opens a headed Sapiom managed browser and closes it on
 * exit.
 *
 *   SAPIOM_API_KEY=… TRANSACTION_ID=… INJECTION_REF=… PLACEHOLDER_NUMBER=… \
 *   [CDP_URL=…] npx tsx examples/attach.ts
 *
 * Set PROFILE_ID=shopify-card-vault for a Shopify checkout; leave it unset for
 * any other checkout. Without CDP_URL, set BROWSER_PROFILE_ID to a saved
 * browser profile (`browserAutomation.profiles`) to open the same signed-in
 * managed browser each time.
 */
import { randomUUID } from "node:crypto";
import { createClient } from "@sapiom/tools";
import {
  attachInterceptor,
  httpPaymentRelay,
  type InterceptorHandle,
} from "../src/index.js";

const log = {
  info(message: string, fields?: Readonly<Record<string, string | number>>) {
    process.stdout.write(`${message} ${JSON.stringify(fields ?? {})}\n`);
  },
  warn(message: string, fields?: Readonly<Record<string, string | number>>) {
    process.stderr.write(`${message} ${JSON.stringify(fields ?? {})}\n`);
  },
};

async function main(): Promise<void> {
  const apiKey = process.env.SAPIOM_API_KEY;
  if (!apiKey) throw new Error("SAPIOM_API_KEY is required");
  const transactionId = process.env.TRANSACTION_ID;
  const injectionRef = process.env.INJECTION_REF;
  const number = process.env.PLACEHOLDER_NUMBER;
  const profileId = process.env.PROFILE_ID || undefined;
  const browserProfileId = process.env.BROWSER_PROFILE_ID || undefined;
  const cdpUrl = process.env.CDP_URL || undefined;
  if (!transactionId || !injectionRef || !number) {
    throw new Error(
      "TRANSACTION_ID, INJECTION_REF, and PLACEHOLDER_NUMBER are required",
    );
  }

  // With CDP_URL the browser is yours: attach to it and leave it running.
  const sapiom = cdpUrl ? undefined : createClient({ apiKey });
  const session = await sapiom?.browserAutomation.sessions.createManaged({
    idempotencyKey: randomUUID(),
    recording: false,
    headless: false,
    ...(browserProfileId && { profileId: browserProfileId }),
  });
  let handle: InterceptorHandle | undefined;
  const shutdown = async () => {
    await handle?.detach()?.catch(() => {});
    if (sapiom && session) {
      await sapiom.browserAutomation.sessions
        .closeManaged(session.sessionId)
        .catch(() => {});
      await sapiom.shutdown().catch(() => {});
    }
  };
  try {
    const target = cdpUrl ?? session?.cdpUrl;
    if (!target) throw new Error("No CDP URL to attach to");
    handle = await attachInterceptor(target, {
      relay: httpPaymentRelay({
        baseUrl: process.env.SAPIOM_BASE_URL ?? "https://api.sapiom.ai",
        apiKey,
        transactionId,
      }),
      ...(profileId && { profileId }),
      placeholder: {
        number,
        injectionRef,
      },
      logger: log,
    });
    const last4 = number.replace(/\D/g, "").slice(-4);
    log.info("interceptor attached", { last4 });
    handle.on((event) => {
      if (event.type === "relayed")
        log.info("relayed", { status: event.status });
      else if (event.type === "refused") {
        log.warn("refused", { reason: event.reason });
      } else if (event.type === "failed") {
        log.warn("failed", { reason: event.reason });
      }
    });
    process.on("SIGINT", () => {
      void shutdown().finally(() => process.exit(0));
    });
  } catch (error) {
    await shutdown();
    throw error;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "attach failed";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
