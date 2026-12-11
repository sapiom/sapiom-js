import {
  attachInterceptor,
  type AttachOptions,
  type InterceptorEvent,
} from "./interceptor";
import { PSP_HANDLERS } from "./handler-registry";
import type { PspHandler } from "./psp-handler";
import type { RelayRequest, RelayResponse } from "./contract";
import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";
const number = "4242424242424242";
const handlers = PSP_HANDLERS as PspHandler[];
const good: RelayResponse = {
  outcome: "relayed",
  response: { status: 200, headers: {}, body: "{}" },
};
async function fixture(
  injectionRef = "purchase-one",
  timeoutMs?: number,
  config: Pick<AttachOptions, "processorProfiles" | "profileId"> = {
    processorProfiles: ["synthetic", "alpha", "beta"].map((profileId) => ({
      profileId,
      environment: "test",
    })),
  },
) {
  const calls: {
    request: RelayRequest;
    resolve(value: RelayResponse): void;
    reject(error: Error): void;
  }[] = [];
  const events: InterceptorEvent[] = [];
  const stub = await startCdpStub((command) => {
    if (command.method === "Target.getTargets") return { targetInfos: [] };
  });
  const handle = await attachInterceptor(stub.url, {
    requestCorrelation: true,
    ...(timeoutMs ? { timeoutMs, attemptTimeoutMs: timeoutMs } : {}),
    ...config,
    placeholder: { number, injectionRef },
    relay: stubPaymentRelay(
      (request) =>
        new Promise((resolve, reject) =>
          calls.push({ request, resolve, reject }),
        ),
    ),
  });
  handle.on((event) => events.push(event));
  stub.emit({
    method: "Target.attachedToTarget",
    params: {
      sessionId: "page",
      waitingForDebugger: true,
      targetInfo: {
        targetId: "page-target",
        type: "page",
        url: "https://merchant.example",
      },
    },
  });
  await waitFor(
    () =>
      stub.commands.some((c) => c.method === "Runtime.runIfWaitingForDebugger"),
    "ready",
  );
  return {
    calls,
    events,
    stub,
    pause: (id: string, body: string) =>
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "page",
        params: {
          requestId: id,
          resourceType: "XHR",
          request: {
            url: "https://processor.example/token",
            method: "POST",
            postData: body,
            headers: { "content-type": "application/json", cookie: "private" },
          },
        },
      }),
    close: async () => {
      await handle.detach();
      await stub.close();
    },
  };
}
const recognised: PspHandler = {
  profileId: "synthetic",
  recognise: async (request) =>
    request.url === "https://processor.example/token"
      ? { environment: "test" as const, forwardHeaders: ["content-type"] }
      : undefined,
};
const terminal = (events: InterceptorEvent[]) =>
  events.filter((e) => ["relayed", "failed", "refused"].includes(e.type));
