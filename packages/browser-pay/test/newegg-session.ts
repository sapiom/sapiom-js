import { startCdpStub, waitFor } from "./cdp-stub";
import { guestSave } from "./newegg-guest";
import { ADYEN_WATCH_WORLD } from "../src/adyen-blobs";
import { attachInterceptor, type InterceptorEvent } from "../src/interceptor";
import { HELD_PLACEHOLDER_ORIGIN } from "../src/typed-watch";
import type { PaymentRelay } from "../src/relay";

// The paired server suite uses the same paused request and public interceptor as the SDK tests.
// No browser, merchant connection or real payment credentials.
export async function guestSession(
  relay: PaymentRelay,
  injectionRef: string,
  body: string,
  page = guestSave.page,
  enabled = true,
) {
  const stub = await startCdpStub(({ method, params }) => {
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Runtime.evaluate") {
      if (params.expression === HELD_PLACEHOLDER_ORIGIN)
        return { result: { value: guestSave.origin } };
      if (params.expression === "location.origin")
        return { result: { value: new URL(page).origin } };
      if (params.expression === "location.origin + location.pathname")
        return { result: { value: page } };
    }
  });
  const events: InterceptorEvent[] = [];
  try {
    const handle = await attachInterceptor(stub.url, {
      placeholder: { number: "4242424242424242", injectionRef },
      processorProfiles: enabled
        ? [{ profileId: "newegg-guest", environment: "live" }]
        : [],
      relay,
    });
    handle.on((event) => events.push(event));
    try {
      for (const id of ["page", "card"]) {
        stub.emit({
          method: "Target.attachedToTarget",
          sessionId: id === "card" ? "page" : undefined,
          params: {
            sessionId: id,
            waitingForDebugger: true,
            targetInfo: {
              targetId: id,
              type: id === "page" ? "page" : "iframe",
              url: id === "page" ? page : guestSave.origin + "/payment/edit",
            },
          },
        });
        await waitFor(
          () =>
            stub.commands.some(
              (c) =>
                c.sessionId === id &&
                c.method === "Runtime.runIfWaitingForDebugger",
            ),
          "armed",
        );
      }
      stub.emit({
        method: "Runtime.executionContextCreated",
        sessionId: "card",
        params: {
          context: {
            id: 8,
            name: ADYEN_WATCH_WORLD,
            auxData: { frameId: "card" },
          },
        },
      });
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "card",
        params: {
          frameId: "card",
          requestId: "save",
          resourceType: "XHR",
          request: {
            method: "POST",
            url: guestSave.url,
            postData: body,
            headers: {
              "Content-Type": "application/json",
              Cookie: "fixture=private",
              Signature: "stale",
              Authorization: "private",
            },
          },
        },
      });
      await waitFor(
        () => stub.commands.some((c) => c.params.requestId === "save"),
        "save outcome",
      );
    } finally {
      await handle.detach();
    }
    return {
      commands: stub.commands.filter((c) => c.params.requestId === "save"),
      events,
    };
  } finally {
    await stub.close();
  }
}
