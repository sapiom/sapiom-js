import { readFileSync } from "node:fs";
import path from "node:path";
import { createContext, runInContext } from "node:vm";

import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import type { HandoverReport } from "./contract";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";
import type { PaymentRelay, RelayCallOptions } from "./relay";
import { TYPED_BINDING, TYPED_PAYLOAD } from "./typed-watch";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";

const NUMBER = "4242424242424242";
const INJECTION_REF = "inj_not_sent";
const PAGE = {
  sessionId: "page-1",
  type: "page",
  url: "https://shop.example:8443/checkout/pay?cart=c1#card",
  context: 3,
};
const FRAME = {
  sessionId: "frame-1",
  type: "iframe",
  url: "https://pay.psp.example/fields/number.html?clientKey=test_k",
  context: 7,
};
const SDK_VERSION = (
  JSON.parse(
    readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
  ) as { version: string }
).version;

type Report = PaymentRelay["handoverReport"];

interface Harness {
  stub: CdpStub;
  handle: InterceptorHandle;
  events: InterceptorEvent[];
  /** Every `Runtime.bindingCalled` payload the page side sent. */
  payloads: unknown[];
}

describe("a typed placeholder that no request carried", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.handle.detach();
    await harness?.stub.close();
    harness = undefined;
  });

  /**
   * Attaches to a page and one payment iframe, each with one watch-world
   * context. `origins` is what `location.origin` answers per context id; a
   * missing entry fails the evaluate.
   */
  async function arm(
    handoverReport: Report | undefined,
    options: {
      attemptTimeoutMs?: number;
      origins?: Record<number, string>;
      refuse?: boolean;
    } = {},
  ): Promise<Harness> {
    const origins = options.origins ?? {
      [PAGE.context]: "https://shop.example:8443",
      [FRAME.context]: "https://pay.psp.example",
    };
    const stub = await startCdpStub((command) => {
      if (command.method === "Target.getTargets") return { targetInfos: [] };
      if (
        command.method === "Runtime.evaluate" &&
        command.params.expression === "location.origin"
      ) {
        const contextId = command.params.contextId;
        if (typeof contextId !== "number") {
          return { result: { type: "string", value: "https://shop.example" } };
        }
        const value = origins[contextId];
        if (value === undefined) throw new Error("Cannot find context");
        return { result: { type: "string", value } };
      }
      return undefined;
    });
    const handle = await attachInterceptor(stub.url, {
      placeholder: { number: NUMBER, injectionRef: INJECTION_REF },
      relay: {
        async relay() {
          if (options.refuse) {
            return { outcome: "refused", reason: "card_fields_invalid" };
          }
          return {
            outcome: "relayed",
            response: { status: 200, headers: {}, body: "{}" },
          };
        },
        ...(handoverReport ? { handoverReport } : {}),
      },
      ...(options.attemptTimeoutMs !== undefined
        ? { attemptTimeoutMs: options.attemptTimeoutMs }
        : {}),
    });
    const events: InterceptorEvent[] = [];
    handle.on((event) => events.push(event));
    for (const target of [PAGE, FRAME]) {
      stub.emit({
        method: "Target.attachedToTarget",
        ...(target === FRAME ? { sessionId: PAGE.sessionId } : {}),
        params: {
          sessionId: target.sessionId,
          waitingForDebugger: true,
          targetInfo: {
            targetId: `target-${target.sessionId}`,
            type: target.type,
            url: target.url,
          },
        },
      });
    }
    await waitFor(
      () =>
        [PAGE, FRAME].every((target) =>
          stub.commands.some(
            (command) =>
              command.method === "Runtime.runIfWaitingForDebugger" &&
              command.sessionId === target.sessionId,
          ),
        ),
      "both targets resumed",
    );
    for (const target of [PAGE, FRAME]) {
      stub.emit({
        method: "Runtime.executionContextCreated",
        sessionId: target.sessionId,
        params: {
          context: {
            id: target.context,
            name: ADYEN_WATCH_WORLD,
            auxData: { isDefault: false },
          },
        },
      });
    }
    return { stub, handle, events, payloads: [] };
  }

  /**
   * Runs the script the interceptor installed for `target` in a fresh world
   * that has the typed binding, then sets a field's value as typing does.
   */
  async function type(
    { stub, payloads }: Harness,
    target: typeof PAGE,
    value: string,
  ): Promise<void> {
    const installed = stub.commands.find(
      (command) =>
        command.method === "Page.addScriptToEvaluateOnNewDocument" &&
        command.sessionId === target.sessionId,
    );
    expect(installed?.params.worldName).toBe(ADYEN_WATCH_WORLD);
    const listeners: ((event: unknown) => void)[] = [];
    const world = createContext({
      [TYPED_BINDING]: (payload: unknown) => {
        payloads.push(payload);
        stub.emit({
          method: "Runtime.bindingCalled",
          sessionId: target.sessionId,
          params: {
            name: TYPED_BINDING,
            payload,
            executionContextId: target.context,
          },
        });
      },
      document: {
        addEventListener: (_name: string, listener: (event: unknown) => void) =>
          listeners.push(listener),
      },
    });
    runInContext(installed?.params.source as string, world);
    const field = { value };
    listeners[0]?.({ target: field, composedPath: () => [field] });
    const sent = payloads.length;
    if (sent > 0) {
      await waitFor(
        () =>
          stub.commands.filter(
            (command) =>
              command.method === "Runtime.evaluate" &&
              typeof command.params.contextId === "number",
          ).length >= 1,
        "typed frame origin read",
      );
    }
  }

  async function request(
    { stub }: Harness,
    requestId: string,
    resourceType: string,
    url: string,
    body?: string,
  ): Promise<void> {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: PAGE.sessionId,
      params: {
        requestId,
        resourceType,
        request: {
          url,
          method: body === undefined ? "GET" : "POST",
          headers: {},
          ...(body === undefined ? {} : { postData: body }),
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (command) =>
            command.method.startsWith("Fetch.") &&
            command.params.requestId === requestId,
        ),
      `${requestId} settled`,
    );
  }

  function recording(calls: HandoverReport[]): Report {
    return async (report) => {
      calls.push(report);
      return { recorded: true };
    };
  }

  it("installs the typed binding in the watch world on every armed target", async () => {
    harness = await arm(undefined);
    for (const target of [PAGE, FRAME]) {
      expect(
        harness.stub.commands
          .filter(
            (command) =>
              command.method === "Runtime.addBinding" &&
              command.sessionId === target.sessionId,
          )
          .map((command) => command.params),
      ).toContainEqual({
        name: TYPED_BINDING,
        executionContextName: ADYEN_WATCH_WORLD,
      });
    }
  });

  it("reports once at detach, with hostnames only, and emits not_sent", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    await request(
      harness,
      "script-1",
      "Script",
      "https://js.psp.example/v3/sdk.js?key=test_k",
    );
    await request(
      harness,
      "script-2",
      "Script",
      "https://cdn.shop.example:444/app.js#x",
    );
    await request(
      harness,
      "script-3",
      "Script",
      "https://js.psp.example/v3/fields.js",
    );
    await request(harness, "xhr-1", "XHR", "https://api.shop.example/cart");
    await type(harness, FRAME, "4242 4242 4242 4242");
    expect(calls).toHaveLength(0);

    await harness.handle.detach();

    expect(harness.payloads).toStrictEqual([TYPED_PAYLOAD]);
    expect(calls).toStrictEqual([
      {
        injectionRef: INJECTION_REF,
        reason: "placeholder_not_sent",
        typedFrameHost: "pay.psp.example",
        frameHosts: ["shop.example", "pay.psp.example"],
        scriptHosts: ["js.psp.example", "cdn.shop.example"],
        sdkVersion: SDK_VERSION,
      },
    ]);
    for (const host of [
      calls[0]!.typedFrameHost,
      ...calls[0]!.frameHosts,
      ...calls[0]!.scriptHosts,
    ]) {
      expect(host).toMatch(/^[a-z.]+$/);
    }
    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: true },
    ]);
  });

  it("reports after Fetch is disabled, and counts any answer as reported", async () => {
    let commandsAtReport: string[] = [];
    harness = await arm(async () => {
      commandsAtReport = harness!.stub.commands.map(
        (command) => command.method,
      );
      return { recorded: false };
    });
    await type(harness, FRAME, NUMBER);
    await harness.handle.detach();

    expect(commandsAtReport).toContain("Fetch.disable");
    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: true },
    ]);
  });

  it.each([
    ["relayed", false],
    ["refused", true],
  ])(
    "does not report when a request was held and %s",
    async (outcome, refuse) => {
      const calls: HandoverReport[] = [];
      harness = await arm(recording(calls), { refuse });
      await type(harness, FRAME, NUMBER);
      await request(
        harness,
        "card",
        "XHR",
        "https://vault.psp.example/sessions",
        JSON.stringify({ card: { number: NUMBER } }),
      );
      await waitFor(
        () => harness!.events.some((event) => event.type === outcome),
        `${outcome} event`,
      );
      await harness.handle.detach();

      expect(calls).toHaveLength(0);
      expect(harness.events.map((event) => event.type)).toContain("paused");
      expect(harness.events.map((event) => event.type)).not.toContain(
        "not_sent",
      );
    },
  );

  it("does not report when the placeholder was never typed", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    await request(harness, "script", "Script", "https://js.psp.example/sdk.js");
    await type(harness, FRAME, "4111 1111 1111 1111");
    await type(harness, PAGE, "4242 4242 4242 424");
    await harness.handle.detach();

    expect(harness.payloads).toStrictEqual([]);
    expect(calls).toHaveLength(0);
    expect(harness.events).toStrictEqual([]);
  });

  it("ignores a typed signal from outside the watch world or an unknown session", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    for (const [sessionId, executionContextId] of [
      [FRAME.sessionId, 99],
      ["stranger", FRAME.context],
      [FRAME.sessionId, "7"],
    ]) {
      harness.stub.emit({
        method: "Runtime.bindingCalled",
        sessionId,
        params: {
          name: TYPED_BINDING,
          payload: TYPED_PAYLOAD,
          executionContextId,
        },
      });
    }
    await request(harness, "flush", "XHR", "https://api.shop.example/ping");
    await harness.handle.detach();

    expect(calls).toHaveLength(0);
    expect(harness.events).toStrictEqual([]);
  });

  it("emits not_sent with reported false when the relay has no handoverReport", async () => {
    harness = await arm(undefined);
    await type(harness, FRAME, NUMBER);
    await harness.handle.detach();

    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: false },
    ]);
  });

  it("emits reported false and still detaches when the relay rejects", async () => {
    harness = await arm(async () => {
      throw new Error("Payment relay failed (HTTP 404)");
    });
    await type(harness, FRAME, NUMBER);
    await harness.handle.detach();

    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: false },
    ]);
    expect(
      harness.stub.commands.some(
        (command) =>
          command.method === "Target.setAutoAttach" &&
          command.params.autoAttach === false,
      ),
    ).toBe(true);
  });

  it("emits reported false and still detaches when the relay throws synchronously", async () => {
    harness = await arm(() => {
      throw new Error("not async");
    });
    await type(harness, FRAME, NUMBER);
    await harness.handle.detach();

    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: false },
    ]);
  });

  it("stops waiting for a relay that hangs, aborts it, and still detaches", async () => {
    let signal: AbortSignal | undefined;
    harness = await arm(
      (_report: HandoverReport, options?: RelayCallOptions) => {
        signal = options?.signal;
        return new Promise(() => {});
      },
      { attemptTimeoutMs: 60 },
    );
    await type(harness, FRAME, NUMBER);
    const started = Date.now();
    await harness.handle.detach();

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(signal?.aborted).toBe(true);
    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://pay.psp.example", reported: false },
    ]);
  });

  it("does not report twice when detach is called again", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    await type(harness, FRAME, NUMBER);
    await Promise.all([harness.handle.detach(), harness.handle.detach()]);
    await harness.handle.detach();

    expect(calls).toHaveLength(1);
    expect(harness.events).toHaveLength(1);
  });

  it("keeps the frames attached when the number was typed after they close", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    await type(harness, FRAME, NUMBER);
    for (const { sessionId } of [FRAME, PAGE]) {
      harness.stub.emit({
        method: "Target.detachedFromTarget",
        params: { sessionId },
      });
    }
    await harness.handle.detach();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      typedFrameHost: "pay.psp.example",
      frameHosts: ["shop.example", "pay.psp.example"],
    });
  });

  it("names the first frame the number was typed in", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls));
    await type(harness, PAGE, NUMBER);
    await type(harness, FRAME, NUMBER);
    await harness.handle.detach();

    expect(calls[0]?.typedFrameHost).toBe("shop.example");
    expect(harness.events).toStrictEqual([
      { type: "not_sent", url: "https://shop.example:8443", reported: true },
    ]);
  });

  it("reads the typed frame's host from the calling context, not the target", async () => {
    const calls: HandoverReport[] = [];
    harness = await arm(recording(calls), {
      origins: { [PAGE.context]: "https://pay.shop.example" },
    });
    await type(harness, PAGE, NUMBER);
    await harness.handle.detach();

    expect(calls[0]?.typedFrameHost).toBe("pay.shop.example");
    expect(calls[0]?.frameHosts).toStrictEqual([
      "shop.example",
      "pay.psp.example",
    ]);
  });

  it.each([
    ["has an opaque origin", { [FRAME.context]: "null" }],
    ["cannot be read", {}],
  ])(
    "falls back to the target's host when the calling context %s",
    async (_name, origins) => {
      const calls: HandoverReport[] = [];
      harness = await arm(recording(calls), { origins });
      await type(harness, FRAME, NUMBER);
      await harness.handle.detach();

      expect(calls[0]?.typedFrameHost).toBe("pay.psp.example");
      expect(harness.events).toStrictEqual([
        { type: "not_sent", url: "https://pay.psp.example", reported: true },
      ]);
    },
  );
});