describe("shared handler transport", () => {
  beforeEach(() => handlers.splice(0, handlers.length, recognised));
  afterEach(() => handlers.splice(0));
  it.each([
    ["omitted", {}, false],
    ["empty", { processorProfiles: [] }, false],
    [
      "opposite",
      { processorProfiles: [{ profileId: "synthetic", environment: "live" }] },
      false,
    ],
    [
      "selected",
      { processorProfiles: [{ profileId: "synthetic", environment: "test" }] },
      true,
    ],
  ] as const)(
    "handles %s selection after recognition",
    async (_name, config, selected) => {
      handlers.splice(0, handlers.length, {
        ...recognised,
        recognise: async (request) =>
          request.body === "owned"
            ? { environment: "test", forwardHeaders: [] }
            : undefined,
      });
      const f = await fixture("selection", undefined, config);
      try {
        f.pause("ordinary", "unrelated");
        await waitFor(
          () =>
            f.stub.commands.some(
              (c) =>
                c.method === "Fetch.continueRequest" &&
                c.params.requestId === "ordinary",
            ),
          "ordinary traffic continued",
        );
        f.pause("owned", "owned");
        if (selected) {
          await waitFor(() => f.calls.length === 1, "selected relay");
          f.calls[0].resolve(good);
        }
        await waitFor(() => terminal(f.events).length === 1, "owned terminal");
        expect(f.calls).toHaveLength(selected ? 1 : 0);
        expect(terminal(f.events)[0]).toMatchObject(
          selected
            ? { type: "relayed" }
            : { type: "failed", reason: "unsupported_encrypted_checkout" },
        );
        expect(
          f.stub.commands.some(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "owned",
          ),
        ).toBe(false);
      } finally {
        await f.close();
      }
    },
  );
  it("copies both the selected pair and array at attachment", async () => {
    const pairs: { profileId: string; environment: "test" | "live" }[] = [
      { profileId: "synthetic", environment: "test" },
    ];
    const f = await fixture("copy", undefined, { processorProfiles: pairs });
    pairs[0].profileId = "other";
    pairs[0].environment = "live";
    pairs.splice(0);
    try {
      f.pause("owned", "owned");
      await waitFor(() => f.calls.length === 1, "copied selection");
      f.calls[0].resolve(good);
      await waitFor(() => terminal(f.events).length === 1, "relayed");
      expect(terminal(f.events)[0].type).toBe("relayed");
    } finally {
      await f.close();
    }
  });
  it("cannot enable an omitted selection by mutating the caller array later", async () => {
    const pairs: { profileId: string; environment: "test" | "live" }[] = [];
    const f = await fixture("copy-empty", undefined, {
      processorProfiles: pairs,
    });
    pairs.push({ profileId: "synthetic", environment: "test" });
    try {
      f.pause("owned", "owned");
      await waitFor(() => terminal(f.events).length === 1, "refused");
      expect(f.calls).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it("preserves independent legacy profile routing and never uses it after recognized refusal", async () => {
    handlers.splice(0);
    const f = await fixture("legacy", undefined, { profileId: "legacy" });
    try {
      f.pause("plain", JSON.stringify({ number }));
      await waitFor(() => f.calls.length === 1, "legacy relay");
      expect(f.calls[0].request.profileId).toBe("legacy");
      f.calls[0].resolve(good);
      await waitFor(() => terminal(f.events).length === 1, "legacy terminal");
      handlers.push(recognised);
      f.pause("owned", "owned");
      await waitFor(() => terminal(f.events).length === 2, "unsupported");
      expect(f.calls).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
  it("deduplicates held requests and retains original correlation for both waiters", async () => {
    const f = await fixture();
    try {
      f.pause("one", '{"encrypted":"same"}');
      await waitFor(() => f.calls.length === 1, "call");
      f.pause("two", '{"encrypted":"same"}');
      await waitFor(
        () => f.events.filter((e) => e.type === "paused").length === 2,
        "waiters",
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0].request).toMatchObject({
        profileId: "synthetic",
        request: { headers: { "content-type": "application/json" } },
      });
      expect(f.calls[0].request.request.headers).not.toHaveProperty("cookie");
      f.calls[0].resolve(good);
      await waitFor(() => terminal(f.events).length === 2, "fulfilled");
      expect(terminal(f.events).map((e) => e.relayRequestOrdinal)).toEqual([
        1, 1,
      ]);
    } finally {
      await f.close();
    }
  });
  it("keeps interleaved duplicate flights for distinct profiles independently correlated", async () => {
    handlers.splice(
      0,
      handlers.length,
      ...["alpha", "beta"].map((profileId) => ({
        profileId,
        recognise: async (request: import("./psp-handler").HeldRequest) =>
          request.body === profileId
            ? { environment: "test" as const, forwardHeaders: ["content-type"] }
            : undefined,
      })),
    );
    const f = await fixture();
    try {
      f.pause("alpha-one", "alpha");
      await waitFor(() => f.calls.length === 1, "alpha flight");
      f.pause("beta-one", "beta");
      await waitFor(() => f.calls.length === 2, "beta flight");
      f.pause("alpha-two", "alpha");
      f.pause("beta-two", "beta");
      await waitFor(
        () => f.events.filter((e) => e.type === "paused").length === 4,
        "four pauses",
      );
      // Pause events precede the asynchronous page-origin reads and flight join.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(f.calls).toHaveLength(2);
      f.calls[1].resolve(good);
      await waitFor(
        () => terminal(f.events).length === 2,
        "second flight first",
      );
      expect(terminal(f.events).map((e) => e.relayRequestOrdinal)).toEqual([
        2, 2,
      ]);
      f.calls[0].resolve(good);
      await waitFor(() => terminal(f.events).length === 4, "four terminals");
      expect(f.calls.map((call) => call.request.profileId)).toEqual([
        "alpha",
        "beta",
      ]);
      expect(
        terminal(f.events)
          .sort((a, b) => a.requestOrdinal! - b.requestOrdinal!)
          .map((e) => [e.requestOrdinal, e.relayRequestOrdinal]),
      ).toEqual([
        [1, 1],
        [2, 2],
        [3, 1],
        [4, 2],
      ]);
    } finally {
      await f.close();
    }
  });
  it("refuses a second claimant even when plaintext would match the generic path", async () => {
    handlers.push({ ...recognised, profileId: "second" });
    const f = await fixture();
    try {
      f.pause("one", JSON.stringify({ number }));
      await waitFor(() => terminal(f.events).length === 1, "refused");
      expect(f.calls).toHaveLength(0);
      expect(terminal(f.events)[0]).toMatchObject({
        type: "failed",
        reason: "handler_conflict",
      });
      expect(
        f.stub.commands.filter((c) => c.method === "Fetch.continueRequest"),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it("never falls back or sends an identical recognized request after unknown", async () => {
    const f = await fixture();
    try {
      f.pause("one", '{"encrypted":"same"}');
      await waitFor(() => f.calls.length === 1, "call");
      f.calls[0].resolve({ outcome: "unknown" });
      await waitFor(() => terminal(f.events).length === 1, "unknown");
      f.pause("two", '{"encrypted":"same"}');
      await waitFor(() => terminal(f.events).length === 2, "refused");
      expect(f.calls).toHaveLength(1);
      expect(
        terminal(f.events).every(
          (e) => e.type === "failed" && e.reason === "unknown",
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });
  it.each(["timeout", "network"] as const)(
    "does not start a second identical flight after %s",
    async (reason) => {
      const f = await fixture(
        "purchase-one",
        reason === "timeout" ? 150 : undefined,
      );
      try {
        f.pause("one", '{"encrypted":"same"}');
        await waitFor(() => f.calls.length === 1, "first call");
        if (reason === "network")
          f.calls[0].reject(
            new Error("synthetic nonretryable transport failure"),
          );
        await waitFor(() => terminal(f.events).length === 1, "first failure");
        expect(terminal(f.events)[0]).toMatchObject({ type: "failed", reason });
        f.pause("two", '{"encrypted":"same"}');
        await waitFor(
          () => terminal(f.events).length === 2,
          "duplicate refused",
        );
        expect(f.calls).toHaveLength(1);
        expect(terminal(f.events)[1]).toMatchObject({
          type: "failed",
          reason: "unknown",
        });
        expect(
          f.stub.commands.some((c) => c.method === "Fetch.continueRequest"),
        ).toBe(false);
      } finally {
        await f.close();
      }
    },
  );
  it("keeps changed ciphertext on its original injection/profile for authoritative admission after unknown", async () => {
    const f = await fixture();
    try {
      f.pause("one", '{"encrypted":"first"}');
      await waitFor(() => f.calls.length === 1, "first");
      f.calls[0].resolve({ outcome: "unknown" });
      await waitFor(() => terminal(f.events).length === 1, "unknown");
      f.pause("two", '{"encrypted":"fresh"}');
      await waitFor(() => f.calls.length === 2, "admission");
      expect(f.calls[1].request.injectionRef).toBe(
        f.calls[0].request.injectionRef,
      );
      expect(f.calls[1].request.profileId).toBe("synthetic");
      expect(f.calls[1].request.idempotencyKey).not.toBe(
        f.calls[0].request.idempotencyKey,
      );
      f.calls[1].resolve({
        outcome: "refused",
        reason: "already_relayed",
        retryable: false,
      });
      await waitFor(() => terminal(f.events).length === 2, "refused");
      expect(terminal(f.events)[1].type).toBe("refused");
      expect(f.calls).toHaveLength(2);
      expect(
        f.stub.commands.some((c) => c.method === "Fetch.continueRequest"),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });
  it("leaves an independent purchase usable after another purchase is unknown", async () => {
    const first = await fixture();
    const second = await fixture("purchase-two");
    try {
      first.pause("one", '{"encrypted":"same"}');
      await waitFor(() => first.calls.length === 1, "first");
      first.calls[0].resolve({ outcome: "unknown" });
      await waitFor(() => terminal(first.events).length === 1, "unknown");
      second.pause("two", '{"encrypted":"same"}');
      await waitFor(() => second.calls.length === 1, "independent");
      second.calls[0].resolve(good);
      await waitFor(() => terminal(second.events).length === 1, "success");
      expect(terminal(second.events)[0].type).toBe("relayed");
    } finally {
      await first.close();
      await second.close();
    }
  });
});
