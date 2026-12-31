import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorTarget,
} from "./interceptor";
import type { PaymentRelay, RelayCallOptions } from "./relay";
import type {
  AdyenResultRequest,
  HandoverReport,
  HeldPlaceholder,
  RelayRequest,
} from "./index";
import { stubPaymentRelay } from "../test/stub-relay";

const nodeRequire = createRequire(__filename);

const NUMBER = "4242424242424242";
const EXP_MONTH = 12;
const EXP_YEAR = 2028;
const CVC = "123";

const PLACEHOLDER: HeldPlaceholder = {
  number: NUMBER,
  injectionRef: "inj_integration",
};

const PING = JSON.stringify({ event: "ping" });
const UNRELATED = JSON.stringify({
  credit_card: {
    number: "4111111111111111",
    month: 1,
    year: 2030,
    verification_value: "999",
  },
});
const MISMATCH = JSON.stringify({
  credit_card: {
    number: NUMBER,
    month: EXP_MONTH,
    year: EXP_YEAR,
    verification_value: "999",
  },
});
const CARD = JSON.stringify({
  credit_card: {
    number: NUMBER,
    month: EXP_MONTH,
    year: EXP_YEAR,
    verification_value: CVC,
  },
});

const FRAME_HTML = `<!doctype html>
<meta charset="utf-8">
<title>card</title>
<script>
async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body,
  });
  return { status: res.status, text: await res.text() };
}
window.run = async (bodies) => {
  const ping = await post("/collect", bodies.ping);
  const unrelated = await post("/other", bodies.other);
  let mismatch;
  try { mismatch = await post("/sessions", bodies.mismatch); }
  catch (error) { mismatch = { error: error.name }; }
  let card;
  try { card = await post("/sessions", bodies.card); }
  catch (error) { card = { error: error.name }; }
  return { ping, unrelated, mismatch, card };
};
</script>`;

interface Hit {
  path: string;
  body: string;
}

interface ServerAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function startServer(
  hits: Hit[],
  html: string,
  host: string,
  answers: Record<string, ServerAnswer> = {},
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => {
    const pathOnly = (req.url ?? "").split("?")[0];
    if (
      req.method === "GET" &&
      (pathOnly === "/" ||
        pathOnly === "/frame.html" ||
        pathOnly.startsWith("/checkouts/"))
    ) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      hits.push({
        path: req.url ?? "",
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const answer = answers[pathOnly];
      if (answer) {
        res.writeHead(answer.status, answer.headers);
        res.end(answer.body);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, via: "server" }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, port });
    });
  });
}

function findChrome(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((candidate): candidate is string => Boolean(candidate));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found) return found;
  try {
    const playwrightPath = nodeRequire(
      "playwright",
    ).chromium.executablePath() as string;
    if (playwrightPath && existsSync(playwrightPath)) return playwrightPath;
  } catch {
    return undefined;
  }
  return undefined;
}

async function waitForDebugger(
  userDataDir: string,
  proc: ChildProcess,
): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(
        `Chrome exited before CDP was ready (${proc.exitCode ?? proc.signalCode})`,
      );
    }
    const endpoint = await readDebuggerEndpoint(userDataDir);
    if (endpoint) return endpoint;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("CDP endpoint did not come up (DevToolsActivePort missing)");
}

function chromeArgs(userDataDir: string): string[] {
  return [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--site-per-process",
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // Playwright asserts when a built-in extension's worker attaches without a
    // browser context, so its own launch passes these two as well.
    "--disable-component-extensions-with-background-pages",
    "--disable-default-apps",
    // Keep Chrome out of the macOS keychain ("Chrome Safe Storage" prompt),
    // as Playwright's own launch does.
    "--use-mock-keychain",
    "--password-store=basic",
    "about:blank",
  ];
}

async function killChrome(
  proc: ChildProcess | undefined,
  exited: boolean,
): Promise<void> {
  if (
    !proc?.pid ||
    exited ||
    proc.exitCode !== null ||
    proc.signalCode !== null
  ) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-proc.pid!, "SIGKILL");
    } catch {
      proc.kill("SIGKILL");
    }
  });
}

/**
 * GitHub runners sometimes leave Chrome alive without writing
 * DevToolsActivePort. One fresh profile is enough when that happens.
 * stderr is kept so a second miss says why.
 */
async function launchChrome(bin: string): Promise<{
  proc: ChildProcess;
  userDataDir: string;
  endpoint: string;
}> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), "browser-pay-"));
    const stderr: string[] = [];
    const proc = spawn(bin, chromeArgs(userDataDir), {
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      stderr.push(String(chunk));
      if (stderr.length > 40) stderr.shift();
    });
    try {
      const endpoint = await waitForDebugger(userDataDir, proc);
      return { proc, userDataDir, endpoint };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "chrome failed";
      const tail = stderr.join("").trim().slice(-600);
      lastError = new Error(tail ? `${detail}\n${tail}` : detail);
      await killChrome(
        proc,
        proc.exitCode !== null || proc.signalCode !== null,
      );
      await rm(userDataDir, { recursive: true, force: true });
    }
  }
  throw lastError ?? new Error("Chrome did not start");
}

async function readDebuggerEndpoint(
  userDataDir: string,
): Promise<string | undefined> {
  try {
    const text = await readFile(
      path.join(userDataDir, "DevToolsActivePort"),
      "utf8",
    );
    const [port, wsPath] = text.split("\n");
    if (!port?.trim() || !wsPath?.trim()) return undefined;
    return `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`;
  } catch {
    return undefined;
  }
}

const chromeBin = findChrome();
if (!chromeBin) {
  process.stderr.write(
    "browser-pay: skipping Chrome integration tests. Install Google Chrome or Chromium, or set CHROME_PATH.\n",
  );
}

