import { createContext, runInContext, type Context } from "node:vm";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import type { RelayRequest, RelayResponse } from "./contract";
import { PSP_HANDLERS } from "./handler-registry";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";
import type { PspHandler } from "./psp-handler";
import { httpPaymentRelay } from "./relay";
import { HELD_PLACEHOLDER_ORIGIN, TYPED_BINDING } from "./typed-watch";
import { worldpayEprotectHandler } from "./worldpay-eprotect-handler";

const origin = "https://merchant.example";
const number = "4242424242424242";
const response: RelayResponse = {
  outcome: "relayed",
  response: {
    status: 200,
    headers: { "content-type": "application/javascript" },
    body: 'JS1_2({"response":"870","paypageRegistrationId":"tok_fixture"});',
  },
};
function url(seed = 1, bytes = 256) {
  const value = new URL(
    "https://request.eprotect.vantivcnp.com/eProtect/paypage",
  );
  for (const [name, text] of Object.entries({
    paypageId: "fixture",
    reportGroup: "fixture",
    id: "id-1",
    orderId: "order-1",
    encryptedAccount: Buffer.alloc(bytes, seed).toString("base64"),
    encryptedCvv: Buffer.alloc(256, seed + 1).toString("base64"),
    publicKeyId: "key-fixture",
    pciNonSensitive: "false",
    requestType: "eProtect",
    targetServer: "primary",
    jsoncallback: "JS1_2",
  }))
    value.searchParams.set(name, text);
  return value.toString();
}

