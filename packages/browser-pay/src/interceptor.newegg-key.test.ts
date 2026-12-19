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

describe("newegg public key pickup", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
  });

  it("falls back to the frame's server HTML when the DOM has no key and relays newegg.publicKeyPem", async () => {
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
    const serverHtml =
      "<script>var cfg = " +
      JSON.stringify({ Key: realPem }).replace(/\//g, "\\u002F") +
      ";</script>";
    stub = await startCdpStub((command) => {
      if (command.method === "Target.getTargets") return { targetInfos: [] };
      if (command.method === "Page.getResourceTree")
        return {
          frameTree: {
            frame: { id: "target-page", url: "https://secure.newegg.com/" },
            childFrames: [{ frame: { id: "target-frame", url: editUrl } }],
          },
        };
      if (
        command.method === "Page.getResourceContent" &&
        command.params.frameId === "target-frame" &&
        command.params.url === editUrl
      )
        return { content: serverHtml, base64Encoded: false };
      if (command.method === "Runtime.evaluate") {
        const expression = String(command.params.expression);
        if (expression === HELD_PLACEHOLDER_ORIGIN)
          return { result: { value: runInContext(expression, world) } };
        if (expression.includes("innerHTML"))
          return { result: { value: "<body>card form</body>" } };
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
    handle = await attachInterceptor(stub.url, {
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
          calls.push(JSON.parse(init?.body as string) as RelayRequest);
          return new Response(
            JSON.stringify({
              outcome: "relayed",
              response: { status: 200, headers: {}, body: "{}" },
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
    const installed = stub.commands.find(
      (c) =>
        c.method === "Page.addScriptToEvaluateOnNewDocument" &&
        c.sessionId === "frame",
    );
    runInContext(installed!.params.source as string, world);
    const field = { value: number, isConnected: true };
    for (const listener of listeners)
      listener({ target: field, composedPath: () => [field] });

    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "frame",
      params: {
        requestId: "save",
        frameId: "target-frame",
        resourceType: "XHR",
        request: {
          method: "POST",
          url: NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit",
          headers: browserHeaders,
          postData: saveBody,
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) =>
            c.method === "Fetch.fulfillRequest" &&
            c.params.requestId === "save",
        ),
      "save fulfilled",
    );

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
});
