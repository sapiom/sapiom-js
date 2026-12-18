import { PSP_HANDLERS } from "./handler-registry";
import { cardConnectHandler } from "./cardconnect-handler";
import type { PspHandler } from "./psp-handler";
import { createContext, runInContext, type Context } from "node:vm";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import {
  attachInterceptor,
  type AttachOptions,
  type InterceptorHandle,
} from "./interceptor";
import { httpPaymentRelay } from "./relay";
import { TYPED_BINDING, HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import type { RelayRequest, RelayResponse } from "./contract";

const capturePlan = {
  version: 1,
  injectionRef: "22222222-2222-4222-8222-222222222222",
  rules: [
    {
      profileId: "cardconnect",
      environment: "test",
      url: "https://fts-uat.cardconnect.com/cardsecure/api/v1/ccn/tokenize",
      origin: "https://fts-uat.cardconnect.com",
      headers: ["accept", "content-type", "origin", "referer", "user-agent"],
      proof: "typed_frame",
      encryptedField: "account",
      equals: { encryptionhandler: "RSA_OAEP", source: "iToke", unique: false },
    },
    {
      profileId: "clover",
      environment: "test",
      url: "https://token-sandbox.dev.clover.com/v1/tokens",
      origin: "https://checkout.sandbox.dev.clover.com",
      headers: ["accept", "apikey", "content-type", "user-agent"],
      proof: "number_parts",
      container: "card",
      encryptedField: "encrypted_pan",
      absent: "public_key_hash",
      firstSix: "first6",
      lastFour: "last4",
    },
  ],
};

const origin = "https://fts-uat.cardconnect.com";
const url = origin + "/cardsecure/api/v1/ccn/tokenize";
const number = "4242424242424242";
const token = {
  outcome: "relayed" as const,
  response: {
    status: 200,
    headers: { "content-type": "application/json" },
    body: '{"errorcode":0,"token":"tok_test"}',
  },
};
const body = (seed = 1) =>
  JSON.stringify({
    account: Buffer.alloc(256, seed).toString("base64"),
    source: "iToke",
    encryptionhandler: "RSA_OAEP",
    unique: false,
    cvv: "000",
    expiry: "20294",
  });

describe("registered CardConnect relay protocol", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  let world: Context;
  let field: { value: string; isConnected: boolean };
  let calls: RelayRequest[];
  let answer: () => Promise<RelayResponse>;
  let activeOrigin = origin;
  async function arm(
    enabled = true,
    selection: Pick<AttachOptions, "processorProfiles"> = {
      processorProfiles: [{ profileId: "cardconnect", environment: "test" }],
    },
    processorOrigin = origin,
    merchantOrigin = "https://merchant.example",
    plan?: unknown,
  ) {
    const origin = processorOrigin;
    activeOrigin = origin;
    (PSP_HANDLERS as PspHandler[]).splice(
      0,
      PSP_HANDLERS.length,
      ...(enabled ? [cardConnectHandler] : []),
    );
    calls = [];
    answer = async () => token;
    const listeners: ((event: unknown) => void)[] = [];
    stub = await startCdpStub((command) => {
      if (command.method === "Target.getTargets") return { targetInfos: [] };
      if (command.method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: { id: "target-page" },
            childFrames: [{ frame: { id: "in-process-card" } }],
          },
        };
      if (command.method === "Runtime.evaluate") {
        if (command.params.expression === HELD_PLACEHOLDER_ORIGIN)
          return {
            result: { value: runInContext(HELD_PLACEHOLDER_ORIGIN, world) },
          };
        if (command.params.expression === "location.origin")
          return {
            result: {
              value: command.sessionId === "page" ? merchantOrigin : origin,
            },
          };
      }
      return undefined;
    });
    const relay = httpPaymentRelay({
      baseUrl: "https://api.sapiom.test",
      apiKey: "sk_test_fixture",
      transactionId: "11111111-1111-4111-8111-111111111111",
      fetchImpl: async (_input, init) => {
        const sent = JSON.parse(init?.body as string) as RelayRequest;
        if (String(_input).endsWith("/payment/handover-report"))
          return new Response('{"recorded":true}');
        expect(String(_input)).toContain("/payment/relay");
        expect(Object.keys(sent).sort()).toEqual([
          "idempotencyKey",
          "injectionRef",
          "pageOrigin",
          "pageUrl",
          "profileId",
          "request",
        ]);
        expect(sent).not.toHaveProperty("frame");
        expect(sent.request.headers).not.toHaveProperty("cookie");
        calls.push(sent);
        return new Response(JSON.stringify(await answer()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    handle = await attachInterceptor(stub.url, {
      ...selection,
      placeholder: {
        number,
        capturePlan: plan,
        injectionRef: "22222222-2222-4222-8222-222222222222",
      },
      relay,
      timeoutMs: 2000,
      attemptTimeoutMs: 1000,
    });
    for (const [sessionId, type, href] of [
      ["page", "page", merchantOrigin],
      ["frame", "iframe", origin + "/itoke/ajax-tokenizer.html"],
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
    world = createContext({
      location: { origin },
      [TYPED_BINDING]: () => undefined,
      document: {
        addEventListener: (name: string, fn: (event: unknown) => void) => {
          if (name === "input") listeners.push(fn);
        },
      },
    });
    const installed = stub.commands.find(
      (c) =>
        c.method === "Page.addScriptToEvaluateOnNewDocument" &&
        c.sessionId === "frame",
    );
    runInContext(installed!.params.source as string, world);
    field = { value: number, isConnected: true };
    for (const listener of listeners)
      listener({ target: field, composedPath: () => [field] });
  }
  function pause(id: string, seed = 1, extra: Record<string, unknown> = {}) {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "frame",
      params: {
        requestId: id,
        frameId: "target-frame",
        resourceType: "XHR",
        request: {
          method: "POST",
          url: activeOrigin + "/cardsecure/api/v1/ccn/tokenize",
          headers: { "Content-Type": "application/json", Cookie: "private" },
          postData: body(seed),
        },
        ...extra,
      },
    });
  }
  const settled = (id: string, method = "Fetch.fulfillRequest") =>
    waitFor(
      () =>
        stub.commands.some(
          (c) => c.method === method && c.params.requestId === id,
        ),
      `${id} ${method}`,
    );
  afterEach(async () => {
    (PSP_HANDLERS as PspHandler[]).splice(
      0,
      PSP_HANDLERS.length,
      cardConnectHandler,
    );
    await handle?.detach();
    await stub?.close();
  });
  it("applies purchase rules without a bundled handler or app selection", async () => {
    await arm(false, {}, origin, undefined, capturePlan);
    pause("planned");
    await settled("planned");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      profileId: "cardconnect",
      request: { url },
    });
  });
  it("uses a changed selector on the same SDK and pins it for this attachment", async () => {
    const changed = {
      ...capturePlan.rules[0],
      url: origin + "/updated-tokenizer",
    };
    await arm(false, {}, origin, undefined, {
      ...capturePlan,
      rules: [changed],
    });
    changed.url = origin + "/mutated";
    pause("old");
    await settled("old", "Fetch.continueRequest");
    pause("new", 1, {
      request: {
        method: "POST",
        url: origin + "/updated-tokenizer",
        postData: body(),
        headers: { Cookie: "never", Authorization: "never" },
      },
    });
    await settled("new");
    expect(calls).toHaveLength(1);
    expect(calls[0].request.headers).toEqual({ origin });
  });
  it("keeps an explicit empty selection restrictive even with a plan", async () => {
    await arm(true, { processorProfiles: [] }, origin, undefined, capturePlan);
    pause("restricted");
    await settled("restricted", "Fetch.failRequest");
    expect(calls).toHaveLength(0);
  });
  it("stops on disagreement with another registered profile", async () => {
    const conflicting = {
      ...capturePlan,
      rules: [{ ...capturePlan.rules[0], profileId: "different" }],
    };
    await arm(true, {}, origin, undefined, conflicting);
    pause("conflict");
    await settled("conflict", "Fetch.failRequest");
    expect(calls).toHaveLength(0);
  });
  it.each([
    ["omitted", {}],
    ["empty", { processorProfiles: [] }],
    [
      "opposite",
      {
        processorProfiles: [{ profileId: "cardconnect", environment: "live" }],
      },
    ],
  ] as const)(
    "continues ordinary traffic but refuses the observed placeholder when selection is %s",
    async (_name, selection) => {
      await arm(true, selection);
      field.value = "ordinary";
      pause("ordinary");
      await settled("ordinary", "Fetch.continueRequest");
      field.value = number;
      pause("held");
      await settled("held", "Fetch.failRequest");
      expect(calls).toHaveLength(0);
      expect(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" &&
            c.params.requestId === "held",
        ),
      ).toBe(false);
    },
  );
  it.each(["20294", "202911"])(
    "accepts synthetic Insight live-frame shape with clear expiry %s",
    async (expiry) => {
      const live = "https://fts.cardconnect.com";
      await arm(
        true,
        {
          processorProfiles: [
            { profileId: "cardconnect", environment: "live" },
          ],
        },
        live,
        "https://insight.org",
      );
      const payload = JSON.stringify({ ...JSON.parse(body()), expiry });
      pause("insight", 1, {
        request: {
          method: "POST",
          url: live + "/cardsecure/api/v1/ccn/tokenize",
          headers: { "Content-Type": "application/json" },
          postData: payload,
        },
      });
      await settled("insight");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        profileId: "cardconnect",
        pageOrigin: "https://insight.org",
        request: {
          url: live + "/cardsecure/api/v1/ccn/tokenize",
          body: payload,
        },
      });
      expect(JSON.parse(calls[0].request.body)).toMatchObject({
        cvv: "000",
        expiry,
        source: "iToke",
        encryptionhandler: "RSA_OAEP",
        unique: false,
      });
    },
  );
  it("does not use a legacy route or forward the original after selected backend refusal", async () => {
    await arm();
    answer = async () => ({
      outcome: "refused",
      reason: "provider_unavailable",
    });
    pause("refused");
    await settled("refused", "Fetch.failRequest");
    expect(calls).toHaveLength(1);
    expect(calls[0].profileId).toBe("cardconnect");
    expect(
      stub.commands.some(
        (c) =>
          c.method === "Fetch.continueRequest" &&
          c.params.requestId === "refused",
      ),
    ).toBe(false);
  });
  it("sends the current strict envelope and preserves repeated fresh ciphertext as distinct attempts", async () => {
    await arm();
    pause("first");
    await settled("first");
    pause("second", 2);
    await settled("second");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      profileId: "cardconnect",
      pageOrigin: "https://merchant.example",
    });
    expect(calls[0].idempotencyKey).not.toBe(calls[1].idempotencyKey);
    expect(JSON.stringify(calls)).not.toContain(number);
  });
  it("coalesces identical concurrent pauses under the same idempotency key", async () => {
    await arm();
    let resolve!: (value: RelayResponse) => void;
    answer = () =>
      new Promise((r) => {
        resolve = r;
      });
    pause("same-one");
    await waitFor(() => calls.length === 1, "first relay");
    pause("same-two");
    await new Promise((r) => setTimeout(r, 30));
    resolve(token);
    await settled("same-one");
    await settled("same-two");
    expect(calls).toHaveLength(1);
  });
  it("keeps duplicate unknown local and submits changed ciphertext only for backend admission", async () => {
    await arm();
    answer = async () =>
      calls.length === 1
        ? { outcome: "unknown" }
        : { outcome: "refused", reason: "already_relayed", retryable: false };
    pause("unknown");
    await settled("unknown", "Fetch.failRequest");
    pause("identical");
    await settled("identical", "Fetch.failRequest");
    pause("fresh", 2);
    await settled("fresh", "Fetch.failRequest");
    expect(calls).toHaveLength(2);
    expect(
      calls.every(
        (call) =>
          call.profileId === "cardconnect" &&
          call.injectionRef === calls[0].injectionRef,
      ),
    ).toBe(true);
  });
  it("recognizes an in-process child by its frame context but never the top-level document", async () => {
    await arm();
    for (const [id, frameId] of [
      [8, "in-process-card"],
      [9, "target-page"],
    ] as const)
      stub.emit({
        method: "Runtime.executionContextCreated",
        sessionId: "page",
        params: {
          context: {
            id,
            name: ADYEN_WATCH_WORLD,
            auxData: { isDefault: false, frameId },
          },
        },
      });
    const emit = (id: string, frameId: string) =>
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "page",
        params: {
          requestId: id,
          frameId,
          resourceType: "XHR",
          request: {
            method: "POST",
            url,
            headers: { "Content-Type": "application/json" },
            postData: body(),
          },
        },
      });
    emit("child", "in-process-card");
    await settled("child");
    emit("top", "target-page");
    await settled("top", "Fetch.continueRequest");
    expect(calls).toHaveLength(1);
  });

  it.each([
    "off",
    "overwritten",
    "removed",
    "navigation",
    "wrong-frame",
    "document",
  ] as const)("continues untouched for %s", async (reason) => {
    await arm(reason !== "off");
    if (reason === "overwritten") field.value = "4111111111111111";
    if (reason === "removed") field.isConnected = false;
    if (reason === "navigation")
      stub.emit({
        method: "Runtime.executionContextsCleared",
        sessionId: "frame",
        params: {},
      });
    pause(
      "ordinary",
      1,
      reason === "wrong-frame"
        ? { frameId: "other" }
        : reason === "document"
          ? { resourceType: "Document" }
          : {},
    );
    await settled("ordinary", "Fetch.continueRequest");
    expect(calls).toHaveLength(0);
  });
});

describe("CardConnect handler request boundary", () => {
  it.each(["test", "live"] as const)(
    "recognizes only the exact %s host with matching frame evidence",
    async (mode) => {
      const origin =
        mode === "test"
          ? "https://fts-uat.cardconnect.com"
          : "https://fts.cardconnect.com";
      const input = {
        url: origin + "/cardsecure/api/v1/ccn/tokenize",
        method: "POST",
        body: body(),
        frameId: "child",
        resourceType: "XHR",
        observedHashes: [],
      };
      const ports = {
        frameInSession: async () => true,
        placeholderOrigin: async () => origin,
      };
      expect(await cardConnectHandler.recognise(input, ports)).toMatchObject({
        origin,
      });
      expect(
        await cardConnectHandler.recognise(
          { ...input, url: input.url + "?redirect=evil" },
          ports,
        ),
      ).toBeUndefined();
      expect(
        await cardConnectHandler.recognise(input, {
          ...ports,
          placeholderOrigin: async () => "https://other.example",
        }),
      ).toBeUndefined();
      expect(
        await cardConnectHandler.recognise(input, {
          ...ports,
          frameInSession: async () => false,
        }),
      ).toBeUndefined();
    },
  );
});