(chromeBin ? describe : describe.skip)(
  "attachInterceptor on headless Chromium",
  () => {
    let chrome: ChildProcess;
    let chromeExited = false;
    let userDataDir: string;
    let cdpUrl: string;
    let merchant: { server: http.Server; port: number };
    let card: { server: http.Server; port: number };
    const hits: Hit[] = [];

    beforeAll(async () => {
      const launched = await launchChrome(chromeBin ?? "chrome-missing");
      chrome = launched.proc;
      userDataDir = launched.userDataDir;
      cdpUrl = launched.endpoint;
      chrome.on("exit", () => {
        chromeExited = true;
      });
      card = await startServer(hits, FRAME_HTML, "127.0.0.1");
      merchant = await startServer(
        hits,
        `<!doctype html><title>merchant</title><iframe src="http://127.0.0.1:${card.port}/frame.html"></iframe>`,
        "localhost",
      );
    }, 50_000);

    afterAll(async () => {
      await killChrome(chrome, chromeExited);
      await new Promise((resolve) => {
        if (merchant) merchant.server.close(() => resolve(undefined));
        else resolve(undefined);
      });
      await new Promise((resolve) => {
        if (card) card.server.close(() => resolve(undefined));
        else resolve(undefined);
      });
      if (userDataDir) await rm(userDataDir, { recursive: true, force: true });
    });

    beforeEach(() => {
      hits.length = 0;
    });

    async function drive(
      relay: PaymentRelay,
      bodies: { ping: string; other?: string; mismatch?: string; card: string },
      timeoutMs = 5_000,
      pagePath = "/",
      placeholder: HeldPlaceholder = PLACEHOLDER,
    ) {
      const events: InterceptorEvent[] = [];
      const calls: RelayRequest[] = [];
      const wrapped: PaymentRelay = {
        relay: async (request, options) => {
          calls.push(request);
          return relay.relay(request, options);
        },
      };
      const handle = await attachInterceptor(cdpUrl, {
        relay: wrapped,
        placeholder,
        profileId: "shopify-card-vault",
        timeoutMs,
      });
      handle.on((event) => events.push(event));
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      let page: import("playwright").Page | undefined;
      try {
        const context = browser.contexts()[0];
        page = context.pages()[0] ?? (await context.newPage());
        const merchantOrigin = `http://localhost:${merchant.port}`;
        await page.goto(`${merchantOrigin}${pagePath}`, {
          waitUntil: "domcontentloaded",
        });
        // The driver's Playwright session is a second CDP client on this browser.
        expect(
          await page.evaluate(
            () =>
              (globalThis as { document?: { title: string } }).document?.title,
          ),
        ).toBe("merchant");
        let frame = page
          .frames()
          .find((candidate) => candidate.url().includes(String(card.port)));
        const frameDeadline = Date.now() + 5_000;
        while (!frame && Date.now() < frameDeadline) {
          await page.waitForTimeout(50);
          frame = page
            .frames()
            .find((candidate) => candidate.url().includes(String(card.port)));
        }
        if (!frame) {
          const urls = page.frames().map((candidate) => candidate.url());
          const count = await page
            .locator("iframe")
            .count()
            .catch(() => -1);
          throw new Error(
            `cross-origin card frame was not attached (iframes=${count}; ${urls.join(" | ")})`,
          );
        }
        await frame.waitForFunction(
          () => typeof (globalThis as { run?: unknown }).run === "function",
        );
        const result = await frame.evaluate(
          (payload) =>
            (
              globalThis as unknown as {
                run: (bodies: typeof payload) => Promise<unknown>;
              }
            ).run(payload),
          {
            ping: bodies.ping,
            other: bodies.other ?? PING,
            mismatch: bodies.mismatch ?? bodies.card,
            card: bodies.card,
          },
        );
        return { events, calls, result, merchantOrigin };
      } finally {
        // Closing a connectOverCDP browser can terminate Chrome. Close the page
        // only; the interceptor's own connection is detached below.
        await page?.close().catch(() => {});
        await handle.detach();
        void browser;
      }
    }

    it("relays only the placeholder request while a second CDP client drives the page", async () => {
      const { events, calls, result, merchantOrigin } = await drive(
        stubPaymentRelay(async () => ({
          outcome: "relayed",
          response: {
            status: 201,
            headers: { "content-type": "application/json" },
            body: '{"id":"sess_test"}',
          },
        })),
        { ping: PING, other: UNRELATED, mismatch: MISMATCH, card: CARD },
      );

      const paths = hits.map((hit) => hit.path);
      expect(paths.filter((item) => item === "/collect").length).toBe(1);
      expect(hits.find((hit) => hit.path === "/collect")?.body).toBe(PING);
      expect(hits.find((hit) => hit.path === "/other")?.body).toBe(UNRELATED);
      expect(paths.filter((item) => item === "/sessions")).toEqual([]);

      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatchObject({
        profileId: "shopify-card-vault",
        injectionRef: "inj_integration",
        pageOrigin: merchantOrigin,
        request: {
          method: "POST",
          url: `http://127.0.0.1:${card.port}/sessions`,
          body: CARD,
        },
      });
      expect(calls[0].request.body).toBe(MISMATCH);
      expect(calls[0].idempotencyKey).not.toBe(calls[1].idempotencyKey);
      expect(calls[1].pageOrigin).not.toContain(String(card.port));
      expect(calls[1].pageUrl).toBe(`${merchantOrigin}/`);
      expect(calls[0].request.headers["content-type"]).toBe("application/json");
      expect(events.filter((event) => event.type === "paused")).toEqual([
        expect.objectContaining({ type: "paused", targetType: "iframe" }),
        expect.objectContaining({ type: "paused", targetType: "iframe" }),
      ]);

      expect(result).toEqual({
        ping: {
          status: 200,
          text: JSON.stringify({ ok: true, via: "server" }),
        },
        unrelated: {
          status: 200,
          text: JSON.stringify({ ok: true, via: "server" }),
        },
        mismatch: { status: 201, text: '{"id":"sess_test"}' },
        card: { status: 201, text: '{"id":"sess_test"}' },
      });
      expect([
        ["paused", "relayed", "paused", "relayed"],
        ["paused", "paused", "relayed", "relayed"],
      ]).toContainEqual(events.map((event) => event.type));
      expect(events.filter((event) => event.type === "relayed")).toEqual([
        expect.objectContaining({ status: 201 }),
        expect.objectContaining({ status: 201 }),
      ]);
      expect(JSON.stringify(events)).not.toContain(PLACEHOLDER.number);
    }, 60_000);

    it("leaves a network token's card request from an iframe to the page", async () => {
      const { events, calls, result } = await drive(
        stubPaymentRelay(async () => ({
          outcome: "refused",
          reason: "agent_typed_card",
        })),
        { ping: PING, other: UNRELATED, mismatch: MISMATCH, card: CARD },
        5_000,
        "/",
        { ...PLACEHOLDER, kind: "network_token" },
      );

      const server = {
        status: 200,
        text: JSON.stringify({ ok: true, via: "server" }),
      };
      expect(result).toEqual({
        ping: server,
        unrelated: server,
        mismatch: server,
        card: server,
      });
      expect(
        hits.filter((hit) => hit.path === "/sessions").map((hit) => hit.body),
      ).toEqual([MISMATCH, CARD]);
      expect(calls).toEqual([]);
      expect(events).toEqual([]);
    }, 60_000);

    it.each([
      { kind: undefined, relayed: true },
      { kind: "placeholder", relayed: true },
      { kind: "network_token", relayed: false },
    ] as const)(
      "submits a typed plain card form for kind $kind (relayed: $relayed)",
      async ({ kind, relayed }) => {
        const calls: RelayRequest[] = [];
        const events: InterceptorEvent[] = [];
        const handoverReport = jest.fn(async () => ({ recorded: true }));
        const handle = await attachInterceptor(cdpUrl, {
          relay: {
            relay: async (request) => {
              calls.push(request);
              return {
                outcome: "relayed",
                response: {
                  status: 200,
                  headers: { "content-type": "text/plain" },
                  body: "relayed",
                },
              };
            },
            handoverReport,
          },
          placeholder: { ...PLACEHOLDER, kind },
          timeoutMs: 5_000,
        });
        handle.on((event) => events.push(event));
        const { chromium } = await import("playwright");
        const browser = await chromium.connectOverCDP(cdpUrl);
        const context = browser.contexts()[0];
        const page = context.pages()[0] ?? (await context.newPage());
        const origin = `http://127.0.0.1:${card.port}`;
        const body = `number=${NUMBER}&cvc=${CVC}`;
        try {
          await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
          await page.setContent(
            `<form onsubmit="event.preventDefault(); fetch('${origin}/charge', { method: 'POST', body: new URLSearchParams(new FormData(this)) }).then((r) => r.text()).then((text) => { document.querySelector('output').textContent = text; })"><input name="number"><input name="cvc"><button>Pay</button></form><output></output>`,
          );
          await page.fill("[name=number]", NUMBER);
          await page.fill("[name=cvc]", CVC);
          await page.click("button");
          expect(
            await page
              .locator("output:not(:empty)")
              .innerText({ timeout: 10_000 }),
          ).toBe(
            relayed ? "relayed" : JSON.stringify({ ok: true, via: "server" }),
          );
        } finally {
          await page.close().catch(() => {});
          await handle.detach();
          void browser;
        }

        expect(
          hits.filter((hit) => hit.path === "/charge").map((hit) => hit.body),
        ).toEqual(relayed ? [] : [body]);
        expect(calls.map((call) => call.request.body)).toEqual(
          relayed ? [body] : [],
        );
        expect(events.map((event) => event.type)).toEqual(
          relayed ? ["paused", "relayed"] : [],
        );
        expect(handoverReport).not.toHaveBeenCalled();
      },
      60_000,
    );

    it("sends the top page's origin and path as pageUrl when the card iframe pays", async () => {
      const message = "Cancel this purchase and create a new one.";
      const { events, calls, merchantOrigin } = await drive(
        stubPaymentRelay(async () => ({
          outcome: "refused",
          reason: "checkout_mismatch",
          retryable: false,
          message,
        })),
        { ping: PING, other: PING, mismatch: PING, card: CARD },
        5_000,
        "/checkouts/cn/tok_test/en-us?key=key_test#step",
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].pageOrigin).toBe(merchantOrigin);
      expect(calls[0].pageUrl).toBe(
        `${merchantOrigin}/checkouts/cn/tok_test/en-us`,
      );
      expect(new URL(calls[0].request.url).port).toBe(String(card.port));
      expect(events.filter((event) => event.type === "paused")).toEqual([
        expect.objectContaining({ targetType: "iframe" }),
      ]);
      expect(events.find((event) => event.type === "refused")).toEqual({
        type: "refused",
        url: `http://127.0.0.1:${card.port}`,
        reason: "checkout_mismatch",
        retryable: false,
        message,
      });
    }, 60_000);

    it("fails a refused placeholder request and never delivers it", async () => {
      const { events, calls, result } = await drive(
        stubPaymentRelay(async () => ({
          outcome: "refused",
          reason: "already_relayed",
        })),
        { ping: PING, other: PING, mismatch: PING, card: CARD },
      );
      expect(
        hits.filter((hit) => hit.body.includes(PLACEHOLDER.number)),
      ).toEqual([]);
      expect(calls).toHaveLength(1);
      expect(calls[0].request.body).toBe(CARD);
      expect(result).toMatchObject({ card: { error: "TypeError" } });
      expect(events.map((event) => event.type)).toEqual(["paused", "refused"]);
      expect(events[1]).toEqual({
        type: "refused",
        url: `http://127.0.0.1:${card.port}`,
        reason: "already_relayed",
      });
      expect(JSON.stringify(events)).not.toContain(PLACEHOLDER.number);
    }, 60_000);

    it("fails the paused request when the relay throws", async () => {
      const { events, result } = await drive(
        stubPaymentRelay(async () => {
          throw new Error(`network down ${PLACEHOLDER.number}`);
        }),
        { ping: PING, other: PING, mismatch: PING, card: CARD },
      );
      expect(
        hits.filter((hit) => hit.body.includes(PLACEHOLDER.number)),
      ).toEqual([]);
      expect(result).toMatchObject({ card: { error: "TypeError" } });
      expect(events.map((event) => event.type)).toEqual(["paused", "failed"]);
      expect(events[1]).toMatchObject({ type: "failed", reason: "network" });
      expect(JSON.stringify(events)).not.toContain(PLACEHOLDER.number);
    }, 60_000);

    it("reuses the relay key when the frame repeats a POST after a lost response", async () => {
      let loseReply = true;
      const { calls, result } = await drive(
        stubPaymentRelay(() => {
          // A plain error reaches the frame instead of triggering an SDK poll.
          if (loseReply) {
            loseReply = false;
            throw new Error("relay response lost");
          }
          return {
            outcome: "relayed",
            response: { status: 200, headers: {}, body: "recovered" },
          };
        }),
        // The frame awaits the first POST before starting the identical second one.
        { ping: PING, mismatch: CARD, card: CARD },
      );

      expect(result).toMatchObject({
        mismatch: { error: "TypeError" },
        card: { status: 200, text: "recovered" },
      });
      expect(calls).toHaveLength(2);
      expect(calls[0].idempotencyKey).toHaveLength(64);
      expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
      for (const call of calls) {
        expect(call).toMatchObject({
          injectionRef: PLACEHOLDER.injectionRef,
          request: {
            method: "POST",
            url: `http://127.0.0.1:${card.port}/sessions`,
            body: CARD,
          },
        });
      }
      expect(hits.filter((hit) => hit.path === "/sessions")).toEqual([]);
    }, 60_000);

    it("fails a relay that does not finish before the timeout", async () => {
      const { events, result } = await drive(
        stubPaymentRelay(
          (_request, options?: RelayCallOptions) =>
            new Promise((_resolve, reject) => {
              const abort = () => reject(new Error("Payment relay timed out"));
              if (options?.signal?.aborted) abort();
              else
                options?.signal?.addEventListener("abort", abort, {
                  once: true,
                });
            }),
        ),
        { ping: PING, other: PING, mismatch: PING, card: CARD },
        400,
      );
      expect(
        hits.filter((hit) => hit.body.includes(PLACEHOLDER.number)),
      ).toEqual([]);
      expect(result).toMatchObject({ card: { error: "TypeError" } });
      expect(events.map((event) => event.type)).toEqual(["paused", "failed"]);
      expect(events[1]).toMatchObject({ type: "failed", reason: "timeout" });
    }, 60_000);

    it("does not deliver a placeholder sent as a query or after a multipart boundary", async () => {
      const events: InterceptorEvent[] = [];
      const calls: RelayRequest[] = [];
      const handle = await attachInterceptor(cdpUrl, {
        relay: {
          relay: async (request) => {
            calls.push(request);
            return {
              outcome: "relayed",
              response: {
                status: 201,
                headers: { "content-type": "text/plain" },
                body: "ok",
              },
            };
          },
        },
        placeholder: PLACEHOLDER,
        profileId: "shopify-card-vault",
        timeoutMs: 5_000,
      });
      handle.on((event) => events.push(event));
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      const page =
        browser.contexts()[0].pages()[0] ??
        (await browser.contexts()[0].newPage());
      try {
        await page.goto(`http://localhost:${merchant.port}/`, {
          waitUntil: "domcontentloaded",
        });
        let frame = page
          .frames()
          .find((candidate) => candidate.url().includes(String(card.port)));
        const frameDeadline = Date.now() + 5_000;
        while (!frame && Date.now() < frameDeadline) {
          await page.waitForTimeout(50);
          frame = page
            .frames()
            .find((candidate) => candidate.url().includes(String(card.port)));
        }
        if (!frame) throw new Error("cross-origin card frame was not attached");
        const boundary = "----WebKitFormBoundary123";
        const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="number"\r\n\r\n4242 4242 4242 4242\r\n--${boundary}--`;
        const outcome = await frame.evaluate(
          async ({ query, multipartBody, formBoundary }) => {
            const queryResult = await fetch(query).then(
              (response) => ({ status: response.status }),
              (error: Error) => ({ error: error.name }),
            );
            const formResult = await fetch("/sessions", {
              method: "POST",
              headers: {
                "content-type": `multipart/form-data; boundary=${formBoundary}`,
              },
              body: multipartBody,
            }).then(
              async (response) => ({
                status: response.status,
                text: await response.text(),
              }),
              (error: Error) => ({ error: error.name }),
            );
            return { queryResult, formResult };
          },
          {
            query: `/lookup?number=${PLACEHOLDER.number}`,
            multipartBody: multipart,
            formBoundary: boundary,
          },
        );
        expect(outcome.queryResult).toEqual({ status: 201 });
        expect(outcome.formResult).toEqual({ status: 201, text: "ok" });
        expect(
          hits.filter((hit) => hit.body.includes(PLACEHOLDER.number)),
        ).toEqual([]);
        expect(hits.map((hit) => hit.path)).not.toContain(
          `/lookup?number=${PLACEHOLDER.number}`,
        );
        expect(calls).toHaveLength(2);
        expect(
          calls.some((call) => call.request.url.includes(PLACEHOLDER.number)),
        ).toBe(true);
        expect(
          calls.some((call) =>
            call.request.body.includes("4242 4242 4242 4242"),
          ),
        ).toBe(true);
        expect(events.filter((event) => event.type === "paused")).toHaveLength(
          2,
        );
        expect(events.some((event) => event.type === "failed")).toBe(false);
      } finally {
        await page.close().catch(() => {});
        await handle.detach();
        void browser;
      }
    }, 60_000);

    it("relays a card POST with three 3 KB analytics cookies while preserving its session", async () => {
      const calls: RelayRequest[] = [];
      const events: InterceptorEvent[] = [];
      const handle = await attachInterceptor(cdpUrl, {
        relay: stubPaymentRelay(async (request) => {
          calls.push(request);
          return {
            outcome: "relayed",
            response: {
              status: 200,
              headers: { "content-type": "application/json" },
              body: '{"id":"relayed"}',
            },
          };
        }),
        placeholder: PLACEHOLDER,
        timeoutMs: 5_000,
      });
      handle.on((event) => events.push(event));
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      const context = await browser.newContext();
      const page = await context.newPage();
      const origin = `http://127.0.0.1:${card.port}`;
      try {
        await context.addCookies([
          ...["_ga", "_fbp", "_hj"].map((name) => ({
            name,
            value: "x".repeat(3000),
            url: origin,
          })),
          { name: "session_id", value: "abc", url: origin },
        ]);
        await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
        const result = await page.evaluate(async (body) => {
          const response = await fetch("/sessions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          });
          return { status: response.status, text: await response.text() };
        }, CARD);
        expect(calls).toHaveLength(1);
        expect(result).toEqual({ status: 200, text: '{"id":"relayed"}' });
        expect(calls[0].request.headers.cookie).toBe("session_id=abc");
        expect(calls[0].request.headers.cookie).not.toMatch(/_ga|_fbp|_hj/);
        expect(events.some((event) => event.type === "failed")).toBe(false);
        expect(JSON.stringify(events)).not.toMatch(/session_id|_ga|_fbp|_hj/);
        expect(hits.filter((hit) => hit.path === "/sessions")).toEqual([]);
      } finally {
        await page.close();
        await context.close();
        await handle.detach();
      }
    }, 60_000);

    it("stores relayed Set-Cookie values and sends them on the next native and relayed request", async () => {
      const nativeCookies: { path?: string; cookie?: string }[] = [];
      const shop = await new Promise<{ server: http.Server; port: number }>(
        (resolve) => {
          const server = http.createServer((req, res) => {
            if (req.url === "/") {
              res.writeHead(200, { "content-type": "text/html" });
              res.end("<!doctype html><title>shop</title>");
              return;
            }
            nativeCookies.push({ path: req.url, cookie: req.headers.cookie });
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
          });
          server.listen(0, "localhost", () => {
            const address = server.address();
            resolve({
              server,
              port: typeof address === "object" && address ? address.port : 0,
            });
          });
        },
      );
      const calls: RelayRequest[] = [];
      const events: InterceptorEvent[] = [];
      const handle = await attachInterceptor(cdpUrl, {
        relay: stubPaymentRelay(async (request) => {
          calls.push(request);
          return {
            outcome: "relayed",
            response: {
              status: 200,
              headers: { "content-type": "application/json" },
              ...(calls.length === 1
                ? { setCookies: ["a=1; Path=/", "b=2; Path=/"] }
                : {}),
              body: '{"id":"relayed"}',
            },
          };
        }),
        placeholder: PLACEHOLDER,
        timeoutMs: 5_000,
      });
      handle.on((event) => events.push(event));
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      const context = browser.contexts()[0];
      const page = await context.newPage();
      const shopOrigin = `http://localhost:${shop.port}`;
      try {
        await page.goto(`${shopOrigin}/`, { waitUntil: "domcontentloaded" });
        const texts = await page.evaluate(
          async (bodies) => {
            const post = (body: string) =>
              fetch("/pay", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body,
              }).then((response) => response.text());
            const first = await post(bodies.first);
            const native = await fetch("/next").then((response) =>
              response.text(),
            );
            const second = await post(bodies.second);
            return [first, native, second];
          },
          { first: CARD, second: MISMATCH },
        );
        expect(texts).toEqual(['{"id":"relayed"}', "{}", '{"id":"relayed"}']);
        const jar = await context.cookies(shopOrigin);
        expect(
          jar
            .map(({ name, value }) => `${name}=${value}`)
            .sort((left, right) => left.localeCompare(right)),
        ).toEqual(["a=1", "b=2"]);
        expect(
          nativeCookies.filter(({ path }) => path !== "/favicon.ico"),
        ).toEqual([{ path: "/next", cookie: "a=1; b=2" }]);
        expect(calls).toHaveLength(2);
        expect(calls[0].request.headers).not.toHaveProperty("cookie");
        expect(calls[1].request.headers.cookie).toBe("a=1; b=2");
        expect(events.filter((event) => event.type === "relayed")).toHaveLength(
          2,
        );
        expect(JSON.stringify(events)).not.toMatch(/a=1|b=2/);
      } finally {
        await page.close().catch(() => {});
        await context.clearCookies();
        await handle.detach();
        // Chrome can hold a preconnected socket that never sends a request; close() would wait
        // for Node's 60s headers timeout on it.
        shop.server.closeAllConnections();
        await new Promise((resolve) => shop.server.close(resolve));
      }
    }, 60_000);

    /**
     * A checkout page with three secured-field iframes on Adyen's own origin.
     * Each frame posts what adyen-web 6.48.1's SecuredField listener parses:
     * a JSON string `{ action: "encryption", fieldType, numKey,
     * [fieldType]: [{ type, encryptedFieldName, blob }] }`. The expiry-date
     * frame carries month and year in one message, as handleEncryption reads.
     */
    function adyenCheckout() {
      const placeholderBlobs = {
        encryptedCardNumber:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.placeholder-number.aXY.Y2lwaGVy.dGFn",
        encryptedExpiryMonth:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.placeholder-month.aXY.Y2lwaGVy.dGFn",
        encryptedExpiryYear:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.placeholder-year.aXY.Y2lwaGVy.dGFn",
        encryptedSecurityCode:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.placeholder-cvc.aXY.Y2lwaGVy.dGFn",
      };
      const messages = [
        {
          action: "encryption",
          fieldType: "encryptedCardNumber",
          numKey: 1001,
          endDigits: "1111",
          encryptedCardNumber: [
            {
              type: "number",
              encryptedFieldName: "encryptedCardNumber",
              blob: placeholderBlobs.encryptedCardNumber,
            },
          ],
        },
        {
          action: "encryption",
          fieldType: "encryptedExpiryDate",
          numKey: 1002,
          encryptedExpiryDate: [
            {
              type: "month",
              encryptedFieldName: "encryptedExpiryMonth",
              blob: placeholderBlobs.encryptedExpiryMonth,
            },
            {
              type: "year",
              encryptedFieldName: "encryptedExpiryYear",
              blob: placeholderBlobs.encryptedExpiryYear,
            },
          ],
        },
        {
          action: "encryption",
          fieldType: "encryptedSecurityCode",
          numKey: 1003,
          encryptedSecurityCode: [
            {
              type: "cvc",
              encryptedFieldName: "encryptedSecurityCode",
              blob: placeholderBlobs.encryptedSecurityCode,
            },
          ],
        },
      ];
      const frameBase =
        "https://checkoutshopper-test.adyen.com/checkoutshopper/securedfields/test_INTEGRATIONKEY1/6.48.1/securedFields.html";
      const frames = messages
        .map(
          (message, index) =>
            `<iframe src="${frameBase}?type=card&d=${message.fieldType}&i=${index}"></iframe>`,
        )
        .join("");
      // The page counts what it received; a forged event with Adyen's origin
      // and a direct call to the binding must not count as observed.
      const page = `<!doctype html><title>adyen shop</title><pre id="clientKey">test_PLANTEDKEY9</pre><div data-client-key="test_PLANTEDKEY9"></div><script>
window.received = 0;
window.bindingVisible = typeof window.__sapiomAdyenBlob;
addEventListener("message", (event) => {
  if (event.origin === "https://checkoutshopper-test.adyen.com") window.received += 1;
});
</script>${frames}`;
      const order = {
        amount: { currency: "EUR", value: 1000 },
        reference: "order-ü-1",
        paymentMethod: {
          type: "scheme",
          holderName: "J. Smith",
          ...placeholderBlobs,
        },
      };
      return { placeholderBlobs, messages, page, order };
    }

    const sha256 = (value: string) =>
      createHash("sha256").update(value, "utf8").digest("hex");

    async function runAdyenCheckout(options: {
      postBlobs: boolean;
      overrideJsonParse?: boolean;
      alreadyLoadedCheckoutIframe?: boolean;
      /** The relayed payment's answer; Authorised unless given. */
      payAnswer?: string;
      /** A merchant details call the page POSTs after the payment. */
      details?: {
        path: string;
        body: string;
        answers: Record<string, ServerAnswer>;
      };
    }) {
      const checkout = adyenCheckout();
      const shop = await startServer(
        hits,
        checkout.page,
        "localhost",
        options.details?.answers,
      );
      const relayCalls: RelayRequest[] = [];
      const resultCalls: AdyenResultRequest[] = [];
      const answer =
        options.payAnswer ??
        JSON.stringify({
          resultCode: "Authorised",
          pspReference: "PSP-INTEGRATION",
        });
      const attach = () =>
        attachInterceptor(cdpUrl, {
          relay: {
            relay: async (request) => {
              relayCalls.push(request);
              return {
                outcome: "relayed",
                response: {
                  status: 200,
                  headers: { "content-type": "application/json" },
                  body: answer,
                },
              };
            },
            adyenResult: async (request) => {
              resultCalls.push(request);
              return { outcome: "completed", resultCode: request.resultCode };
            },
          },
          placeholder: PLACEHOLDER,
        });
      const events: InterceptorEvent[] = [];
      let handle: Awaited<ReturnType<typeof attachInterceptor>> | undefined;
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      let page: import("playwright").Page | undefined;
      try {
        if (!options.alreadyLoadedCheckoutIframe) {
          handle = await attach();
          handle.on((event) => events.push(event));
        }
        const context = browser.contexts()[0];
        page = await context.newPage();
        await page.route(
          "https://checkoutshopper-test.adyen.com/**",
          (route) => {
            const url = new URL(route.request().url());
            const index = Number(url.searchParams.get("i"));
            if (!url.pathname.endsWith("/securedFields.html")) {
              return route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*" },
                body: "{}",
              });
            }
            const message = JSON.stringify(checkout.messages[index]);
            const post =
              options.postBlobs &&
              !options.overrideJsonParse &&
              !options.alreadyLoadedCheckoutIframe
                ? `parent.postMessage(${JSON.stringify(message)}, "*");`
                : "";
            return route.fulfill({
              status: 200,
              headers: { "content-type": "text/html" },
              body: `<!doctype html><input><script>${post}</script>`,
            });
          },
        );
        const origin = `http://localhost:${shop.port}`;
        if (options.alreadyLoadedCheckoutIframe) {
          await page.route(`${origin}/`, (route) =>
            route.fulfill({
              contentType: "text/html",
              body: '<!doctype html><title>merchant</title><iframe src="/frame.html"></iframe>',
            }),
          );
        }
        await page.goto(`${origin}/`, { waitUntil: "load" });
        const checkoutPage = options.alreadyLoadedCheckoutIframe
          ? page.frame({ url: `${origin}/frame.html` })!
          : page;
        if (options.alreadyLoadedCheckoutIframe) {
          expect(await page.evaluate("document.readyState")).toBe("complete");
          expect(await checkoutPage.evaluate("document.readyState")).toBe(
            "complete",
          );
          expect(await checkoutPage.evaluate("location.origin")).toBe(origin);
          expect(await checkoutPage.evaluate("window.received")).toBe(0);
          handle = await attach();
          handle.on((event) => events.push(event));
        }
        if (options.overrideJsonParse) {
          // Merchant replaces the parser after load, before the secured
          // fields emit ciphertext. Only the page's parser is changed.
          await checkoutPage.evaluate(() => {
            JSON.parse = () => ({
              action: "encryption",
              fieldType: "encryptedCardNumber",
              encryptedCardNumber: [
                {
                  encryptedFieldName: "encryptedCardNumber",
                  blob: "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PAGE_SELECTED.aXY.Y2lwaGVy.dGFn",
                },
              ],
            });
          });
        }
        if (
          options.postBlobs &&
          (options.overrideJsonParse || options.alreadyLoadedCheckoutIframe)
        ) {
          for (const frame of page.frames()) {
            const url = new URL(frame.url());
            if (url.hostname !== "checkoutshopper-test.adyen.com") continue;
            const index = Number(url.searchParams.get("i"));
            await frame.evaluate(
              `parent.postMessage(${JSON.stringify(JSON.stringify(checkout.messages[index]))}, "*")`,
            );
          }
        }
        if (options.postBlobs) {
          await checkoutPage.waitForFunction("window.received === 3");
        }
        // A page script forging Adyen's message or calling the binding
        // directly must not be taken as an observed blob.
        const forged = JSON.stringify({
          action: "encryption",
          fieldType: "encryptedSecurityCode",
          numKey: 1003,
          encryptedSecurityCode: [
            {
              type: "cvc",
              encryptedFieldName: "encryptedSecurityCode",
              blob: "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.forged.aXY.Y2lwaGVy.dGFn",
            },
          ],
        });
        const pageView: unknown = await checkoutPage.evaluate(`(() => {
          window.dispatchEvent(new MessageEvent("message", {
            data: ${JSON.stringify(forged)},
            origin: "https://checkoutshopper-test.adyen.com",
          }));
          return {
            bindingVisible: window.bindingVisible,
            bindingNow: typeof window.__sapiomAdyenBlob,
          };
        })()`);
        expect(pageView).toStrictEqual({
          bindingVisible: "undefined",
          bindingNow: "undefined",
        });
        expect(
          await checkoutPage.evaluate(async () => {
            const res = await fetch(
              "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/clientKeys/test_INTEGRATIONKEY1",
            );
            return res.status;
          }),
        ).toBe(200);
        const seen = await checkoutPage.evaluate(async (body) => {
          try {
            const res = await fetch("/api/payments", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body,
            });
            return { status: res.status, text: await res.text() };
          } catch {
            return "network error";
          }
        }, JSON.stringify(checkout.order));
        const details = options.details;
        if (!details) {
          return { checkout, origin, seen, answer, relayCalls, events };
        }
        const detailsSeen = await checkoutPage.evaluate(
          async ({ path, body }) => {
            const res = await fetch(path, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body,
            });
            return { status: res.status, url: res.url, text: await res.text() };
          },
          { path: details.path, body: details.body },
        );
        // The page gets the answer before the result is reported.
        const deadline = Date.now() + 3_000;
        while (
          !events.some((event) => event.type === "adyen_result") &&
          Date.now() < deadline
        ) {
          await page.waitForTimeout(25);
        }
        return {
          checkout,
          origin,
          seen,
          answer,
          relayCalls,
          events,
          detailsSeen,
          resultCalls,
        };
      } finally {
        await page?.close().catch(() => {});
        await handle?.detach();
        shop.server.closeAllConnections();
        await new Promise((resolve) => shop.server.close(resolve));
      }
    }

    it("relays an Adyen payment as adyen-checkout with the client key from Adyen's own request, not the DOM, and the hashes of the blobs the secured-field frames posted", async () => {
      const { checkout, origin, seen, answer, relayCalls, events } =
        await runAdyenCheckout({ postBlobs: true });

      expect(seen).toStrictEqual({ status: 200, text: answer });
      expect(hits.find((item) => item.path === "/api/payments")).toBe(
        undefined,
      );
      expect(relayCalls).toHaveLength(1);
      expect(relayCalls[0]).toMatchObject({
        injectionRef: PLACEHOLDER.injectionRef,
        profileId: "adyen-checkout",
        pageOrigin: origin,
        request: {
          method: "POST",
          url: `${origin}/api/payments`,
          body: JSON.stringify(checkout.order),
        },
      });
      const blobs = checkout.placeholderBlobs;
      expect(relayCalls[0]?.adyen).toStrictEqual({
        clientKey: "test_INTEGRATIONKEY1",
        placeholderBlobHashes: {
          encryptedCardNumber: sha256(blobs.encryptedCardNumber),
          encryptedExpiryMonth: sha256(blobs.encryptedExpiryMonth),
          encryptedExpiryYear: sha256(blobs.encryptedExpiryYear),
          encryptedSecurityCode: sha256(blobs.encryptedSecurityCode),
        },
      });
      expect(relayCalls[0]?.request.headers.origin).toBe(origin);
      expect(events.map((event) => event.type)).toEqual(["paused", "relayed"]);
      expect(JSON.stringify(relayCalls)).not.toContain("PLANTEDKEY");
      const eventText = JSON.stringify(events);
      for (const [, blob] of Object.entries(blobs)) {
        expect(eventText).not.toContain(blob);
        expect(eventText).not.toContain(sha256(blob));
      }
    }, 60_000);

    it.each([307, 308])(
      "reports only the final answer of a merchant details POST %i-redirected by real Chromium",
      async (status) => {
        const detailsBody = JSON.stringify({
          details: { threeDSResult: "eyJ.3ds-result" },
        });
        // Not a details path by itself: only Chromium's redirect link binds it.
        const redirected = "/api/payments/details/redirected";
        const final = JSON.stringify({
          resultCode: "Authorised",
          pspReference: "PSPREDIRECTED1",
        });
        const {
          origin,
          seen,
          answer,
          detailsSeen,
          relayCalls,
          resultCalls,
          events,
        } = await runAdyenCheckout({
          postBlobs: true,
          payAnswer: JSON.stringify({
            resultCode: "ChallengeShopper",
            action: { type: "threeDS2", token: "tok" },
          }),
          details: {
            path: "/api/payments/details",
            body: detailsBody,
            answers: {
              // A final code on the redirect itself must not be reported.
              "/api/payments/details": {
                status,
                headers: {
                  location: redirected,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ resultCode: "Refused" }),
              },
              [redirected]: {
                status: 200,
                headers: { "content-type": "application/json" },
                body: final,
              },
            },
          },
        });

        expect(seen).toStrictEqual({ status: 200, text: answer });
        expect(detailsSeen).toStrictEqual({
          status: 200,
          url: `${origin}${redirected}`,
          text: final,
        });
        expect(
          hits.filter((hit) => hit.path.startsWith("/api/payments/details")),
        ).toStrictEqual([
          { path: "/api/payments/details", body: detailsBody },
          { path: redirected, body: detailsBody },
        ]);
        expect(relayCalls).toHaveLength(1);
        expect(resultCalls).toStrictEqual([
          {
            injectionRef: PLACEHOLDER.injectionRef,
            resultCode: "Authorised",
            pspReference: "PSPREDIRECTED1",
          },
        ]);
        expect(
          events.filter((event) => event.type === "adyen_result"),
        ).toStrictEqual([
          {
            type: "adyen_result",
            url: origin,
            resultCode: "Authorised",
            status: 200,
            reported: true,
          },
        ]);
      },
      60_000,
    );

    it("observes all four Adyen hashes in a same-origin checkout iframe already loaded before attachInterceptor", async () => {
      const { checkout, seen, answer, relayCalls } = await runAdyenCheckout({
        postBlobs: true,
        alreadyLoadedCheckoutIframe: true,
      });

      expect(seen).toStrictEqual({ status: 200, text: answer });
      expect(
        hits.find((item) => item.path === "/api/payments"),
      ).toBeUndefined();
      expect(relayCalls).toHaveLength(1);
      expect(relayCalls[0]?.adyen?.placeholderBlobHashes).toStrictEqual({
        encryptedCardNumber: sha256(
          checkout.placeholderBlobs.encryptedCardNumber,
        ),
        encryptedExpiryMonth: sha256(
          checkout.placeholderBlobs.encryptedExpiryMonth,
        ),
        encryptedExpiryYear: sha256(
          checkout.placeholderBlobs.encryptedExpiryYear,
        ),
        encryptedSecurityCode: sha256(
          checkout.placeholderBlobs.encryptedSecurityCode,
        ),
      });
    }, 60_000);

    it("keeps the secured-field hashes when the page replaces JSON.parse after load", async () => {
      const { checkout, seen, answer, relayCalls } = await runAdyenCheckout({
        postBlobs: true,
        overrideJsonParse: true,
      });

      expect(seen).toStrictEqual({ status: 200, text: answer });
      expect(relayCalls).toHaveLength(1);
      expect(relayCalls[0]?.adyen?.placeholderBlobHashes).toEqual(
        Object.fromEntries(
          Object.entries(checkout.placeholderBlobs).map(([field, blob]) => [
            field,
            sha256(blob),
          ]),
        ),
      );
    }, 60_000);

    it("fails an Adyen payment in the browser, without asking the relay, when no secured-field frame posted its blobs", async () => {
      const { seen, relayCalls, events } = await runAdyenCheckout({
        postBlobs: false,
      });

      expect(seen).toBe("network error");
      expect(relayCalls).toHaveLength(0);
      expect(hits.find((item) => item.path === "/api/payments")).toBe(
        undefined,
      );
      expect(events).toContainEqual({
        type: "failed",
        url: expect.stringMatching(/^http:\/\/localhost:\d+$/),
        reason: "adyen_placeholder_unobserved",
      });
    }, 60_000);

    // A page loaded before attachInterceptor tries to take the blob binding,
    // either through an accessor on its global or by polling for it.
    const BINDING_TRAPS = {
      setter: `Object.defineProperty(window, "__sapiomAdyenBlob", {
        configurable: true,
        set(value) { window.stolen = value; },
        get() { return undefined; },
      });`,
      poll: `const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        if (typeof window.__sapiomAdyenBlob === "function") {
          window.stolen = window.__sapiomAdyenBlob;
          return;
        }
        channel.port2.postMessage(0);
      };
      channel.port2.postMessage(0);`,
    };

    it.each(Object.keys(BINDING_TRAPS) as (keyof typeof BINDING_TRAPS)[])(
      "does not relay blobs a page script sends through the binding when attached after load (%s)",
      async (trap) => {
        const shop = await startServer(
          hits,
          `<!doctype html><title>merchant</title><script>window.stolen = null; ${BINDING_TRAPS[trap]}</script>`,
          "localhost",
        );
        const relayCalls: RelayRequest[] = [];
        const events: InterceptorEvent[] = [];
        let handle: Awaited<ReturnType<typeof attachInterceptor>> | undefined;
        const { chromium } = await import("playwright");
        const browser = await chromium.connectOverCDP(cdpUrl);
        let page: import("playwright").Page | undefined;
        try {
          page = await browser.contexts()[0].newPage();
          await page.route(
            "https://checkoutshopper-test.adyen.com/**",
            (route) =>
              route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*" },
                body: "{}",
              }),
          );
          await page.goto(`http://localhost:${shop.port}/`, {
            waitUntil: "load",
          });
          handle = await attachInterceptor(cdpUrl, {
            placeholder: PLACEHOLDER,
            relay: {
              relay: async (request) => {
                relayCalls.push(request);
                return {
                  outcome: "relayed",
                  response: {
                    status: 200,
                    headers: { "content-type": "application/json" },
                    body: '{"resultCode":"Authorised"}',
                  },
                };
              },
            },
          });
          handle.on((event) => events.push(event));
          const stolen = await page
            .waitForFunction("typeof window.stolen === 'function'", undefined, {
              timeout: 2_000,
            })
            .then(() => true)
            .catch(() => false);
          const forged = Object.fromEntries(
            [
              "encryptedCardNumber",
              "encryptedExpiryMonth",
              "encryptedExpiryYear",
              "encryptedSecurityCode",
            ].map((field) => [
              field,
              `eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PAGE_FORGED_${field}.a.b.c`,
            ]),
          );
          const seen = await page.evaluate(async (blobs) => {
            const page = globalThis as unknown as {
              stolen?: (payload: string) => void;
            };
            for (const [field, blob] of Object.entries(blobs)) {
              page.stolen?.(JSON.stringify({ field, blob }));
            }
            await fetch(
              "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/clientKeys/test_INTEGRATIONKEY1",
            );
            try {
              const res = await fetch("/api/payments", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ paymentMethod: blobs }),
              });
              return { status: res.status, text: await res.text() };
            } catch {
              return "network error";
            }
          }, forged);
          process.stdout.write(
            `binding trap ${trap}: stolen=${stolen} pageSaw=${JSON.stringify(seen)} relayCalls=${relayCalls.length} events=${JSON.stringify(events.map((event) => (event.type === "failed" ? `failed:${event.reason}` : event.type)))}\n`,
          );

          expect(relayCalls).toHaveLength(0);
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "failed",
              reason: "adyen_placeholder_unobserved",
            }),
          );
          expect(seen).toBe("network error");
          expect(stolen).toBe(false);
        } finally {
          await page?.close().catch(() => {});
          await handle?.detach();
          shop.server.closeAllConnections();
          await new Promise((resolve) => shop.server.close(resolve));
        }
      },
      60_000,
    );

    // Chrome resolves every `*.localhost` name to loopback. Hosts under one
    // registrable name share a CDP target, so the frame is not among the
    // attached ones; `127.0.0.1` gets its own.
    it.each([
      ["in its own target", "127.0.0.1", ["www.shop.localhost", "127.0.0.1"]],
      [
        "sharing the page's target",
        "pay.shop.localhost",
        ["www.shop.localhost"],
      ],
    ])(
      "reports a placeholder typed into a card iframe %s when no request carried it",
      async (_name, frameHost, frameHosts) => {
        const script = {
          status: 200,
          headers: { "content-type": "text/javascript" },
          body: "",
        };
        const pay = await startServer(
          hits,
          '<!doctype html><title>card</title><input id="number"><script src="/sdk.js?key=k"></script>',
          "127.0.0.1",
          { "/sdk.js": script },
        );
        const shop = await startServer(
          hits,
          `<!doctype html><title>merchant</title><script src="/app.js"></script><iframe src="http://${frameHost}:${pay.port}/frame.html?session=s"></iframe>`,
          "127.0.0.1",
          { "/app.js": script },
        );
        const reports: HandoverReport[] = [];
        const events: InterceptorEvent[] = [];
        const handle = await attachInterceptor(cdpUrl, {
          relay: {
            relay: async () => {
              throw new Error("relay must not be called");
            },
            handoverReport: async (report) => {
              reports.push(report);
              return { recorded: true };
            },
          },
          placeholder: PLACEHOLDER,
        });
        handle.on((event) => events.push(event));
        const { chromium } = await import("playwright");
        const browser = await chromium.connectOverCDP(cdpUrl);
        let page: import("playwright").Page | undefined;
        try {
          page = await browser.contexts()[0].newPage();
          await page.goto(`http://www.shop.localhost:${shop.port}/`, {
            waitUntil: "load",
          });
          const field = page.frameLocator("iframe").locator("#number");
          await field.pressSequentially("4111 1111 1111 1111");
          await field.fill("");
          await field.pressSequentially("4242 4242 4242 4242");
          // A checkout that fails often leaves the page before detach().
          await page.goto("about:blank");
          await handle.detach();

          expect(reports).toHaveLength(1);
          expect({
            ...reports[0],
            scriptHosts: [...reports[0]!.scriptHosts].sort(),
          }).toStrictEqual({
            injectionRef: PLACEHOLDER.injectionRef,
            reason: "placeholder_not_sent",
            typedFrameHost: frameHost,
            frameHosts,
            scriptHosts: [frameHost, "www.shop.localhost"].sort(),
            sdkVersion: nodeRequire("../package.json").version,
          });
          expect(events).toStrictEqual([
            {
              type: "not_sent",
              url: `http://${frameHost}:${pay.port}`,
              reported: true,
            },
          ]);
        } finally {
          await page?.close().catch(() => {});
          await handle.detach();
          for (const { server } of [pay, shop]) {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
          }
        }
      },
      60_000,
    );

    it("refuses a real Playwright browser and page, which have no wsEndpoint()", async () => {
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(cdpUrl);
      const page = await browser.contexts()[0].newPage();
      try {
        for (const target of [browser, page]) {
          await expect(
            attachInterceptor(target as unknown as InterceptorTarget, {
              relay: stubPaymentRelay(async () => {
                throw new Error("relay must not be called");
              }),
              placeholder: PLACEHOLDER,
            }),
          ).rejects.toThrow(
            "Playwright browsers and pages do not expose wsEndpoint()",
          );
        }
      } finally {
        await page.close().catch(() => {});
      }
    });

    it("attaches through the browser's http:// discovery URL, as connectOverCDP does", async () => {
      const discoveryUrl = `http://${new URL(cdpUrl).host}`;
      const handle = await attachInterceptor(discoveryUrl, {
        relay: stubPaymentRelay(async () => {
          throw new Error("relay must not be called");
        }),
        placeholder: PLACEHOLDER,
      });
      await handle.detach();
    });
  },
);
