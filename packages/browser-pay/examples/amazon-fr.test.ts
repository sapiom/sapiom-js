/// <reference lib="dom" />
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, Script } from "node:vm";
import { chromium, type Browser } from "playwright";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import {
  assertBeforeSubmit,
  ElementNotFoundError,
  SubmitMismatchError,
} from "../src/index.js";
import { placeOrderOnce } from "./place-order-once.js";

const executablePath = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((candidate): candidate is string =>
  Boolean(candidate && existsSync(candidate)),
);
const origin = "http://127.0.0.1:19574";
const reference = "123-1234567-1234567";
type ChallengeEvent = {
  type: "challenge" | "challenge_ended" | "challenge_timeout";
  pageId?: string;
};

(executablePath ? describe : describe.skip)("Amazon recipe safety", () => {
  let browser: Browser;
  let compiled: string;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, headless: true });
    const source = (await readFile(join(__dirname, "amazon-fr.ts"), "utf8"))
      .replace(
        'origin: "https://www.amazon.fr"',
        `origin: ${JSON.stringify(origin)}`,
      )
      .replace(
        'ordersUrl: "https://www.amazon.fr/gp/css/your-orders/orders?language=en_GB"',
        `ordersUrl: ${JSON.stringify(origin + "/orders")}`,
      )
      .replace(
        "await checkHuman(page);\n    await click(page, page.locator(AMAZON_FR.selectors.checkout)",
        "await globalThis.__afterSubscribe();\n    await checkHuman(page);\n    await click(page, page.locator(AMAZON_FR.selectors.checkout)",
      )
      .replace("main().catch(", "globalThis.__completion = main().catch(");
    expect(source).toContain("await globalThis.__afterSubscribe()");
    compiled = transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    }).outputText;
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run({
    events = [],
    later = [],
    warning,
  }: {
    events?: ChallengeEvent[];
    later?: ChallengeEvent[];
    warning?: string;
  } = {}) {
    const context = await browser.newContext();
    const journalDir = await mkdtemp(join(tmpdir(), "amazon-recipe-test-"));
    const counts = { checkout: 0, submits: 0, history: 0, approvals: 0 };
    const stdout: string[] = [],
      stderr: string[] = [];
    let blocked: typeof counts | undefined;
    let listener: (event: ChallengeEvent) => void;
    const page = await context.newPage();
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        await route.abort();
        return;
      }
      let body = "";
      switch (url.pathname) {
        case "/cart":
          body =
            '<form action="/review"><input name="proceedToRetailCheckout" type="submit"></form>';
          break;
        case "/review":
          counts.checkout++;
          body =
            '<div id="order-summary"><span class="grand-total-price">13,59 €</span></div><div id="payment-information">Visa •••• 4242</div><form action="/thankyou" method="POST"><input id="placeOrder" type="submit"></form>';
          break;
        case "/thankyou":
          counts.submits++;
          body = `<h1>Thank you for your order</h1><p>${reference}</p>`;
          break;
        case "/orders":
          counts.history++;
          body = '<div id="yourOrders">No orders</div>';
          break;
      }
      await route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    await page.goto(origin + "/cart");
    const proto = Object.getPrototypeOf(page.locator("body"));
    const evaluateAll = proto.evaluateAll;
    let bodyReads = 0,
      inserted = false;
    const spy = jest
      .spyOn(proto, "evaluateAll")
      .mockImplementation(async function (this: any, ...args: any[]) {
        const result = await evaluateAll.apply(this, args);
        // Schedule the warning after the first outcome wording read, before
        // confirmation/reference acceptance. All DOM reads remain real.
        if (
          warning &&
          page.url().endsWith("/thankyou") &&
          Array.isArray(result) &&
          result.length === 1 &&
          Object.prototype.hasOwnProperty.call(result[0], "humanControls") &&
          ++bodyReads === 2
        ) {
          await page.evaluate((text) => {
            const node = document.createElement("div");
            node.textContent = text;
            document.body.append(node);
          }, warning);
          inserted = true;
        }
        return result;
      });
    const sandbox = {
      exports: {},
      console,
      URL,
      setTimeout,
      clearTimeout,
      __afterSubscribe: () => {
        events.forEach((event) => listener(event));
        if (later.length)
          setTimeout(() => {
            blocked = { ...counts };
            later.forEach((event) => listener(event));
          }, 300);
      },
      process: {
        env: {
          SAPIOM_API_KEY: "fixture-only",
          TRANSACTION_ID: "fixture",
          INJECTION_REF: "fixture-only",
          PLACEHOLDER_NUMBER: "4242424242424242",
          APPROVED_TOTAL: "13.59",
          APPROVED_CURRENCY: "EUR",
          PLACE_ORDER: "1",
          JOURNAL_DIR: journalDir,
        },
        stdout: { write: (text: string) => stdout.push(text) },
        stderr: { write: (text: string) => stderr.push(text) },
        exitCode: 0,
      },
      require: (id: string) => {
        if (id === "playwright")
          return {
            chromium: {
              connectOverCDP: async () => ({
                contexts: () => [context],
                close: async () => {},
              }),
            },
          };
        if (id === "../src/index.js")
          return {
            assertBeforeSubmit: (
              ...args: Parameters<typeof assertBeforeSubmit>
            ) => {
              counts.approvals++;
              return assertBeforeSubmit(...args);
            },
            ElementNotFoundError,
            SubmitMismatchError,
            findInFrames: async () => {
              throw new ElementNotFoundError("button", "fixture");
            },
            httpPaymentRelay: () => ({}),
            attachInterceptor: async () => ({
              on: (callback: typeof listener) => {
                listener = callback;
              },
              detach: async () => {},
            }),
          };
        if (id === "./place-order-once.js") return { placeOrderOnce };
        return require(id);
      },
      __completion: undefined as Promise<void> | undefined,
    };
    try {
      new Script(compiled).runInContext(createContext(sandbox));
      await sandbox.__completion;
      const files = (await readdir(journalDir)).filter((name) =>
        name.endsWith(".json"),
      );
      const journal = files.length
        ? JSON.parse(await readFile(join(journalDir, files[0]), "utf8"))
        : null;
      return {
        counts,
        blocked,
        inserted,
        journal,
        result: stdout.length ? JSON.parse(stdout.join("")) : null,
        stderr: stderr.join(""),
      };
    } finally {
      spy.mockRestore();
      await context.close();
      await rm(journalDir, { recursive: true, force: true });
    }
  }

  test("ending one owner cannot clear another; remaining timeout is terminal", async () => {
    const result = await run({
      events: [
        { type: "challenge", pageId: "bank1" },
        { type: "challenge", pageId: "bank2" },
        { type: "challenge_ended", pageId: "bank2" },
      ],
      later: [
        { type: "challenge_timeout", pageId: "bank1" },
        { type: "challenge_ended", pageId: "bank1" },
      ],
    });
    expect(result.blocked).toEqual({
      checkout: 0,
      submits: 0,
      history: 0,
      approvals: 0,
    });
    expect(result.counts).toEqual(result.blocked);
    expect(result.journal).toBeNull();
    expect(result.stderr).toContain("timed out");
  });

  test("all owners must complete before checkout resumes once", async () => {
    const result = await run({
      events: [
        { type: "challenge", pageId: "bank1" },
        { type: "challenge", pageId: "bank2" },
        { type: "challenge_ended", pageId: "bank2" },
      ],
      later: [{ type: "challenge_ended", pageId: "bank1" }],
    });
    expect(result.blocked?.checkout).toBe(0);
    expect(result.counts.submits).toBe(1);
    expect(result.result).toEqual({ kind: "placed", orderRef: reference });
  });

  test("missing pageId shares one unknown owner, distinct from known owners", async () => {
    const result = await run({
      events: [
        { type: "challenge" },
        { type: "challenge" },
        { type: "challenge", pageId: "bank" },
        { type: "challenge_ended" },
      ],
      later: [{ type: "challenge_timeout", pageId: "bank" }],
    });
    expect(result.counts.checkout).toBe(0);
    expect(result.journal).toBeNull();
    expect(result.stderr).toContain("timed out");
  });

  test("a challenge added while waiting can time out before the first owner", async () => {
    const result = await run({
      events: [{ type: "challenge", pageId: "bank1" }],
      later: [
        { type: "challenge", pageId: "bank2" },
        { type: "challenge_timeout", pageId: "bank2" },
      ],
    });
    expect(result.counts).toEqual({
      checkout: 0,
      submits: 0,
      history: 0,
      approvals: 0,
    });
    expect(result.journal).toBeNull();
    expect(result.stderr).toContain("timed out");
  });

  test.each([
    "Order pending payment verification",
    "Commande en attente de vérification du paiement",
  ])("late warning stops for buyer: %s", async (warning) => {
    const result = await run({ warning });
    expect(result.inserted).toBe(true);
    expect(result.counts.submits).toBe(1);
    expect(result.counts.history).toBe(1);
    expect(result.journal.status).toBe("ambiguous");
    expect(result.result).toEqual({
      kind: "stopped_for_human",
      reason: "ambiguous",
      orders: [],
    });
  });
});
