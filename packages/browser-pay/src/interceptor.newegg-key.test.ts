import { createPublicKey } from "node:crypto";
import { createContext, runInContext } from "node:vm";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { attachInterceptor, type InterceptorHandle } from "./interceptor";
import { NEWEGG_CARD_ORIGIN } from "./newegg-handler";
import { httpPaymentRelay } from "./relay";
import { TYPED_BINDING, HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import type { RelayRequest } from "./contract";

const number = "4242424242424242";
const editUrl = NEWEGG_CARD_ORIGIN + "/payment/edit?appId=1";
const realPem = createPublicKey({
  key: {
    kty: "RSA",
    n: Buffer.from([0xc1, ...Array(30).fill(0xab), 0x01]).toString("base64url"),
    e: "AQAB",
  },
  format: "jwk",
})
  .export({ type: "spki", format: "pem" })
  .toString()
  .trim();
const saveBody = JSON.stringify({
  Billing: { Address1: "1 Example St", ZipCode: "90210", TransNumber: 0 },
  CreditCard: {
    PaytermsLabel: "MasterCard",
    IsDefault: false,
    HolderName: "Test Buyer",
    CreditCardNumber2: Buffer.alloc(32, 1).toString("base64"),
    ShippingTransactionNumber: 0,
    ExpirationDate: "09/29",
    PaytermsCode: "MC",
    DoNotSave: false,
    Cvv22: Buffer.alloc(32, 2).toString("base64"),
  },
});

const browserHeaders = {
  Accept: "application/json, text/plain, */*",
  "Accept-Encoding": "gzip, deflate, br, zstd",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
  "Content-Length": "512",
  "Content-Type": "application/json",
  Cookie: "NV%5FDVINFO=fixture",
  Host: "pmtcards.newegg.com",
  Origin: NEWEGG_CARD_ORIGIN,
  Priority: "u=1, i",
  Referer: editUrl,
  "User-Agent": "Mozilla/5.0 fixture",
  "x-ne-sign": "sign-fixture",
  "x-ne-sign-type": "1",
  "x-page-name": "payment-edit",
  "X-Requested-With": "XMLHttpRequest",
  "x-sessionid": "session-fixture",
  "sec-ch-ua": '"Chromium";v="131"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Dest": "empty",
};

interface NeweggFixture {
  /** The frame DOM's innerHTML. */
  dom?: string;
  /** The frame's server HTML; `undefined` makes the resource methods fail like a missing CDP domain. */
  resource?: string;
  /** Globals of the frame's main world, read by the real window-key script. */
  windowGlobals?: Record<string, unknown>;
  /** The merchant's answer to each relayed request. */
  answer?: (call: RelayRequest) => { status: number; body: string };
}

async function startNewegg(fixture: NeweggFixture) {
  const calls: RelayRequest[] = [];
  const warnings: [string, unknown][] = [];
  const listeners: ((event: unknown) => void)[] = [];
  const world = createContext({
    location: { origin: NEWEGG_CARD_ORIGIN },
    [TYPED_BINDING]: () => undefined,
    document: {
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        if (name === "input") listeners.push(fn);
      },
    },
  });
  const mainWorld = fixture.windowGlobals
    ? createContext(fixture.windowGlobals)
    : undefined;
  if (fixture.windowGlobals)
    fixture.windowGlobals.window = fixture.windowGlobals;
  const stub = await startCdpStub((command) => {
    if (command.method === "Target.getTargets") return { targetInfos: [] };
    if (command.method === "Page.getResourceTree") {
      if (fixture.resource === undefined) throw new Error("method not found");
      return {
        frameTree: {
          frame: { id: "target-page", url: "https://secure.newegg.com/" },
          childFrames: [{ frame: { id: "target-frame", url: editUrl } }],
        },
      };
    }
    if (
      command.method === "Page.getResourceContent" &&
      command.params.frameId === "target-frame" &&
      command.params.url === editUrl
    )
      return { content: fixture.resource, base64Encoded: false };
    if (command.method === "Runtime.evaluate") {
      const expression = String(command.params.expression);
      if (expression === HELD_PLACEHOLDER_ORIGIN)
        return { result: { value: runInContext(expression, world) } };
      if (expression.includes("innerHTML"))
        return { result: { value: fixture.dom ?? "<body>card form</body>" } };
      if (expression.includes("getOwnPropertyDescriptor") && mainWorld)
        return { result: { value: runInContext(expression, mainWorld) } };
      if (expression === "location.origin")
        return {
          result: {
            value:
              command.sessionId === "page"
                ? "https://secure.newegg.com"
                : NEWEGG_CARD_ORIGIN,
          },
        };
    }
    return undefined;
  });
  const handle = await attachInterceptor(stub.url, {
    processorProfiles: [{ profileId: "newegg", environment: "live" }],
    placeholder: {
      number,
      injectionRef: "22222222-2222-4222-8222-222222222222",
    },
    relay: httpPaymentRelay({
      baseUrl: "https://api.sapiom.test",
      apiKey: "sk_test_fixture",
      transactionId: "11111111-1111-4111-8111-111111111111",
      fetchImpl: async (_input, init) => {
        const call = JSON.parse(init?.body as string) as RelayRequest;
        calls.push(call);
        const response = fixture.answer?.(call) ?? { status: 200, body: "{}" };
        return new Response(
          JSON.stringify({
            outcome: "relayed",
            response: { ...response, headers: {} },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    }),
    logger: { warn: (message, fields) => warnings.push([message, fields]) },
    timeoutMs: 2000,
    attemptTimeoutMs: 1000,
  });
  for (const [sessionId, type, href] of [
    ["page", "page", "https://secure.newegg.com/"],
    ["frame", "iframe", editUrl],
  ]) {
    stub.emit({
      method: "Target.attachedToTarget",
      ...(sessionId === "frame" ? { sessionId: "page" } : {}),
      params: {
        sessionId,
        waitingForDebugger: true,
        targetInfo: { targetId: "target-" + sessionId, type, url: href },
      },
    });
  }
  await waitFor(
    () =>
      ["page", "frame"].every((id) =>
        stub.commands.some(
          (c) =>
            c.method === "Runtime.runIfWaitingForDebugger" &&
            c.sessionId === id,
        ),
      ),
    "targets ready",
  );
  stub.emit({
    method: "Runtime.executionContextCreated",
    sessionId: "frame",
    params: {
      context: {
        id: 7,
        name: ADYEN_WATCH_WORLD,
        auxData: { isDefault: false, frameId: "target-frame" },
      },
    },
  });
  if (mainWorld)
    stub.emit({
      method: "Runtime.executionContextCreated",
      sessionId: "frame",
      params: {
        context: {
          id: 8,
          name: "",
          auxData: { isDefault: true, frameId: "target-frame" },
        },
      },
    });
  const installed = stub.commands.find(
    (c) =>
      c.method === "Page.addScriptToEvaluateOnNewDocument" &&
      c.sessionId === "frame",
  );
  runInContext(installed!.params.source as string, world);
  const field = { value: number, isConnected: true };
  for (const listener of listeners)
    listener({ target: field, composedPath: () => [field] });

  const settled = (requestId: string) =>
    waitFor(
      () =>
        stub.commands.some(
          (c) =>
            c.params.requestId === requestId &&
            [
              "Fetch.fulfillRequest",
              "Fetch.continueRequest",
              "Fetch.failRequest",
            ].includes(c.method),
        ),
      requestId + " settled",
    );
  const settledBy = (requestId: string) =>
    stub.commands.find(
      (c) => c.params.requestId === requestId && c.method.startsWith("Fetch."),
    )?.method;
  const save = async (
    headers: Record<string, string> = browserHeaders,
    requestId = "save",
  ) => {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "frame",
      params: {
        requestId,
        frameId: "target-frame",
        resourceType: "XHR",
        request: {
          method: "POST",
          url: NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit",
          headers,
          postData: saveBody,
        },
      },
    });
    await settled(requestId);
    return settledBy(requestId);
  };
  const placeOrder = async (requestId = "order") => {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "page",
      params: {
        requestId,
        frameId: "target-page",
        resourceType: "XHR",
        request: {
          method: "POST",
          url: "https://secure.newegg.com/shop/api/PlaceOrderApi",
          headers: { "Content-Type": "application/json" },
          postData: JSON.stringify({ Cvv2: "123", SessionID: "s" }),
        },
      },
    });
    await settled(requestId);
    return settledBy(requestId);
  };
  return { stub, handle, calls, warnings, save, placeOrder };
}