describe("Worldpay eProtect held Script requests", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  let world: Context;
  let field: { value: string; isConnected: boolean };
  let calls: RelayRequest[];
  let events: InterceptorEvent[];
  let answer: () => Promise<RelayResponse>;
  let heldSession: string;
  let heldFrame: string;
  const handlers = PSP_HANDLERS as PspHandler[];
  const registered = [...handlers];
  async function arm(
    selected: boolean | "default" = true,
    hosted = false,
    environment: "test" | "live" = "live",
    selectWix = false,
    pageOrigin = origin,
    frameOrigin = pageOrigin,
  ) {
    heldSession = hosted ? "hosted" : "page";
    heldFrame = hosted ? "hosted-frame" : "root-frame";
    const heldOrigin = hosted
      ? environment === "test"
        ? "https://request.eprotect.vantivprelive.com"
        : "https://request.eprotect.vantivcnp.com"
      : frameOrigin;
    calls = [];
    events = [];
    answer = async () => response;
    const listeners: ((event: unknown) => void)[] = [];
    world = createContext({
      location: { origin: heldOrigin },
      [TYPED_BINDING]: () => undefined,
      document: {
        addEventListener: (name: string, fn: (event: unknown) => void) => {
          if (name === "input") listeners.push(fn);
        },
      },
    });
    stub = await startCdpStub((command) => {
      if (command.method === "Target.getTargets") return { targetInfos: [] };
      if (command.method === "Page.getFrameTree")
        return { frameTree: { frame: { id: "root-frame" }, childFrames: [] } };
      if (command.method === "Runtime.evaluate") {
        if (command.params.expression === HELD_PLACEHOLDER_ORIGIN)
          return {
            result: { value: runInContext(HELD_PLACEHOLDER_ORIGIN, world) },
          };
        if (command.params.expression === "location.origin")
          return {
            result: {
              value: command.sessionId === "hosted" ? heldOrigin : pageOrigin,
            },
          };
      }
      return undefined;
    });
    handle = await attachInterceptor(stub.url, {
      placeholder: {
        number,
        injectionRef: "22222222-2222-4222-8222-222222222222",
      },
      ...(selected !== "default" && {
        processorProfiles: [
          ...(selected
            ? [{ profileId: "worldpay-eprotect", environment }]
            : []),
          ...(selectWix
            ? [{ profileId: "wix", environment: "live" as const }]
            : []),
        ],
      }),
      timeoutMs: 2000,
      attemptTimeoutMs: 1000,
      relay: httpPaymentRelay({
        baseUrl: "https://api.sapiom.test",
        apiKey: "sk_test_fixture",
        transactionId: "11111111-1111-4111-8111-111111111111",
        fetchImpl: async (_input, init) => {
          if (String(_input).endsWith("/payment/handover-report"))
            return new Response('{"recorded":true}');
          calls.push(JSON.parse(init!.body as string) as RelayRequest);
          return new Response(JSON.stringify(await answer()), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      }),
    });
    handle.on((event) => events.push(event));
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "page",
        waitingForDebugger: true,
        targetInfo: { targetId: "page-target", type: "page", url: pageOrigin },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) => c.method === "Runtime.runIfWaitingForDebugger",
        ),
      "ready",
    );
    if (hosted) {
      stub.emit({
        method: "Target.attachedToTarget",
        sessionId: "page",
        params: {
          sessionId: "hosted",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "hosted-frame",
            type: "iframe",
            url: heldOrigin + "/eProtect/eProtect.html",
          },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Runtime.runIfWaitingForDebugger" &&
              c.sessionId === "hosted",
          ),
        "hosted ready",
      );
    }
    stub.emit({
      method: "Runtime.executionContextCreated",
      sessionId: heldSession,
      params: {
        context: {
          id: 7,
          name: ADYEN_WATCH_WORLD,
          auxData: { isDefault: false, frameId: heldFrame },
        },
      },
    });
    const installed = stub.commands.find(
      (c) =>
        c.method === "Page.addScriptToEvaluateOnNewDocument" &&
        c.sessionId === heldSession,
    );
    runInContext(installed!.params.source as string, world);
    field = { value: number, isConnected: true };
    for (const listener of listeners)
      listener({ target: field, composedPath: () => [field] });
  }
  function pause(
    id: string,
    value = url(),
    extra: Record<string, unknown> = {},
  ) {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: heldSession,
      params: {
        requestId: id,
        frameId: heldFrame,
        resourceType: "Script",
        request: { url: value, method: "GET", headers: { Cookie: "private" } },
        ...extra,
      },
    });
  }
  const settled = (id: string, method = "Fetch.failRequest") =>
    waitFor(
      () =>
        stub.commands.some(
          (c) => c.method === method && c.params.requestId === id,
        ),
      `${id} ${method}`,
    );
  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
    handlers.splice(0, handlers.length, ...registered);
  });

  describe("Summit guest checkout", () => {
    const summit = "https://www.summitracing.com";
    const endpoint = summit + "/data/checkout/paymentcomplete";
    const guest = url().replace("orderId=order-1", "orderId=");
    const body = JSON.stringify({
      PaymentMethod: "CreditCard",
      PurchaseOrder: null,
      IoBlackBox: "synthetic",
      EprotectCard: {
        RegistrationId: "tok_fixture",
        Type: "MC",
        VantivTxnId: "txn",
        FirstSix: "424242",
        LastFour: "4242",
      },
      Expiration: { ExpirationMonth: 12, ExpirationYear: 2031 },
    });
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      Cookie: "session=synthetic",
      "X-CSRF-TOKEN": "csrf",
    };
    function post(id: string, postData = body, address = endpoint, extra = {}) {
      pause(id, address, {
        resourceType: "Fetch",
        request: { url: address, method: "POST", postData, headers, ...extra },
      });
    }
    async function register() {
      await arm(true, false, "live", true, summit);
      pause("register", guest);
      await settled("register", "Fetch.fulfillRequest");
      // eProtect replaces the original input with a mask before the merchant POST.
      field.value = "XXXXXXXXXXXX4242";
    }
    it.each(["CreditCard", "DebitCard"])(
      "relays the matching %s once, retaining body bytes, session and CSRF",
      async (method) => {
        await register();
        const value = body.replace("CreditCard", method);
        answer = async () => ({
          outcome: "relayed",
          response: {
            status: 200,
            headers: {},
            body: '{"CheckoutResult":{"CheckoutStatus":"Confirmation"}}',
          },
        });
        post("complete", "ignored decoded text", endpoint, {
          postDataEntries: [{ bytes: Buffer.from(value).toString("base64") }],
        });
        await settled("complete", "Fetch.fulfillRequest");
        post("duplicate", value);
        await settled("duplicate");
        expect(calls).toHaveLength(2);
        expect(calls[0].request.url).toBe(guest);
        expect(calls[1]).toMatchObject({
          profileId: "worldpay-eprotect",
          pageOrigin: summit,
          request: {
            url: endpoint,
            method: "POST",
            body: value,
            headers: {
              origin: summit,
              cookie: headers.Cookie,
              "x-csrf-token": "csrf",
            },
          },
        });
        expect(JSON.stringify(events)).not.toMatch(
          /tok_fixture|session=synthetic|IoBlackBox/,
        );
      },
    );
    it("leaves an unrelated checkout alone when the profile is disabled and no card is held", async () => {
      await arm(false, false, "live", false, summit);
      field.value = "";
      post("wallet", JSON.stringify({ PaymentMethod: "PayPal" }));
      await settled("wallet", "Fetch.continueRequest");
      post("unsolicited");
      await settled("unsolicited");
      expect(calls).toHaveLength(0);
    });
    it("does not let a disabled profile bypass the held card check", async () => {
      await arm(false, false, "live", false, summit);
      post("disabled");
      await settled("disabled");
      expect(calls).toHaveLength(0);
    });
    it("refuses a disabled-profile payment whose body carries the placeholder number", async () => {
      await arm(false, false, "live", false, summit);
      field.value = "";
      post(
        "wallet-held",
        JSON.stringify({ PaymentMethod: "PayPal", Note: number }),
      );
      await settled("wallet-held");
      expect(calls).toHaveLength(0);
    });
    it("leaves a wallet order alone when the app passes no processor list and no card is held", async () => {
      await arm("default", false, "live", false, summit);
      field.value = "";
      post("wallet", JSON.stringify({ PaymentMethod: "PayPal" }));
      await settled("wallet", "Fetch.continueRequest");
      post("card");
      await settled("card");
      expect(calls).toHaveLength(0);
    });
    it.each([
      ["document", endpoint, "Document", "GET"],
      ["query", endpoint + "?x=1", "Document", "GET"],
      ["slash", endpoint + "/", "Document", "GET"],
      ["case", endpoint.replace("data", "Data"), "Document", "GET"],
      ["fetch", endpoint, "Fetch", "GET"],
      ["head", endpoint, "Fetch", "HEAD"],
    ])(
      "leaves a body-free %s request to the endpoint alone",
      async (id, address, resourceType, method) => {
        await arm(true, false, "live", false, summit);
        pause(id, address, {
          resourceType,
          request: { url: address, method, headers: {} },
        });
        await settled(id, "Fetch.continueRequest");
        expect(calls).toHaveLength(0);
      },
    );
    it("refuses a body-free request whose URL carries the placeholder number", async () => {
      await arm(true, false, "live", false, summit);
      pause("number", endpoint + "?card=" + number, {
        resourceType: "Document",
      });
      await settled("number");
      expect(calls).toHaveLength(0);
    });
    const refuse = (reason: string) => async (): Promise<RelayResponse> => ({
      outcome: "refused",
      reason,
    });
    it("lets a registration and an order the relay refused be tried again", async () => {
      await arm(true, false, "live", false, summit);
      answer = refuse("provider_unavailable");
      pause("refused", guest);
      await settled("refused");
      answer = async () => response;
      pause("register", url(3).replace("orderId=order-1", "orderId="));
      await settled("register", "Fetch.fulfillRequest");
      answer = refuse("provider_unavailable");
      post("order-refused");
      await settled("order-refused");
      answer = async () => response;
      post("order");
      await settled("order", "Fetch.fulfillRequest");
      post("duplicate");
      await settled("duplicate");
      expect(calls).toHaveLength(4);
    });
    it("keeps an order spent when the relay says one was already sent", async () => {
      await register();
      answer = refuse("already_relayed");
      post("one");
      await settled("one");
      post("two");
      await settled("two");
      expect(calls).toHaveLength(2);
    });
    it("retains the registration when a required origin would exceed the relay header limit", async () => {
      await register();
      const full = Object.fromEntries(
        Array.from({ length: 29 }, (_, i) => ["X-Fixture-" + i, "v"]),
      );
      post("overflow", body, endpoint, { headers: { ...headers, ...full } });
      await settled("overflow");
      expect(calls).toHaveLength(1);
      post("valid");
      await settled("valid", "Fetch.fulfillRequest");
      expect(calls).toHaveLength(2);
    });
    it("preserves the literal PCI flag on a live Summit guest registration", async () => {
      await arm(true, false, "live", false, summit);
      const script = guest.replace(
        "pciNonSensitive=false",
        "pciNonSensitive=undefined",
      );
      pause("guest", script);
      await settled("guest", "Fetch.fulfillRequest");
      expect(calls).toHaveLength(1);
      expect(calls[0].request.url).toBe(script);
    });
    it("refuses missing or implicit orderId and an unobserved PCI flag", async () => {
      await arm(true, false, "live", false, summit);
      for (const [id, value] of Object.entries({
        omitted: guest.replace("&orderId=", ""),
        bare: guest.replace("orderId=", "orderId"),
        invalid: guest.replace("pciNonSensitive=false", "pciNonSensitive=null"),
        member: url().replace(
          "pciNonSensitive=false",
          "pciNonSensitive=undefined",
        ),
        duplicate: guest + "&pciNonSensitive=undefined",
      })) {
        pause(id, value);
        await settled(id);
      }
      expect(calls).toHaveLength(0);
    });
    it.each([
      [origin, origin],
      [summit, origin],
      [origin, summit],
    ])(
      "never grants guest metadata to an unrelated page or frame %s %s",
      async (page, frame) => {
        await arm(true, false, "live", false, page, frame);
        pause("foreign", guest);
        await settled("foreign");
        expect(calls).toHaveLength(0);
      },
    );
    it("blocks early, malformed, unbound and cross-origin completion without native fallback", async () => {
      await arm(true, false, "live", false, summit);
      post("early");
      await settled("early");
      pause("register", guest);
      await settled("register", "Fetch.fulfillRequest");
      post("malformed", "{");
      post("different", body.replace("tok_fixture", "another"));
      post("wallet", body.replace("CreditCard", "PayPal"));
      post("query", body, endpoint + "?other");
      post("foreign", body, endpoint.replace(summit, origin));
      post("bad-origin", body, endpoint, {
        headers: { ...headers, Origin: origin },
      });
      post("missing-cookie", body, endpoint, {
        headers: { ...headers, Cookie: "" },
      });
      post("missing-csrf", body, endpoint, {
        headers: { ...headers, "X-CSRF-TOKEN": "" },
      });
      post("unreadable", body, endpoint, {
        postDataEntries: [{ bytes: "/w==" }],
      });
      for (const id of [
        "malformed",
        "different",
        "wallet",
        "query",
        "foreign",
        "bad-origin",
        "missing-cookie",
        "missing-csrf",
        "unreadable",
      ])
        await settled(id);
      expect(calls).toHaveLength(1);
    });
    it.each(["unknown", "mismatched-callback", "refused"])(
      "never follows %s registration with native payment or new ciphertext",
      async (reason) => {
        await arm(true, false, "live", false, summit);
        answer = async () =>
          reason === "unknown"
            ? { outcome: "unknown" }
            : {
                outcome: "relayed",
                response: {
                  status: 200,
                  headers: {},
                  body:
                    reason === "refused"
                      ? 'JS1_2({"response":"889"});'
                      : 'JS9_9({"response":"870","paypageRegistrationId":"tok_fixture"});',
                },
              };
        pause("register", guest);
        await settled(
          "register",
          reason === "unknown" ? "Fetch.failRequest" : "Fetch.fulfillRequest",
        );
        post("complete");
        await settled("complete");
        pause("again", url(3));
        await settled("again");
        expect(calls).toHaveLength(1);
      },
    );
    it("consumes registration before dispatch and refuses a changed POST after uncertainty", async () => {
      await register();
      answer = async () => ({ outcome: "unknown" });
      post("one");
      post("two", body.replace("synthetic", "changed"));
      await settled("one");
      await settled("two");
      post("three", body.replace("synthetic", "again"));
      await settled("three");
      expect(calls).toHaveLength(2);
    });
  });

  it.each([
    ["live", false],
    ["live", true],
    ["test", false],
    ["test", true],
  ] as const)(
    "relays selected %s queries (hosted=%s) through the existing envelope",
    async (environment, hosted) => {
      await arm(true, hosted, environment);
      const candidate =
        environment === "test"
          ? url().replace("vantivcnp.com", "vantivprelive.com")
          : url();
      pause("selected", candidate);
      await settled("selected", "Fetch.fulfillRequest");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        profileId: "worldpay-eprotect",
        pageOrigin: origin,
        request: { method: "GET", url: candidate, body: "" },
      });
      expect(JSON.stringify(calls)).not.toContain(number);
      expect(JSON.stringify(events)).not.toContain("encryptedAccount");
      expect(JSON.stringify(events)).not.toContain("jsoncallback");
      const fulfilled = stub.commands.find(
        (c) =>
          c.method === "Fetch.fulfillRequest" &&
          c.params.requestId === "selected",
      );
      expect(
        Buffer.from(fulfilled!.params.body as string, "base64").toString(),
      ).toBe(response.outcome === "relayed" ? response.response.body : "");
    },
  );
  it("keeps Wix and Worldpay registered without cross-routing a hosted GET", async () => {
    expect(registered.map((handler) => handler.profileId)).toEqual(
      expect.arrayContaining(["wix", "worldpay-eprotect"]),
    );
    await arm(true, true, "live", true);
    pause("hosted-get");
    await settled("hosted-get", "Fetch.fulfillRequest");
    expect(calls.map((request) => request.profileId)).toEqual([
      "worldpay-eprotect",
    ]);
  });

  it("relays a ciphertext eProtect wrote a byte short", async () => {
    await arm();
    pause("short", url(1, 255));
    await settled("short", "Fetch.fulfillRequest");
    expect(calls).toHaveLength(1);
  });
  it("relays a recognized request when the app passes no processor list", async () => {
    await arm("default");
    pause("default");
    await settled("default", "Fetch.fulfillRequest");
    expect(calls).toHaveLength(1);
    expect(calls[0].profileId).toBe("worldpay-eprotect");
  });
  it("releases an operation after a definite refusal so the same request can be tried again", async () => {
    await arm();
    answer = async () => ({
      outcome: "refused",
      reason: "card_fields_invalid",
    });
    pause("refused");
    await settled("refused");
    answer = async () => response;
    pause("retry");
    await settled("retry", "Fetch.fulfillRequest");
    expect(calls).toHaveLength(2);
  });
  it("keeps an operation reserved when a relayed answer is withheld from the page", async () => {
    await arm();
    answer = async () => ({
      outcome: "relayed",
      response: { status: 200, headers: {}, body: number },
    });
    pause("withheld");
    await settled("withheld");
    pause("callback", url().replace("JS1_2", "JS1_3"));
    await settled("callback");
    expect(calls).toHaveLength(1);
  });
  it("leaves another person's card alone when the profile is off and the frame holds no placeholder", async () => {
    await arm(false);
    field.value = "";
    pause("unrelated");
    await settled("unrelated", "Fetch.continueRequest");
    expect(calls).toHaveLength(0);
  });
  it("refuses a registration whose URL carries the placeholder number when the profile is off", async () => {
    await arm(false);
    field.value = "";
    pause("off-number", url().replace("orderId=order-1", "orderId=" + number));
    await settled("off-number");
    expect(calls).toHaveLength(0);
  });
  it("refuses recognized requests when selection is off without generic fallback", async () => {
    await arm(false);
    pause("off");
    await settled("off");
    expect(calls).toHaveLength(0);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "failed",
        reason: "unsupported_encrypted_checkout",
      }),
    );
  });
  it.each([
    "wrong-frame",
    "no-placeholder",
    "removed",
    "duplicate-key",
    "secondary",
    "raw-number",
    "wrong-key",
    "wrong-resource",
    "unsafe-metadata",
    "card-metadata",
  ])("refuses %s without continuing or fetching", async (reason) => {
    await arm();
    let value = url();
    let extra = {};
    if (reason === "unsafe-metadata")
      value = value.replace("orderId=order-1", "orderId=%7B%7Btemplate%7D%7D");
    if (reason === "card-metadata")
      value = value.replace(
        "orderId=order-1",
        "orderId=order-4111111111111111",
      );
    if (reason === "wrong-frame") extra = { frameId: "unrelated" };
    if (reason === "no-placeholder") field.value = "";
    if (reason === "removed") field.isConnected = false;
    if (reason === "duplicate-key") value += "&publicKeyId=another";
    if (reason === "secondary")
      value = value.replace("request.eprotect", "secondary.eprotect");
    if (reason === "raw-number") value += "&accountNumber=" + number;
    if (reason === "wrong-key")
      value = value.replace("key-fixture", "bad%20key");
    if (reason === "wrong-resource") extra = { resourceType: "Document" };
    pause(reason, value, extra);
    await settled(reason);
    if (reason === "card-metadata") {
      await waitFor(
        () =>
          events.some(
            (e) => e.type === "failed" && e.reason === "card_shaped_metadata",
          ),
        "safe metadata reason",
      );
      expect(JSON.stringify(events)).not.toContain("4111111111111111");
    }
    expect(calls).toHaveLength(0);
    expect(
      stub.commands.some(
        (c) =>
          c.method === "Fetch.continueRequest" && c.params.requestId === reason,
      ),
    ).toBe(false);
  });
  it("refuses ambiguity across handlers without sending", async () => {
    await arm();
    handlers.push({ ...worldpayEprotectHandler, profileId: "duplicate" });
    pause("ambiguous");
    await settled("ambiguous");
    expect(calls).toHaveLength(0);
  });
  it("reserves an eProtect operation before a second JSONP callback can join or dispatch", async () => {
    await arm();
    let resolve!: (value: RelayResponse) => void;
    answer = () =>
      new Promise((done) => {
        resolve = done;
      });
    pause("first");
    await waitFor(() => calls.length === 1, "first dispatch");
    try {
      pause("same");
      pause("changed", url().replace("JS1_2", "JS1_9") + "&_=5");
      await settled("same");
      await settled("changed");
      expect(calls).toHaveLength(1);
    } finally {
      resolve(response);
    }
    await settled("first", "Fetch.fulfillRequest");
    pause("later");
    await settled("later");
    expect(calls).toHaveLength(1);
  });
  it("does not resend an identical candidate after unknown and never downgrades refused fresh ciphertext", async () => {
    await arm();
    answer = async () => ({ outcome: "unknown" });
    pause("first");
    await settled("first");
    pause("duplicate");
    await settled("duplicate");
    pause("cache", url() + "&_=2");
    await settled("cache");
    pause("callback", url().replace("JS1_2", "JS1_3"));
    await settled("callback");
    pause("both", url().replace("JS1_2", "JS1_4") + "&_=3");
    await settled("both");
    expect(calls[0].request.url).toBe(url());
    expect(calls).toHaveLength(1);
    answer = async () => ({
      outcome: "refused",
      reason: "card_fields_invalid",
    });
    pause("fresh", url(3));
    await settled("fresh");
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.profileId === "worldpay-eprotect")).toBe(
      true,
    );
    expect(
      stub.commands.some((c) => c.method === "Fetch.continueRequest"),
    ).toBe(false);
  });
  it.each(["live", "test"] as const)(
    "does not authorize the other endpoint using a %s selection",
    async (selected) => {
      await arm(true, false, selected);
      pause(
        "cross-environment",
        selected === "live"
          ? url().replace("vantivcnp.com", "vantivprelive.com")
          : url(),
      );
      await settled("cross-environment");
      expect(calls).toHaveLength(0);
      expect(
        stub.commands.some((c) => c.method === "Fetch.continueRequest"),
      ).toBe(false);
    },
  );
  it("refuses pre-live secondary failover", async () => {
    await arm(true, false, "test");
    pause(
      "prelive-secondary",
      url().replace(
        "request.eprotect.vantivcnp.com",
        "secondary.eprotect.vantivprelive.com",
      ),
    );
    await settled("prelive-secondary");
    expect(calls).toHaveLength(0);
    expect(
      stub.commands.some((c) => c.method === "Fetch.continueRequest"),
    ).toBe(false);
  });
});
