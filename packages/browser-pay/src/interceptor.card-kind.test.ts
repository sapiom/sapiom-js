import {
  attachInterceptor,
  reportOrder,
  reportOutcome,
  type AttachOptions,
  type HeldPlaceholder,
  type InterceptorEvent,
} from "./index";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";

const NUMBER = "4895370012345678";
const CVC = "737";
const INJECTION_REF = "00000000-0000-4000-8000-000000000002";
const REPORTED_AT = "2026-01-02T03:04:05.000Z";
const CARD_BODY = `number=${NUMBER}&cvc=${CVC}`;

describe("attachInterceptor by placeholder kind", () => {
  let stub: CdpStub;
  const relay = jest.fn();
  const handoverReport = jest.fn();
  const warn = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    relay.mockResolvedValue({
      outcome: "relayed",
      response: { status: 200, headers: {}, body: "{}" },
    });
    stub = await startCdpStub((command) =>
      command.method === "Target.getTargets" ? { targetInfos: [] } : undefined,
    );
  });

  afterEach(async () => {
    await stub.close();
  });

  function options(placeholder: Partial<HeldPlaceholder> = {}): AttachOptions {
    return {
      relay: { relay, handoverReport },
      placeholder: {
        number: NUMBER,
        injectionRef: INJECTION_REF,
        ...placeholder,
      },
      logger: { warn },
    };
  }

  async function rejection(attach: Promise<unknown>): Promise<Error> {
    const error = await attach.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof Error)) throw new Error("attach did not reject");
    return error;
  }

  it.each([{}, { kind: undefined }, { kind: "placeholder" }] as const)(
    "pauses and relays the card request for %j",
    async (placeholder) => {
      const events: InterceptorEvent[] = [];
      const handle = await attachInterceptor(stub.url, options(placeholder));
      handle.on((event) => events.push(event));
      stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "page-1",
          waitingForDebugger: false,
          targetInfo: {
            targetId: "target-1",
            type: "page",
            url: "https://shop.example/checkout",
          },
        },
      });
      await waitFor(
        () => stub.commands.some(({ method }) => method === "Fetch.enable"),
        "the page to be armed",
      );
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "page-1",
        params: {
          requestId: "fetch-1",
          resourceType: "Fetch",
          request: {
            url: "https://shop.example/charge",
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            hasPostData: true,
            postData: CARD_BODY,
          },
        },
      });
      await waitFor(() => events.length > 0, "the request to be held");
      await handle.detach();

      expect(events[0]).toMatchObject({ type: "paused", method: "POST" });
    },
  );

  it("sends the browser no command for a network token", async () => {
    const handle = await attachInterceptor(
      stub.url,
      options({ kind: "network_token" }),
    );
    await handle.detach();

    expect(stub.commands).toEqual([]);
  });

  it("returns a working handle for a network token", async () => {
    const handle = await attachInterceptor(
      stub.url,
      options({ kind: "network_token" }),
    );
    const listener = jest.fn();
    const unsubscribe = handle.on(listener);

    await expect(handle.submitChallengeCode("page-1", "123456")).resolves.toBe(
      false,
    );
    expect(unsubscribe()).toBeUndefined();
    await expect(handle.detach()).resolves.toBeUndefined();
    await expect(handle.detach()).resolves.toBeUndefined();
    expect(() => handle.on(listener)()).not.toThrow();

    expect(listener).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
    expect(handoverReport).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["", "A CDP websocket URL is required"],
    ["not-a-url", "CDP websocket URL is invalid"],
    [
      "file:///tmp/browser",
      "CDP URL must start with ws://, wss://, http:// or https://",
    ],
  ])(
    "refuses the unusable CDP URL %j for a network token",
    async (url, message) => {
      await expect(
        attachInterceptor(url, options({ kind: "network_token" })),
      ).rejects.toThrow(message);
    },
  );

  it("keeps the card out of a network token's option errors", async () => {
    const error = await rejection(
      attachInterceptor(
        stub.url,
        options({ kind: "network_token", injectionRef: "" }),
      ),
    );

    expect(error.message).toContain("placeholder.injectionRef");
    expect(String(error.stack)).not.toContain(NUMBER);
  });

  it.each(["cryptogram", "", null, NUMBER])(
    "refuses the unknown kind %j without repeating it",
    async (kind) => {
      const error = await rejection(
        attachInterceptor(
          stub.url,
          options({ kind: kind as HeldPlaceholder["kind"] }),
        ),
      );

      expect(error.message).toBe(
        "This version of @sapiom/browser-pay does not support this placeholder.kind. Update @sapiom/browser-pay to the latest version.",
      );
      expect(stub.commands).toEqual([]);
    },
  );

  it.each(["placeholder", "network_token"] as const)(
    "reports the order and outcome without the card for %s",
    async (kind) => {
      const attached = options({ kind });
      const handle = await attachInterceptor(stub.url, attached);
      const order = {
        status: "placed",
        orderNumber: "ORDER-1",
        charged: null,
        screenshot: null,
        reportedAt: REPORTED_AT,
      };
      const fetchImpl = jest.fn<
        ReturnType<typeof fetch>,
        Parameters<typeof fetch>
      >(
        async () =>
          new Response(
            JSON.stringify({
              order,
              version: "v2",
              reportedOutcome: {
                status: "placed",
                source: "agent",
                reportedAt: REPORTED_AT,
                orderNumber: "ORDER-1",
              },
              nextAction: { type: "none", actor: "none" },
            }),
          ),
      );
      const report = {
        baseUrl: "https://api.example",
        apiKey: "test-order-key",
        transactionId: "tx-1",
        status: "placed",
        orderNumber: "ORDER-1",
        fetchImpl,
      } as const;

      await expect(reportOrder(report)).resolves.toEqual(order);
      await expect(
        reportOutcome({
          ...report,
          injectionRef: attached.placeholder.injectionRef,
        }),
      ).resolves.toMatchObject({
        reportedOutcome: { status: "placed", orderNumber: "ORDER-1" },
        nextAction: { type: "none" },
      });
      await handle.detach();

      expect(
        fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
      ).toEqual([
        { status: "placed", orderNumber: "ORDER-1" },
        {
          status: "placed",
          orderNumber: "ORDER-1",
          injectionRef: INJECTION_REF,
        },
      ]);
    },
  );
});