describe("newegg public key pickup", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
  });

  it("falls back to the frame's server HTML when the DOM has no key and relays newegg.publicKeyPem", async () => {
    const serverHtml =
      "<script>var cfg = " +
      JSON.stringify({ Key: realPem }).replace(/\//g, "\\u002F") +
      ";</script>";
    const run = await startNewegg({ resource: serverHtml });
    ({ stub, handle } = run);
    const { calls, warnings } = run;

    expect(await run.save()).toBe("Fetch.fulfillRequest");

    expect(calls).toHaveLength(1);
    expect(calls[0].profileId).toBe("newegg");
    expect(calls[0].newegg?.publicKeyPem).toBe(realPem);
    const relayed = calls[0].request.headers;
    for (const [name, value] of Object.entries(browserHeaders)) {
      const key = name.toLowerCase();
      if (["connection", "content-length", "host"].includes(key))
        expect(relayed).not.toHaveProperty(key);
      else expect(relayed[key]).toBe(value);
    }
    const pickup = warnings.filter(
      ([message]) => message === "newegg_key_pickup",
    );
    expect(pickup).toEqual([
      [
        "newegg_key_pickup",
        {
          hasPublicKeyPem: true,
          pemLen: realPem.length,
          keyBits: 256,
          source: "resource",
        },
      ],
    ]);
    expect(JSON.stringify(warnings)).not.toContain(realPem.split("\n")[1]);
  });

  it("skips bogus PEMs and Key strings in every tier and finds the RSA key on window without running getters", async () => {
    const bogusPem =
      "-----BEGIN PUBLIC KEY-----\n" +
      "A".repeat(64) +
      "\n-----END PUBLIC KEY-----";
    let getterRan = false;
    const windowGlobals: Record<string, unknown> = {
      Key: "c2hvcnQ=",
      other: { publicKey: "B".repeat(64) },
      cfg: { publicKey: realPem.split("\n").slice(1, -1).join("") },
    };
    Object.defineProperty(windowGlobals, "trap", {
      enumerable: true,
      get: () => {
        getterRan = true;
        return realPem;
      },
    });
    const run = await startNewegg({
      dom: "<script>var Key = " + JSON.stringify(bogusPem) + "</script>",
      resource: '<script>var cfg = {"Key":"' + "C".repeat(80) + '"}</script>',
      windowGlobals,
    });
    ({ stub, handle } = run);

    await run.save();

    expect(run.calls[0].newegg?.publicKeyPem).toBe(realPem);
    expect(getterRan).toBe(false);
    expect(
      run.warnings.find(([message]) => message === "newegg_key_pickup")?.[1],
    ).toMatchObject({ hasPublicKeyPem: true, keyBits: 256, source: "window" });
  });

  it("caps the DOM read in the page and survives missing resource methods", async () => {
    const run = await startNewegg({ dom: "x".repeat(10) + realPem });
    ({ stub, handle } = run);

    await run.save();

    const domRead = stub.commands.find(
      (c) =>
        c.method === "Runtime.evaluate" &&
        String(c.params.expression).includes("innerHTML"),
    );
    expect(String(domRead?.params.expression)).toContain(".slice(0, 2000000)");
    expect(run.calls[0].newegg?.publicKeyPem).toBe(realPem);
  });
});

