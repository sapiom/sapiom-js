import { SealedDocumentSession } from "./sealed-exchange";
import type { InterceptorEvent } from "./interceptor";
import nacl from "tweetnacl";
import { BOLT_EXCHANGE, boltEndpoint } from "./bolt";
import { PSP_HANDLERS } from "./handler-registry";
import type { PspHandler } from "./psp-handler";
const handlers = PSP_HANDLERS as PspHandler[];
const originalHandlers = [...handlers];
// Fixture-only pure provider. No production registry entry is added by this mechanism.
const sealedHandler: PspHandler = {
  profileId: "bolt-sealed",
  sealedExchange: BOLT_EXCHANGE,
  async recognise(request) {
    if (request.method === "OPTIONS") return;
    try {
      boltEndpoint(request.url, "/token");
    } catch {
      return;
    }
    return {
      environment: request.url.includes("sandbox") ? "test" : "live",
      delivery: { kind: "sealed-exchange" },
      forwardHeaders: [
        "accept",
        "content-type",
        "origin",
        "referer",
        "user-agent",
      ],
    };
  },
};
import { attachInterceptor, type InterceptorHandle } from "./interceptor";
import type { RelayRequest } from "./contract";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";

const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64");
const placeholder = {
  number: "4242424242424242",
  injectionRef: "injection-bolt",
};
const origin = "https://sandbox.bolttk.com";

