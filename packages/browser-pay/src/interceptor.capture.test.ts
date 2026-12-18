import { startCdpStub, waitFor } from "../test/cdp-stub";
import fixture from "../test/capture/capture-plan.fixture.json";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import { attachInterceptor } from "./interceptor";
import type { PaymentRelay } from "./relay";

it("restricts a held child-frame POST before calling the local relay", async () => {
  const origin = fixture.merchantOrigin;
  const rule = { ...fixture.rules[0], origin };
  const plan = { ...fixture, rules: [rule], expiresAt: Date.now() + 60000 };
  const placeholder = {
    number: "4242424242424242",
    injectionRef: plan.revision,
  };
  const stub = await startCdpStub(({ method, params }) => {
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Page.getFrameTree")
      return {
        frameTree: {
          frame: { id: "page" },
          childFrames: [{ frame: { id: "child" } }],
        },
      };
    if (
      method === "Runtime.evaluate" &&
      [HELD_PLACEHOLDER_ORIGIN, "location.origin"].includes(
        String(params.expression),
      )
    )
      return { result: { value: origin } };
  });
  const relay = jest
    .fn<ReturnType<PaymentRelay["relay"]>, Parameters<PaymentRelay["relay"]>>()
    .mockResolvedValue({
      outcome: "relayed",
      response: {
        status: 200,
        body: "{}",
        headers: { "content-type": "application/json" },
      },
    });
  const handle = await attachInterceptor(stub.url, {
    placeholder,
    relay: { relay },
    capture: {
      plan,
      merchantOrigin: origin,
      checkoutId: plan.checkoutId,
      mode: "test",
    },
  });
  try {
    plan.expiresAt = 0;
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "tab",
        waitingForDebugger: true,
        targetInfo: { targetId: "page", type: "page", url: origin },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) =>
            c.method === "Runtime.runIfWaitingForDebugger" &&
            c.sessionId === "tab",
        ),
      "tab ready",
    );
    stub.emit({
      method: "Runtime.executionContextCreated",
      sessionId: "tab",
      params: {
        context: {
          id: 7,
          name: ADYEN_WATCH_WORLD,
          auxData: { isDefault: false, frameId: "child" },
        },
      },
    });
    const pause = async (
      id: string,
      frameId: string,
      path: string,
      expected: string,
      sessionId = "tab",
    ) => {
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId,
        params: {
          requestId: id,
          frameId,
          resourceType: "Fetch",
          request: {
            url: origin + path,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            postData: JSON.stringify({ number: placeholder.number }),
          },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) => c.method === expected && c.params.requestId === id,
          ),
        id,
      );
    };
    await pause("top", "page", rule.path, "Fetch.failRequest");
    await pause("query", "child", rule.path + "?other", "Fetch.failRequest");
    expect(relay).not.toHaveBeenCalled();
    await pause("match", "child", rule.path, "Fetch.fulfillRequest");
    expect(relay).toHaveBeenCalledTimes(1);
    const [body, options] = relay.mock.calls[0];
    expect(options?.captureRuleId).toBe(rule.id);
    expect(body).not.toHaveProperty("captureRuleId");
    expect(body).not.toHaveProperty("profileId");
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "second",
        waitingForDebugger: true,
        targetInfo: { targetId: "other-page", type: "page", url: origin },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) =>
            c.method === "Runtime.runIfWaitingForDebugger" &&
            c.sessionId === "second",
        ),
      "second tab ready",
    );
    stub.emit({
      method: "Runtime.executionContextCreated",
      sessionId: "second",
      params: {
        context: {
          id: 8,
          name: ADYEN_WATCH_WORLD,
          auxData: { isDefault: false, frameId: "child" },
        },
      },
    });
    await pause("same-site", "child", rule.path, "Fetch.failRequest", "second");
    await pause("lost-exclusivity", "child", rule.path, "Fetch.failRequest");
    expect(relay).toHaveBeenCalledTimes(1);
  } finally {
    await handle.detach();
    await stub.close();
  }
}, 15000);
