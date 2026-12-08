import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import type { RelayRequest, RelayResponse } from "./contract";
import type { RelayCallOptions } from "./relay";
import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";

const number = "4242424242424242";
const response = (status: number): RelayResponse => ({
  outcome: "relayed",
  response: { status, headers: {}, body: "{}" },
});

async function fixture(failFulfillment = false) {
  const events: InterceptorEvent[] = [];
  const warnings: { message: string; fields: unknown }[] = [];
  const calls: {
    request: RelayRequest;
    options?: RelayCallOptions;
    resolve(value: RelayResponse): void;
  }[] = [];
  const stub = await startCdpStub((command) => {
    if (command.method === "Target.getTargets") return { targetInfos: [] };
    if (command.method === "Fetch.fulfillRequest" && failFulfillment)
      throw new Error("private-cdp-error");
  });
  const handle = await attachInterceptor(stub.url, {
    requestCorrelation: true,
    placeholder: { number, injectionRef: "private-injection" },
    relay: stubPaymentRelay(
      (request, options) =>
        new Promise<RelayResponse>((resolve) =>
          calls.push({ request, options, resolve }),
        ),
    ),
    logger: {
      warn(message, fields) {
        warnings.push({ message, fields });
      },
    },
  });
  handle.on((event) => events.push(event));
  stub.emit({
    method: "Target.attachedToTarget",
    params: {
      sessionId: "private-session",
      waitingForDebugger: true,
      targetInfo: {
        targetId: "private-target",
        type: "page",
        url: "https://shop.example/checkout",
      },
    },
  });
  await waitFor(
    () =>
      stub.commands.some(
        (command) => command.method === "Runtime.runIfWaitingForDebugger",
      ),
    "armed",
  );
  const pause = (id: string, value: string, unreadable = false) =>
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "private-session",
      params: {
        requestId: id,
        request: {
          url: "https://shop.example/private-checkout",
          method: "POST",
          ...(unreadable
            ? { hasPostData: true }
            : { postData: JSON.stringify({ number, value }) }),
        },
      },
    });
  return {
    events,
    warnings,
    calls,
    pause,
    close: async () => {
      await handle.detach();
      await stub.close();
    },
  };
}

const terminal = (events: InterceptorEvent[]) =>
  events.filter((event) =>
    ["relayed", "relayed_unfulfilled", "failed", "refused"].includes(
      event.type,
    ),
  );

describe("SDK-local request correlation", () => {
  it("keeps interleaved relay calls and reversed fulfillment results separate", async () => {
    const f = await fixture();
    try {
      f.pause("private-one", "one");
      await waitFor(() => f.calls.length === 1, "first call");
      f.pause("private-two", "two");
      await waitFor(() => f.calls.length === 2, "second call");
      expect(f.calls.map((call) => call.options?.requestOrdinal)).toEqual([
        1, 2,
      ]);
      expect(f.calls.every((call) => !("requestOrdinal" in call.request))).toBe(
        true,
      );
      f.calls[1].resolve(response(202));
      await waitFor(() => terminal(f.events).length === 1, "second fulfilled");
      f.calls[0].resolve(response(201));
      await waitFor(() => terminal(f.events).length === 2, "first fulfilled");
      expect(terminal(f.events)).toEqual([
        {
          type: "relayed",
          url: "https://shop.example",
          status: 202,
          requestOrdinal: 2,
          relayRequestOrdinal: 2,
        },
        {
          type: "relayed",
          url: "https://shop.example",
          status: 201,
          requestOrdinal: 1,
          relayRequestOrdinal: 1,
        },
      ]);
      expect(JSON.stringify(f.events)).not.toMatch(/private|4242/);
    } finally {
      await f.close();
    }
  });

  it("links duplicate waiters to the original call and allocates anew after a reused CDP id", async () => {
    const f = await fixture();
    try {
      f.pause("private-one", "same");
      await waitFor(() => f.calls.length === 1, "first call");
      f.pause("private-one", "same");
      f.pause("private-two", "same");
      await waitFor(
        () => f.events.filter((event) => event.type === "paused").length === 2,
        "both waiters",
      );
      // Resolve only after the duplicate has joined through its asynchronous page read.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(f.calls).toHaveLength(1);
      f.calls[0].resolve(response(200));
      await waitFor(() => terminal(f.events).length === 2, "both fulfilled");
      expect(
        terminal(f.events)
          .map((event) => [event.requestOrdinal, event.relayRequestOrdinal])
          .sort(),
      ).toEqual([
        [1, 1],
        [2, 1],
      ]);
      f.pause("private-one", "same");
      await waitFor(() => f.calls.length === 2, "later call");
      expect(f.calls[1].options?.requestOrdinal).toBe(3);
      f.calls[1].resolve(response(203));
      await waitFor(() => terminal(f.events).length === 3, "later fulfilled");
      expect(terminal(f.events)[2]).toMatchObject({
        requestOrdinal: 3,
        relayRequestOrdinal: 3,
      });
    } finally {
      await f.close();
    }
  });

  it("pairs a body-read failure with its diagnostic without inventing a relay association", async () => {
    const f = await fixture();
    try {
      f.pause("private-unreadable", "", true);
      await waitFor(() => terminal(f.events).length === 1, "failed");
      expect(terminal(f.events)[0]).toEqual({
        type: "failed",
        url: "https://shop.example",
        reason: "unreadable_body",
        requestOrdinal: 1,
      });
      expect(f.warnings).toContainEqual({
        message: "request body unreadable",
        fields: {
          requestOrdinal: 1,
          reason: "missing_network_id",
          source: "network",
          recognition: "before_match",
          category: "unknown",
        },
      });
      expect(f.calls).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it("keeps the association when Chrome refuses fulfillment", async () => {
    const f = await fixture(true);
    try {
      f.pause("private-one", "one");
      await waitFor(() => f.calls.length === 1, "call");
      f.calls[0].resolve(response(200));
      await waitFor(() => terminal(f.events).length === 1, "unfulfilled");
      expect(terminal(f.events)[0]).toEqual({
        type: "relayed_unfulfilled",
        url: "https://shop.example",
        status: 200,
        requestOrdinal: 1,
        relayRequestOrdinal: 1,
      });
    } finally {
      await f.close();
    }
  });
});
