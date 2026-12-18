import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import { isNeweggGuestSave } from "./newegg-guest";
import { HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import { guestSave } from "../test/newegg-guest";

const { origin, page, url: endpoint, data } = guestSave;
const url = endpoint + "?fixture=private";
const request = { url, method: "POST", resourceType: "XHR" };
const card = data.CreditCard;
const body = JSON.stringify(data);
const optedOut = JSON.stringify({
  ...data,
  CreditCard: { ...card, DoNotSave: true },
});

describe("encrypted guest saves", () => {
  it("requires the guest operation and both encrypted fields", () => {
    expect(isNeweggGuestSave(request, body)).toBe(true);
    expect(isNeweggGuestSave(request, optedOut)).toBe(true);
    const shorter = {
      ...card,
      CreditCardNumber2: Buffer.alloc(32, 1).toString("base64"),
      Cvv22: Buffer.alloc(32, 2).toString("base64"),
    };
    expect(
      isNeweggGuestSave(
        request,
        JSON.stringify({ Billing: {}, CreditCard: shorter }),
      ),
    ).toBe(true);
    expect(
      isNeweggGuestSave(
        { ...request, resourceType: "Fetch", url: url.split("?")[0] },
        body,
      ),
    ).toBe(true);
    for (const change of [
      { url: url.replace("pmtcards.", "other.") },
      { url: url.replace("SaveCardEdit", "SaveConfirmCCAndBilling") },
      { method: "GET" },
      { resourceType: "Document" },
    ])
      expect(isNeweggGuestSave({ ...request, ...change }, body)).toBe(false);
    for (const change of [
      { TransactionNumber: "existing" },
      { DoNotSave: undefined },
      { DoNotSave: "false" },
      { IsDefault: true },
      { Cvv22: undefined },
      { CreditCardNumber2: "invalid" },
      { Cvv22: "!".repeat(64) },
      { ExpirationDate: undefined },
    ])
      expect(
        isNeweggGuestSave(
          request,
          JSON.stringify({ Billing: {}, CreditCard: { ...card, ...change } }),
        ),
      ).toBe(false);
    expect(isNeweggGuestSave(request, "{")).toBe(false);
  });
  it.each([
    ["guest default", page, origin, "card", true, body],
    ["saving disabled", page, origin, "card", true, optedOut],
    ["same-process frame", page, origin, "child", true, body],
    ["nested payment frame", page, origin, "nested", true, body],
    ["orphaned payment frame", page, origin, "orphan", false, body],
    [
      "different page",
      "https://secure.newegg.com.example/",
      origin,
      "card",
      false,
      body,
    ],
    ["other frame", page, origin, "sibling", false, body],
    [
      "unrelated origin",
      page,
      "https://pmtcards.newegg.com.example",
      "card",
      false,
      body,
    ],
    ["cleared placeholder", page, null, "card", false, body],
  ] as const)(
    "handles %s",
    async (_, top, held, frameId, blocked, postData) => {
      const stub = await startCdpStub(({ method, params }) => {
        if (method === "Target.getTargets") return { targetInfos: [] };
        if (
          method === "Runtime.evaluate" &&
          params.expression === HELD_PLACEHOLDER_ORIGIN
        )
          return { result: { value: held } };
        if (method === "Page.getFrameTree")
          return {
            frameTree: {
              frame: { id: "page" },
              childFrames: [
                { frame: { id: "child" } },
                { frame: { id: "sibling" } },
              ],
            },
          };
      });
      const events: InterceptorEvent[] = [];
      const relay = jest.fn(async () => ({ outcome: "unknown" as const }));
      const handle = await attachInterceptor(stub.url, {
        placeholder: { number: "4242424242424242", injectionRef: "fixture" },
        processorProfiles: [{ profileId: "newegg", environment: "live" }],
        relay: stubPaymentRelay(relay),
      });
      handle.on((event) => events.push(event));
      try {
        const sessionId =
          frameId === "child"
            ? "page"
            : frameId === "sibling"
              ? "card"
              : frameId;
        const chain =
          sessionId === "page"
            ? ["page"]
            : sessionId === "nested"
              ? ["page", "parent", sessionId]
              : ["page", sessionId];
        for (const [index, id] of chain.entries()) {
          stub.emit({
            method: "Target.attachedToTarget",
            sessionId: id === "orphan" ? "detached-parent" : chain[index - 1],
            params: {
              sessionId: id,
              waitingForDebugger: true,
              targetInfo: {
                targetId: id,
                type: id === "page" ? "page" : "iframe",
                url: id === "page" ? top : origin + "/payment/edit",
              },
            },
          });
        }
        await waitFor(
          () =>
            stub.commands.some(
              (c) =>
                c.sessionId === sessionId &&
                c.method === "Runtime.runIfWaitingForDebugger",
            ),
          "armed",
        );
        stub.emit({
          method: "Runtime.executionContextCreated",
          sessionId,
          params: {
            context: {
              id: 8,
              name: ADYEN_WATCH_WORLD,
              auxData: { frameId: sessionId === "page" ? "child" : sessionId },
            },
          },
        });
        stub.emit({
          method: "Fetch.requestPaused",
          sessionId,
          params: {
            frameId,
            requestId: "save",
            resourceType: "XHR",
            request: {
              method: "POST",
              url,
              postData,
              headers: { "Content-Type": "application/json" },
            },
          },
        });
        await waitFor(
          () => stub.commands.some((c) => c.params.requestId === "save"),
          "settled",
        );
        await handle.detach();
        expect(
          stub.commands
            .filter((c) => c.params.requestId === "save")
            .map((c) => c.method),
        ).toEqual([blocked ? "Fetch.failRequest" : "Fetch.continueRequest"]);
        expect(relay).not.toHaveBeenCalled();
        const failed = events.filter((e) => e.type === "failed");
        if (blocked)
          expect(failed).toMatchObject([
            { reason: "unsupported_encrypted_checkout", url: origin },
          ]);
        else expect(failed).toEqual([]);
        expect(JSON.stringify(events)).not.toContain("private");
        expect(JSON.stringify(events)).not.toContain(card.CreditCardNumber2);
      } finally {
        await stub.close();
      }
    },
  );
});