describe("newegg PlaceOrderApi arming", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
  });

  it("relays PlaceOrderApi after a SaveCardEdit answered 200 Result Success", async () => {
    const run = await startNewegg({
      resource: "",
      answer: () => ({
        status: 200,
        body: JSON.stringify({ Result: "Success" }),
      }),
    });
    ({ stub, handle } = run);

    await run.save();
    expect(await run.placeOrder()).toBe("Fetch.fulfillRequest");

    expect(run.calls.map((c) => c.request.url)).toEqual([
      NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit",
      "https://secure.newegg.com/shop/api/PlaceOrderApi",
    ]);
    expect(run.calls[1].profileId).toBe("newegg");
  });

  it.each([
    ["a 403", { status: 403, body: JSON.stringify({ Result: "Success" }) }],
    [
      "a non-Success Result",
      { status: 200, body: JSON.stringify({ Result: "Failed" }) },
    ],
    ["an empty body", { status: 200, body: "" }],
  ])(
    "lets PlaceOrderApi through untouched after %s SaveCardEdit",
    async (_label, answer) => {
      const run = await startNewegg({ resource: "", answer: () => answer });
      ({ stub, handle } = run);

      await run.save();
      expect(await run.placeOrder()).toBe("Fetch.continueRequest");

      expect(run.calls).toHaveLength(1);
    },
  );
  it("disarms PlaceOrderApi when a later SaveCardEdit fails", async () => {
    const answers = [
      { status: 200, body: JSON.stringify({ Result: "Success" }) },
      { status: 200, body: JSON.stringify({ Result: "Failed" }) },
    ];
    const run = await startNewegg({
      resource: "",
      answer: () => answers.shift()!,
    });
    ({ stub, handle } = run);

    await run.save(browserHeaders, "save-ok");
    await run.save(browserHeaders, "save-failed");
    expect(await run.placeOrder()).toBe("Fetch.continueRequest");

    expect(run.calls).toHaveLength(2);
  });
});

