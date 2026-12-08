import { createContext, runInContext, type Context } from "node:vm";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";
import { httpPaymentRelay } from "./relay";
import { TYPED_BINDING, HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import type { RelayRequest, RelayResponse } from "./contract";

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

describe.each([false, true])(
  "opt-in CardConnect relay protocol (siblings=%s)",
  (siblings) => {
    let stub: CdpStub;
    let handle: InterceptorHandle;
    let world: Context;
    let field: { value: string; isConnected: boolean };
    let calls: RelayRequest[];
    let answer: () => Promise<RelayResponse>;
    let events: InterceptorEvent[];
    let relayOrdinals: (number | undefined)[];
    async function arm(
      enabled = true,
      correlation = false,
      merchantOrigin = "https://merchant.example",
    ) {
      events = [];
      relayOrdinals = [];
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
                value:
                  command.sessionId === "page"
                    ? "https://merchant.example"
                    : origin,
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
        ...(siblings
          ? {
              bolt: { environment: "sandbox" as const, cvc: "123" },
              flowersContinuation: true,
            }
          : {}),
        placeholder: {
          number,
          injectionRef: "22222222-2222-4222-8222-222222222222",
        },
        requestCorrelation: correlation,
        relay: {
          ...relay,
          relay(request, options) {
            relayOrdinals.push(options?.requestOrdinal);
            return relay.relay(request, options);
          },
        },
        ...(enabled ? { cardConnectMode: "test" as const } : {}),
        timeoutMs: 2000,
        attemptTimeoutMs: 1000,
      });
      handle.on((event) => events.push(event));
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
            url,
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
      await handle?.detach();
      await stub?.close();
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
      await arm(true, true);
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
      await waitFor(
        () => events.filter((event) => event.type === "relayed").length === 2,
        "both correlated terminals",
      );
      const terminal = events.filter((event) => event.type === "relayed");
      expect(new Set(terminal.map((event) => event.requestOrdinal)).size).toBe(
        2,
      );
      expect(terminal.map((event) => event.relayRequestOrdinal)).toEqual([
        relayOrdinals[0],
        relayOrdinals[0],
      ]);
      expect(relayOrdinals).toEqual([expect.any(Number)]);
      expect(calls).toHaveLength(1);
    });
    if (siblings)
      it("correlates interleaved repeated Flowers and CardConnect flights independently", async () => {
        const merchant = "https://www.harryanddavid.com";
        await arm(true, true, merchant);
        const replies: ((value: RelayResponse) => void)[] = [];
        answer = () => new Promise((resolve) => replies.push(resolve));
        const flowers = (id: string) =>
          stub.emit({
            method: "Fetch.requestPaused",
            sessionId: "page",
            params: {
              requestId: id,
              frameId: "target-page",
              resourceType: "Fetch",
              request: {
                url: `${merchant}/r/api/checkout/v2/cart/cart-a/submitcart`,
                method: "POST",
                headers: { "content-type": "application/json" },
                hasPostData: true,
                postData:
                  '{"payment":{"accountNumber":"synthetic-token","cvv":"000","expirationMonth":"04","expirationYear":"2029","lastFourDigits":"4242","isCardTokenized":true}}',
              },
            },
          });
        pause("interleaved-card-a");
        await waitFor(() => calls.length === 1, "CardConnect flight started");
        flowers("interleaved-flowers-a");
        await waitFor(() => calls.length === 2, "Flowers flight started");
        pause("interleaved-card-b");
        flowers("interleaved-flowers-b");
        await waitFor(
          () => events.filter((event) => event.type === "paused").length === 4,
          "four pauses observed",
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(calls.map((call) => call.profileId)).toEqual([
          "cardconnect",
          "flowers-order",
        ]);
        replies[1](token);
        await waitFor(
          () => events.filter((event) => event.type === "relayed").length === 2,
          "Flowers waiters completed first",
        );
        replies[0](token);
        await waitFor(
          () => events.filter((event) => event.type === "relayed").length === 4,
          "both flights completed",
        );
        const terminal = events.filter((event) => event.type === "relayed");
        expect(
          new Set(terminal.map((event) => event.requestOrdinal)).size,
        ).toBe(4);
        expect(
          terminal.slice(0, 2).map((event) => event.relayRequestOrdinal),
        ).toEqual([relayOrdinals[1], relayOrdinals[1]]);
        expect(
          terminal.slice(2).map((event) => event.relayRequestOrdinal),
        ).toEqual([relayOrdinals[0], relayOrdinals[0]]);
        expect(relayOrdinals).toEqual([expect.any(Number), expect.any(Number)]);
        expect(relayOrdinals[0]).not.toBe(relayOrdinals[1]);
        expect(calls).toHaveLength(2);
      });
    it("does not resend identical or newly encrypted requests after unknown", async () => {
      await arm();
      answer = async () => ({ outcome: "unknown" });
      pause("unknown");
      await settled("unknown", "Fetch.failRequest");
      pause("identical");
      await settled("identical", "Fetch.failRequest");
      pause("fresh", 2);
      await settled("fresh", "Fetch.failRequest");
      expect(calls).toHaveLength(1);
    });
    it("recognizes an in-process child by its frame context but never the top-level document", async () => {
      await arm(true, true);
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
      await waitFor(
        () => events.some((event) => event.type === "relayed"),
        "child terminal",
      );
      expect(events.find((event) => event.type === "relayed")).toMatchObject({
        requestOrdinal: relayOrdinals[0],
        relayRequestOrdinal: relayOrdinals[0],
      });
      expect(relayOrdinals).toEqual([expect.any(Number)]);
      expect(calls).toHaveLength(1);
    });
    it("stops a distinct polling flight when another flight becomes unknown", async () => {
      await arm();
      let release!: (value: RelayResponse) => void;
      answer = () =>
        calls.length === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Promise.resolve({
              outcome: "refused",
              reason: "relay_in_progress",
              retryable: true,
            });
      pause("held-first");
      await waitFor(() => calls.length === 1, "held first");
      pause("backoff", 2);
      await waitFor(() => calls.length === 2, "second backoff");
      release({ outcome: "unknown" });
      await settled("held-first", "Fetch.failRequest");
      await settled("backoff", "Fetch.failRequest");
      expect(calls).toHaveLength(2);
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
  },
);
