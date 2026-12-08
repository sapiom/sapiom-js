import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";
import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import type { RelayRequest } from "./contract";

const placeholder = { number: "4242424242424242", injectionRef: "fixture" };
const confirm = JSON.stringify({
  payment_method: {
    type: "card",
    card: {
      number: placeholder.number,
      expiry_month: "03",
      expiry_year: "2030",
      cvc: "123",
    },
  },
});
const sessionId = "airwallex-frame";

async function fixture(postData?: string) {
  const stub = await startCdpStub((command) => {
    if (command.method === "Network.getRequestPostData") {
      if (postData === undefined) throw new Error("synthetic unavailable body");
      return { postData };
    }
  });
  const calls: RelayRequest[] = [];
  const events: InterceptorEvent[] = [];
  const interceptor = await attachInterceptor(stub.url, {
    placeholder,
    relay: stubPaymentRelay(async (request) => {
      calls.push(request);
      return {
        outcome: "relayed",
        response: { status: 200, headers: {}, body: "{}" },
      };
    }),
  });
  interceptor.on((event) => events.push(event));
  stub.emit({
    method: "Target.attachedToTarget",
    params: {
      sessionId: "merchant-page",
      waitingForDebugger: true,
      targetInfo: {
        targetId: "merchant-target",
        type: "page",
        url: "https://merchant.example/checkout",
      },
    },
  });
  await waitFor(
    () =>
      stub.commands.some(
        (c) => c.method === "Fetch.enable" && c.sessionId === "merchant-page",
      ),
    "merchant interception enabled",
  );
  stub.emit({
    method: "Target.attachedToTarget",
    sessionId: "merchant-page",
    params: {
      sessionId,
      waitingForDebugger: true,
      targetInfo: {
        targetId: "airwallex-target",
        type: "iframe",
        url: "https://checkout.airwallex.example/card",
      },
    },
  });
  await waitFor(
    () =>
      stub.commands.some(
        (c) => c.method === "Fetch.enable" && c.sessionId === sessionId,
      ),
    "iframe interception enabled",
  );
  const commands = (method: string) =>
    stub.commands.filter(
      (c) =>
        c.method === method &&
        c.sessionId === sessionId &&
        c.params.requestId === "request",
    );
  return {
    stub,
    calls,
    events,
    commands,
    pause(body?: string) {
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId,
        params: {
          requestId: "request",
          networkId: "network",
          request: {
            url: "https://api.airwallex.example/api/v1/pa/payment_intents/fixture/confirm",
            method: "POST",
            headers: { "content-type": "application/json" },
            hasPostData: true,
            ...(body === undefined ? {} : { postData: body }),
          },
        },
      });
    },
    async close() {
      try {
        await interceptor.detach();
      } finally {
        await stub.close();
      }
    },
  };
}

describe("Airwallex-shaped iframe request diagnostics", () => {
  it.each(["inline", "fetched"])(
    "relays a %s confirm body from the iframe",
    async (mode) => {
      const f = await fixture(confirm);
      try {
        f.pause(mode === "inline" ? confirm : undefined);
        await waitFor(
          () =>
            f.events.some((e) => e.type === "relayed" || e.type === "failed"),
          "request completed",
        );
        expect(f.events.some((e) => e.type === "relayed")).toBe(true);
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].request.body).toBe(confirm);
        expect(f.calls[0].pageOrigin).toBe("https://merchant.example");
        expect(f.commands("Fetch.fulfillRequest")).toHaveLength(1);
        expect(f.commands("Fetch.continueRequest")).toHaveLength(0);
        expect(f.commands("Fetch.failRequest")).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
  );

  it("continues initialization without card data even when the page reports an error", async () => {
    const f = await fixture();
    try {
      f.stub.emit({
        method: "Runtime.exceptionThrown",
        sessionId,
        params: {
          exceptionDetails: { text: "synthetic initialization error" },
        },
      });
      f.pause('{"operation":"initialize"}');
      await waitFor(
        () => f.commands("Fetch.continueRequest").length === 1,
        "initialization continued",
      );
      expect(f.calls).toHaveLength(0);
      expect(
        f.events.some((e) => e.type === "relayed" || e.type === "failed"),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  it("reports an unreadable paused body before making any relay call", async () => {
    const f = await fixture();
    try {
      f.pause();
      await waitFor(
        () => f.events.some((e) => e.type === "failed"),
        "body read failure",
      );
      expect(f.calls).toHaveLength(0);
      expect(f.events).toContainEqual(
        expect.objectContaining({ type: "failed", reason: "unreadable_body" }),
      );
      expect(f.commands("Fetch.failRequest")).toHaveLength(1);
      expect(f.commands("Fetch.continueRequest")).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
});