describe("newegg forwarded headers", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
  });

  const filler = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => ["x-fill-" + i, "v"]),
    );

  it("drops the cookie to make room for the pinned Origin at the 32-header limit", async () => {
    const run = await startNewegg({ resource: "" });
    ({ stub, handle } = run);

    expect(
      await run.save({ ...filler(31), Cookie: "NV%5FDVINFO=fixture" }),
    ).toBe("Fetch.fulfillRequest");

    const headers = run.calls[0].request.headers;
    expect(Object.keys(headers)).toHaveLength(32);
    expect(headers.origin).toBe(NEWEGG_CARD_ORIGIN);
    expect(headers).not.toHaveProperty("cookie");
  });

  it("refuses to relay when 32 non-cookie headers leave no room for Origin", async () => {
    const run = await startNewegg({ resource: "" });
    ({ stub, handle } = run);

    expect(await run.save(filler(32))).toBe("Fetch.failRequest");
    expect(run.calls).toHaveLength(0);
  });

  it("strips headers the Connection header nominates and every proxy-* header", async () => {
    const run = await startNewegg({ resource: "" });
    ({ stub, handle } = run);

    await run.save({
      ...browserHeaders,
      Connection: "keep-alive, X-Hop-Token , Upgrade",
      "X-Hop-Token": "hop",
      "Proxy-Foo": "proxy",
      "proxy-authenticate-info": "proxy",
    });

    const headers = run.calls[0].request.headers;
    expect(headers).not.toHaveProperty("x-hop-token");
    expect(headers).not.toHaveProperty("proxy-foo");
    expect(headers).not.toHaveProperty("proxy-authenticate-info");
    expect(headers).not.toHaveProperty("connection");
    expect(headers["x-ne-sign"]).toBe("sign-fixture");
  });
});