describe.each([false, true])(
  "Bolt registered Fetch flow (siblings=%s)",
  (siblings) => {
    let stub: CdpStub;
    let handle: InterceptorHandle;
    let processor: nacl.BoxKeyPair;
    let requests: RelayRequest[];
    let loader: string;
    let pendingRelay: Promise<void> | undefined;
    let refuse = false;
    let uncertain = false;
    let events: InterceptorEvent[];
    let relayOrdinals: (number | undefined)[];
    let delayedKeyAck: Promise<object> | undefined;
    afterEach(async () => {
      await handle?.detach();
      await stub?.close();
      jest.restoreAllMocks();
      handlers.splice(0, handlers.length, ...originalHandlers);
    });
    async function setup(
      enabled = true,
      selection: import("./interceptor").AttachOptions["processorProfiles"] = [
        { profileId: "bolt-sealed", environment: "test" },
      ],
      timeoutMs?: number,
    ) {
      pendingRelay = undefined;
      delayedKeyAck = undefined;
      refuse = false;
      uncertain = false;
      events = [];
      relayOrdinals = [];
      processor = nacl.box.keyPair();
      requests = [];
      loader = "loader-1";
      jest.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        expect(String(input)).toBe(
          "https://tokenizer-sandbox.boltapp.com/public_key",
        );
        return new Response(b64(processor.publicKey));
      });
      stub = await startCdpStub((command) => {
        if (
          command.method === "Fetch.fulfillRequest" &&
          command.params.requestId === "delayed-key"
        )
          return delayedKeyAck;
        if (command.method === "Target.getTargets") return { targetInfos: [] };
        if (command.method === "Page.getFrameTree")
          return { frameTree: { frame: { id: "frame", loaderId: loader } } };
        if (command.method === "Fetch.getResponseBody")
          return { body: b64(processor.publicKey), base64Encoded: false };
        if (command.method === "Runtime.evaluate")
          return { result: { type: "string", value: "https://shop.example" } };
        return undefined;
      });
      handlers.splice(
        0,
        handlers.length,
        ...(enabled ? [sealedHandler] : []),
        ...(siblings
          ? [{ profileId: "unrelated", recognise: async () => undefined }]
          : []),
      );
      handle = await attachInterceptor(stub.url, {
        processorProfiles: selection,
        timeoutMs,
        placeholder: { ...placeholder, cvc: "123" },
        requestCorrelation: true,
        relay: {
          async relay(request, options) {
            requests.push(request);
            relayOrdinals.push(options?.requestOrdinal);
            await pendingRelay;
            if (uncertain) return { outcome: "unknown" };
            if (refuse)
              return { outcome: "refused", reason: "card_fields_invalid" };
            const envelope = JSON.parse(request.request.body);
            const { createHash } = await import("node:crypto");
            return {
              outcome: "relayed",
              response: {
                status: 200,
                headers: {
                  "Access-Control-Allow-Origin": "https://wrong.example",
                  "Access-Control-Allow-Credentials": "false",
                  "Content-Type": "text/plain",
                },
                body: JSON.stringify({
                  documentId: createHash("sha256")
                    .update(
                      JSON.stringify([
                        "session",
                        "frame",
                        "loader-1",
                        placeholder.injectionRef,
                      ]),
                    )
                    .digest("hex"),
                  requestHash: envelope.requestHash,
                  recipientKey: envelope.recipientKey,
                  token: "token_synthetic",
                }),
              },
            };
          },
        },
      });
      handle.on((event) => events.push(event));
      stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "session",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "target",
            type: "page",
            url: "https://shop.example/checkout",
          },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) => c.method === "Runtime.runIfWaitingForDebugger",
          ),
        "armed",
      );
    }
    function pause(id: string, url: string, body?: string, response = false) {
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "session",
        params: {
          requestId: id,
          frameId: "frame",
          ...(response ? { responseStatusCode: 200 } : {}),
          request: {
            url,
            method: body ? "POST" : "GET",
            ...(body ? { postData: body, hasPostData: true } : {}),
            headers: { "content-type": "application/json" },
          },
        },
      });
    }
    async function key(id = "key") {
      pause(id, `${origin}/public_key`);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.interceptResponse === true &&
              c.params.requestId === id,
          ),
        "key watched",
      );
      pause(id, `${origin}/public_key`, undefined, true);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.fulfillRequest" && c.params.requestId === id,
          ),
        "key fulfilled",
      );
      return Buffer.from(
        String(
          stub.commands.find(
            (c) =>
              c.method === "Fetch.fulfillRequest" && c.params.requestId === id,
          )!.params.body,
        ),
        "base64",
      ).toString();
    }
    function sealed(publicKey: string) {
      const sender = nacl.box.keyPair();
      const nonce = nacl.randomBytes(24);
      return {
        sender,
        body: JSON.stringify({
          public_key: b64(sender.publicKey),
          nonce: b64(nonce),
          payload: b64(
            nacl.box(
              Buffer.from(
                JSON.stringify({ cc: placeholder.number, cvv: "123" }),
              ),
              nonce,
              Buffer.from(publicKey, "base64"),
              sender.secretKey,
            ),
          ),
        }),
      };
    }
    it("substitutes the key, routes the sealed placeholder and reseals the bounded token to the original page", async () => {
      await setup();
      const substitute = await key();
      const card = sealed(substitute);
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "session",
        params: {
          requestId: "preflight",
          frameId: "frame",
          request: {
            method: "OPTIONS",
            url: `${origin}/token`,
            headers: {
              "access-control-request-method": "POST",
              origin: "https://shop.example",
            },
          },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "preflight",
          ),
        "preflight continued",
      );
      pause("token", `${origin}/token`, card.body);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.fulfillRequest" &&
              c.params.requestId === "token",
          ),
        "token fulfilled",
      );
      expect(
        stub.commands.find(
          (c) =>
            c.method === "Fetch.fulfillRequest" &&
            c.params.requestId === "token",
        )!.params.responseHeaders,
      ).toEqual(
        expect.arrayContaining([
          {
            name: "access-control-allow-origin",
            value: "https://shop.example",
          },
          { name: "access-control-allow-credentials", value: "true" },
        ]),
      );
      const deliveredHeaders = stub.commands.find(
        (c) =>
          c.method === "Fetch.fulfillRequest" && c.params.requestId === "token",
      )!.params.responseHeaders as { name: string; value: string }[];
      for (const name of [
        "access-control-allow-origin",
        "access-control-allow-credentials",
        "content-type",
      ])
        expect(
          deliveredHeaders.filter(
            (header) => header.name.toLowerCase() === name,
          ),
        ).toHaveLength(1);
      expect(requests).toHaveLength(1);
      expect(requests[0].profileId).toBe("bolt-sealed");
      const envelope = JSON.parse(requests[0].request.body);
      expect(envelope.sealedBody).toBe(card.body);
      expect(envelope.recipientKey).toBe(b64(processor.publicKey));
      const response = JSON.parse(
        Buffer.from(
          String(
            stub.commands.find(
              (c) =>
                c.method === "Fetch.fulfillRequest" &&
                c.params.requestId === "token",
            )!.params.body,
          ),
          "base64",
        ).toString(),
      );
      const opened = nacl.box.open(
        Buffer.from(response.payload, "base64"),
        Buffer.from(response.nonce, "base64"),
        Buffer.from(substitute, "base64"),
        card.sender.secretKey,
      );
      expect(JSON.parse(Buffer.from(opened!).toString())).toEqual({
        token: "token_synthetic",
      });
      expect(JSON.stringify(response)).not.toContain(envelope.standInSecret);
    });
    it("rejects a token before relay when the document key cannot cover the relay deadline", async () => {
      let now = Date.now();
      jest.spyOn(Date, "now").mockImplementation(() => now);
      await setup();
      const substitute = await key();
      now += 70_000;
      pause("token", `${origin}/token`, sealed(substitute).body);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "token",
          ),
        "late token refused",
      );
      expect(requests).toEqual([]);
    });
    it("allows a new public-key fetch after a failed sibling lookup in the same document", async () => {
      await setup();
      jest
        .mocked(fetch)
        .mockRejectedValueOnce(new Error("synthetic lookup failure"));
      pause("key", `${origin}/public_key`);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "key",
          ),
        "key watched",
      );
      pause("key", `${origin}/public_key`, undefined, true);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" && c.params.requestId === "key",
          ),
        "key failed",
      );
      const substitute = await key("key-retry");
      expect(Buffer.from(substitute, "base64")).toHaveLength(32);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(requests).toEqual([]);
    });
    it("rejects unusable sealed-exchange timeout configuration before attaching", async () => {
      handlers.splice(0, handlers.length, sealedHandler);
      await expect(
        attachInterceptor("ws://127.0.0.1:1", {
          processorProfiles: [
            { profileId: "bolt-sealed", environment: "test" },
          ],
          placeholder: { ...placeholder, cvc: "123" },
          timeoutMs: 120_000,
          relay: { relay: async () => ({ outcome: "unknown" }) },
        }),
      ).rejects.toThrow("Sealed exchange timeoutMs must be below 119000");
    });
    it("refreshes a key whose remaining lifetime cannot cover the relay window", async () => {
      let now = Date.now();
      jest.spyOn(Date, "now").mockImplementation(() => now);
      await setup();
      const first = await key();
      now += 70_000;
      const refreshed = await key("refreshed-key");
      expect(refreshed).not.toBe(first);
      pause("token", `${origin}/token`, sealed(refreshed).body);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.fulfillRequest" &&
              c.params.requestId === "token",
          ),
        "refreshed token fulfilled",
      );
      expect(requests).toHaveLength(1);
    });
    it("protects an active continuation and releases it after a terminal refusal", async () => {
      await setup();
      const substitute = await key();
      let complete!: () => void;
      pendingRelay = new Promise<void>((resolve) => {
        complete = resolve;
      });
      refuse = true;
      pause("token", `${origin}/token`, sealed(substitute).body);
      await waitFor(() => requests.length === 1, "relay entered");
      pause("competing-key", `${origin}/public_key`);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "competing-key",
          ),
        "active key protected",
      );
      complete();
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "token",
          ),
        "token refused",
      );
      const fresh = await key("after-refusal");
      expect(fresh).not.toBe(substitute);
      expect(requests).toHaveLength(1);
    });
    it.each([false, true])(
      "settles duplicate waiters once (navigation=%s)",
      async (navigate) => {
        await setup();
        const substitute = await key();
        const card = sealed(substitute);
        const captured = jest.spyOn(
          SealedDocumentSession.prototype,
          "relayEnvelope",
        );
        let complete!: () => void;
        pendingRelay = new Promise<void>((resolve) => {
          complete = resolve;
        });
        pause("duplicate-a", `${origin}/token`, card.body);
        pause("duplicate-b", `${origin}/token`, card.body);
        await waitFor(
          () => captured.mock.calls.length === 2 && requests.length === 1,
          "both captures share send",
        );
        if (navigate) {
          const closed = jest.spyOn(SealedDocumentSession.prototype, "close");
          stub.emit({
            method: "Page.frameNavigated",
            sessionId: "session",
            params: { frame: { id: "frame", loaderId: "loader-2" } },
          });
          await waitFor(
            () => closed.mock.calls.length > 0,
            "navigation retired document",
          );
        }
        complete();
        const method = navigate ? "Fetch.failRequest" : "Fetch.fulfillRequest";
        await waitFor(
          () =>
            ["duplicate-a", "duplicate-b"].every((id) =>
              stub.commands.some(
                (c) => c.method === method && c.params.requestId === id,
              ),
            ),
          "both waiters settled",
        );
        expect(requests).toHaveLength(1);
        const terminalType = navigate ? "failed" : "relayed";
        await waitFor(
          () =>
            events.filter((event) => event.type === terminalType).length === 2,
          "both correlated terminal acknowledgements",
        );
        const terminal = events.filter((event) => event.type === terminalType);
        expect(
          new Set(terminal.map((event) => event.requestOrdinal)).size,
        ).toBe(2);
        expect(terminal.map((event) => event.relayRequestOrdinal)).toEqual([
          relayOrdinals[0],
          relayOrdinals[0],
        ]);
        expect(relayOrdinals).toEqual([expect.any(Number)]);
        if (!navigate) {
          const bodies = stub.commands
            .filter(
              (c) =>
                c.method === method &&
                String(c.params.requestId).startsWith("duplicate-"),
            )
            .map((c) => c.params.body);
          expect(bodies[0]).toBe(bodies[1]);
          const fresh = await key("after-duplicates");
          expect(fresh).not.toBe(substitute);
        }
      },
    );
    it.each([false, true])(
      "preserves the active token across a late key response (ack=%s)",
      async (acknowledgement) => {
        await setup();
        const substitute = await key();
        pause("delayed-key", `${origin}/public_key`);
        await waitFor(
          () =>
            stub.commands.some(
              (c) =>
                c.method === "Fetch.continueRequest" &&
                c.params.requestId === "delayed-key",
            ),
          "second key admitted",
        );
        let acknowledge!: () => void;
        if (acknowledgement) {
          delayedKeyAck = new Promise<object>((resolve) => {
            acknowledge = () => resolve({});
          });
          pause("delayed-key", `${origin}/public_key`, undefined, true);
          await waitFor(
            () =>
              stub.commands.some(
                (c) =>
                  c.method === "Fetch.fulfillRequest" &&
                  c.params.requestId === "delayed-key",
              ),
            "second key awaiting ack",
          );
        }
        let complete!: () => void;
        pendingRelay = new Promise<void>((resolve) => {
          complete = resolve;
        });
        pause("token", `${origin}/token`, sealed(substitute).body);
        await waitFor(() => requests.length === 1, "token in flight");
        if (acknowledgement) {
          const ack = jest.spyOn(
            SealedDocumentSession.prototype,
            "keyFulfilled",
          );
          acknowledge();
          await waitFor(
            () => ack.mock.calls.length > 0,
            "late acknowledgement processed",
          );
        } else {
          pause("delayed-key", `${origin}/public_key`, undefined, true);
          await waitFor(
            () =>
              stub.commands.some(
                (c) =>
                  c.method === "Fetch.failRequest" &&
                  c.params.requestId === "delayed-key",
              ),
            "late key refused",
          );
        }
        complete();
        await waitFor(
          () =>
            stub.commands.some(
              (c) =>
                c.method === "Fetch.fulfillRequest" &&
                c.params.requestId === "token",
            ),
          "original token fulfilled",
        );
        expect(requests).toHaveLength(1);
      },
    );
    it.each(["network-error", "detach"])(
      "reclaims pending key capacity after %s",
      async (cause) => {
        await setup();
        let clock = Date.now();
        if (cause === "detach")
          jest.spyOn(Date, "now").mockImplementation(() => clock);
        for (let index = 0; index < 64; index++) {
          if (cause === "detach") clock += 121_000;
          const id = `orphan-${index}`;
          pause(id, `${origin}/public_key`);
          await waitFor(
            () =>
              stub.commands.some(
                (c) =>
                  c.method === "Fetch.continueRequest" &&
                  c.params.requestId === id,
              ),
            "key admitted",
          );
          if (cause === "network-error") {
            stub.emit({
              method: "Fetch.requestPaused",
              sessionId: "session",
              params: {
                requestId: id,
                frameId: "frame",
                responseErrorReason: "Failed",
                request: {
                  url: `${origin}/public_key`,
                  method: "GET",
                  headers: {},
                },
              },
            });
            await waitFor(
              () =>
                stub.commands.some(
                  (c) =>
                    c.method === "Fetch.failRequest" &&
                    c.params.requestId === id,
                ),
              "failed response settled",
            );
            expect(
              stub.commands.filter(
                (c) =>
                  c.method === "Fetch.continueRequest" &&
                  c.params.requestId === id,
              ),
            ).toHaveLength(1);
          }
        }
        if (cause === "detach") {
          stub.emit({
            method: "Target.detachedFromTarget",
            params: { sessionId: "session", targetId: "target" },
          });
          stub.emit({
            method: "Target.attachedToTarget",
            params: {
              sessionId: "session",
              waitingForDebugger: true,
              targetInfo: {
                targetId: "target",
                type: "page",
                url: "https://shop.example/checkout",
              },
            },
          });
          await waitFor(
            () =>
              stub.commands.filter(
                (c) => c.method === "Runtime.runIfWaitingForDebugger",
              ).length === 2,
            "replacement target armed",
          );
        }
        expect(await key("recovered-key")).toBeTruthy();
        expect(requests).toHaveLength(0);
      },
    );
    it("never sends an identical request or falls through after an unknown relay outcome", async () => {
      await setup();
      const substitute = await key();
      const card = sealed(substitute);
      uncertain = true;
      pause("unknown-first", `${origin}/token`, card.body);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "unknown-first",
          ),
        "first unknown",
      );
      pause("unknown-again", `${origin}/token`, card.body);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "unknown-again",
          ),
        "duplicate unknown",
      );
      expect(requests).toHaveLength(1);
      expect(requests[0].profileId).toBe("bolt-sealed");
      expect(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" &&
            String(c.params.requestId).startsWith("unknown-"),
        ),
      ).toBe(false);
    });
    it("refuses unselected-token fallback after a rejected key acknowledgement without blocking another document", async () => {
      await setup();
      let rejectAck!: (error: Error) => void;
      delayedKeyAck = new Promise((_resolve, reject) => {
        rejectAck = reject;
      });
      const substitute = await key("delayed-key");
      rejectAck(new Error("acknowledgement lost"));
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "delayed-key",
          ),
        "key acknowledgement failed",
      );
      pause(
        "owned-opposite",
        "https://production.bolttk.com/token",
        sealed(substitute).body,
      );
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "owned-opposite",
          ),
        "owned ciphertext refused",
      );
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "session",
        params: {
          requestId: "independent",
          frameId: "other-document",
          request: {
            url: "https://production.bolttk.com/token",
            method: "POST",
            postData: "ordinary",
            hasPostData: true,
            headers: {},
          },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "independent",
          ),
        "independent document continues",
      );
      expect(requests).toHaveLength(0);
      expect(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" &&
            c.params.requestId === "owned-opposite",
        ),
      ).toBe(false);
    });
    it("leaves unselected key and ordinary token traffic untouched but refuses a held placeholder submission", async () => {
      await setup(true, [], 120_000);
      pause("ordinary-key", `${origin}/public_key`);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "ordinary-key",
          ),
        "ordinary key",
      );
      expect(fetch).not.toHaveBeenCalled();
      pause("ordinary-token", `${origin}/token`, "unrelated");
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "ordinary-token",
          ),
        "ordinary token",
      );
      pause(
        "held-unselected",
        `${origin}/token`,
        JSON.stringify({ number: placeholder.number }),
      );
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.failRequest" &&
              c.params.requestId === "held-unselected",
          ),
        "held refused",
      );
      expect(requests).toHaveLength(0);
    });
    it("leaves key requests untouched when disabled", async () => {
      await setup(false);
      pause("key", `${origin}/public_key`);
      await waitFor(
        () =>
          stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "key",
          ),
        "continued",
      );
      expect(
        stub.commands.find((c) => c.method === "Fetch.continueRequest")!.params
          .interceptResponse,
      ).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
    });
    it.each(["navigation", "unobserved", "wrong_environment"])(
      "refuses %s without relaying sealed bytes",
      async (cause) => {
        await setup();
        const substitute =
          cause === "unobserved" ? b64(processor.publicKey) : await key();
        if (cause === "navigation") {
          loader = "loader-2";
          stub.emit({
            method: "Page.frameNavigated",
            sessionId: "session",
            params: { frame: { id: "frame", loaderId: loader } },
          });
        }
        pause(
          "token",
          `${cause === "wrong_environment" ? "https://production.bolttk.com" : origin}/token`,
          sealed(substitute).body,
        );
        await waitFor(
          () =>
            stub.commands.some(
              (c) =>
                c.method === "Fetch.failRequest" &&
                c.params.requestId === "token",
            ),
          "refused",
        );
        expect(requests).toEqual([]);
      },
    );
  },
);
