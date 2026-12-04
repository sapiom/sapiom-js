import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADYEN_BLOB_BINDING,
  ADYEN_WATCH_WORLD,
  adyenBlobWatchScript,
} from "./adyen-blobs";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";
import {
  NO_REPLY,
  startCdpStub,
  waitFor,
  type CdpReply,
  type CdpStub,
} from "../test/cdp-stub";

const NUMBER = "4242424242424242";
const FORMS = [
  NUMBER,
  "4242 4242 4242 4242",
  "4242-4242-4242-4242",
  "4242+4242+4242+4242",
  "4242%204242%204242%204242",
  "4242%2D4242%2D4242%2D4242",
  "4242\\u00204242\\u00204242\\u00204242",
  Array.from(NUMBER, (digit) => `\\u003${digit}`).join(""),
];
const HTML = `<h1>Toutes nos excuses</h1><a href="/ref=cs_503">Home</a><!-- automated access -->${FORMS.join(" | ")} | 5555555555554444 | 123456789012345678901234`;

describe("opt-in diagnostics", () => {
  let root: string;
  let dir: string;
  let stub: CdpStub;
  let handle: InterceptorHandle | undefined;
  let events: InterceptorEvent[];
  let warnings: unknown[][];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "browser-pay-diagnostics-"));
    dir = join(root, "evidence");
    events = [];
    warnings = [];
  });

  afterEach(async () => {
    await handle?.detach();
    handle = undefined;
    await stub?.close();
    await rm(root, { recursive: true, force: true });
  });

  async function attach(diagnostics = true, reply: CdpReply = () => undefined) {
    stub = await startCdpStub((command) => {
      const custom = reply(command);
      if (custom !== undefined) return custom;
      if (command.method === "Browser.getVersion")
        return { product: "Chrome/130", userAgent: "Chrome/130" };
      if (command.method === "Page.getFrameTree")
        return { frameTree: { frame: { id: "main" } } };
      if (command.method === "Network.getResponseBody")
        return { body: HTML, base64Encoded: false };
      return undefined;
    });
    handle = await attachInterceptor(stub.url, {
      placeholder: { number: NUMBER, injectionRef: "inj_diagnostics" },
      relay: {
        async relay() {
          throw new Error("unexpected relay");
        },
      },
      logger: {
        warn(...args) {
          warnings.push(args);
        },
      },
      ...(diagnostics ? { diagnostics: { dir } } : {}),
    });
    handle.on((event) => events.push(event));
  }

  async function target(sessionId = "page", type = "page", parent?: string) {
    stub.emit({
      method: "Target.attachedToTarget",
      ...(parent ? { sessionId: parent } : {}),
      params: {
        sessionId,
        waitingForDebugger: true,
        targetInfo: {
          targetId: `target-${sessionId}`,
          type,
          url: "https://shop.example/checkout",
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (command) =>
            command.method === "Runtime.runIfWaitingForDebugger" &&
            command.sessionId === sessionId,
        ),
      "target resumed",
    );
  }

  function response(
    requestId = "document",
    frameId = "main",
    type = "Document",
    sessionId = "page",
  ) {
    stub.emit({
      method: "Network.responseReceived",
      sessionId,
      params: {
        requestId,
        frameId,
        type,
        response: {
          status: 200,
          url: "https://user:password@shop.example/place-order?token=secret#fragment",
          headers: { "set-cookie": "secret-cookie" },
        },
      },
    });
  }

  function complete(
    requestId = "document",
    sessionId = "page",
    failed = false,
  ) {
    stub.emit({
      method: failed ? "Network.loadingFailed" : "Network.loadingFinished",
      sessionId,
      params: { requestId },
    });
  }

  async function barrier() {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "page",
      params: {
        requestId: "barrier",
        request: { url: "https://shop.example/ok", method: "GET" },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (command) =>
            command.method === "Fetch.continueRequest" &&
            command.params.requestId === "barrier",
        ),
      "request continued",
    );
  }

  it("preserves origin/main commands and writes no evidence without diagnostics", async () => {
    await attach(false);
    await target();
    response();
    complete();
    await barrier();
    expect(
      stub.commands.filter((command) =>
        [
          "Page.getFrameTree",
          "Network.getResponseBody",
          "Browser.getVersion",
        ].includes(command.method),
      ),
    ).toEqual([]);
    const autoAttach = {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    };
    // origin/main's complete command sequence for this scripted attach.
    expect(stub.commands).toEqual([
      {
        method: "Target.setAutoAttach",
        params: {
          ...autoAttach,
          filter: [{ type: "page" }, { type: "iframe" }],
        },
      },
      { method: "Target.setDiscoverTargets", params: { discover: true } },
      { method: "Target.getTargets", params: {} },
      {
        method: "Target.setAutoAttach",
        params: { ...autoAttach, filter: [{ type: "iframe" }] },
        sessionId: "page",
      },
      { method: "Network.enable", params: {}, sessionId: "page" },
      {
        method: "Fetch.enable",
        params: { patterns: [{ urlPattern: "*", requestStage: "Request" }] },
        sessionId: "page",
      },
      { method: "Page.enable", params: {}, sessionId: "page" },
      { method: "Runtime.enable", params: {}, sessionId: "page" },
      {
        method: "Runtime.addBinding",
        params: {
          name: ADYEN_BLOB_BINDING,
          executionContextName: ADYEN_WATCH_WORLD,
        },
        sessionId: "page",
      },
      {
        method: "Page.addScriptToEvaluateOnNewDocument",
        params: {
          source: adyenBlobWatchScript(),
          worldName: ADYEN_WATCH_WORLD,
        },
        sessionId: "page",
      },
      {
        method: "Runtime.runIfWaitingForDebugger",
        params: {},
        sessionId: "page",
      },
      {
        method: "Fetch.continueRequest",
        params: { requestId: "barrier" },
        sessionId: "page",
      },
    ]);
    expect(events).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it("saves only masked main-frame HTML with private permissions and an origin-only event", async () => {
    await attach();
    await target();
    response();
    await barrier();
    expect(
      stub.commands.some(
        (command) => command.method === "Network.getResponseBody",
      ),
    ).toBe(false);
    complete();
    await waitFor(
      () => events.some((event) => event.type === "blocked_page"),
      "blocked page",
    );
    const event = events.find((value) => value.type === "blocked_page");
    expect(event).toEqual({
      type: "blocked_page",
      origin: "https://shop.example",
      kind: "anti_bot",
      path: expect.stringMatching(/blocked-\d+-anti_bot\.html$/),
    });
    if (event?.type !== "blocked_page" || !event.path)
      throw new Error("missing evidence");
    const saved = await readFile(event.path, "utf8");
    expect((await stat(event.path)).mode & 0o777).toBe(0o600);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    for (const form of FORMS) expect(saved).not.toContain(form);
    expect(saved).not.toMatch(/\d{13,}/);
    expect(saved).toContain("•");
    expect(saved).toContain("Toutes nos excuses");
    expect(saved).not.toContain("secret-cookie");
    expect(warnings).toEqual([]);
  });

  it("ignores subframes, iframe targets, non-documents, failed loads, and unrelated completions", async () => {
    await attach();
    await target();
    await target("iframe", "iframe", "page");
    response("subframe", "child");
    complete("subframe");
    response("script", "main", "Script");
    complete("script");
    response("iframe", "main", "Document", "iframe");
    complete("iframe", "iframe");
    response("failed");
    complete("failed", "page", true);
    complete("unrelated");
    await barrier();
    expect(
      stub.commands
        .filter((command) => command.method === "Network.enable")
        .map((command) => command.sessionId),
    ).toEqual(["page", "iframe"]);
    expect(
      stub.commands.some(
        (command) => command.method === "Network.getResponseBody",
      ),
    ).toBe(false);
    expect(events).toEqual([]);
  });

  it("uses root frame navigations and decodes base64 bodies", async () => {
    await attach(true, (command) =>
      command.method === "Network.getResponseBody"
        ? { body: Buffer.from(HTML).toString("base64"), base64Encoded: true }
        : undefined,
    );
    await target();
    stub.emit({
      method: "Page.frameNavigated",
      sessionId: "page",
      params: { frame: { id: "new-main" } },
    });
    stub.emit({
      method: "Page.frameNavigated",
      sessionId: "page",
      params: { frame: { id: "child", parentId: "new-main" } },
    });
    response("new-document", "new-main");
    complete("new-document");
    await waitFor(
      () => events.some((event) => event.type === "blocked_page"),
      "new main-frame evidence",
    );
  });

  it("logs body failures without values and continues requests", async () => {
    await attach(true, (command) => {
      if (command.method === "Network.getResponseBody")
        throw new Error(`${NUMBER} secret-cookie`);
      return undefined;
    });
    await target();
    response();
    complete();
    await waitFor(() => warnings.length === 1, "diagnostics warning");
    await barrier();
    expect(warnings).toEqual([["diagnostics step failed"]]);
    expect(events).toEqual([]);
  });

  it("reports a blocked page even when saving fails", async () => {
    await writeFile(dir, "not a directory");
    await attach();
    await target();
    response();
    complete();
    await waitFor(
      () => events.some((event) => event.type === "blocked_page"),
      "unsaved signal",
    );
    expect(events).toEqual([
      {
        type: "blocked_page",
        origin: "https://shop.example",
        kind: "anti_bot",
      },
    ]);
    expect(warnings).toEqual([["diagnostics step failed"]]);
  });

  it.each([
    { product: "HeadlessChrome/130.0", userAgent: "Chrome/130" },
    { product: "Chrome/130.0", userAgent: "Mozilla HeadlessChrome/130.0" },
  ])("emits headless_browser once for %j", async (version) => {
    await attach(true, (command) =>
      command.method === "Browser.getVersion" ? version : undefined,
    );
    await target();
    await target("second");
    await waitFor(
      () => events.some((event) => event.type === "headless_browser"),
      "headless warning",
    );
    expect(events).toEqual([
      { type: "headless_browser", product: version.product },
    ]);
    expect(
      stub.commands.filter(
        (command) => command.method === "Browser.getVersion",
      ),
    ).toHaveLength(1);
  });

  it("does not hold requests for an unresponsive diagnostics command", async () => {
    await attach(true, (command) =>
      command.method === "Network.getResponseBody" ? NO_REPLY : undefined,
    );
    await target();
    response();
    complete();
    await waitFor(
      () =>
        stub.commands.some(
          (command) => command.method === "Network.getResponseBody",
        ),
      "body requested",
    );
    await barrier();
    expect(events).toEqual([]);
  });

  it("does not save an ordinary storefront", async () => {
    await attach(true, (command) =>
      command.method === "Network.getResponseBody"
        ? {
            body: '<h1>Shop</h1><script src="https://js.hcaptcha.com/1/api.js"></script>',
          }
        : undefined,
    );
    await target();
    response();
    complete();
    await barrier();
    expect(events).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it.each(["Browser.getVersion", "Page.getFrameTree"])(
    "keeps interception working when %s fails",
    async (method) => {
      await attach(true, (command) => {
        if (command.method === method)
          throw new Error(`${NUMBER} secret-cookie`);
        return undefined;
      });
      await target();
      await barrier();
      expect(warnings).toEqual([["diagnostics step failed"]]);
      expect(events).toEqual([]);
    },
  );

  it.each(["Browser.getVersion", "Page.getFrameTree"])(
    "does not wait for %s before resuming a target",
    async (method) => {
      await attach(true, (command) =>
        command.method === method ? NO_REPLY : undefined,
      );
      await target();
      await barrier();
      expect(events).toEqual([]);
    },
  );
});
