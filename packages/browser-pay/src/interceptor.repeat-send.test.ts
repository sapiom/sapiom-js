import type { RelayRequest, RelayResponse } from "./contract";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";

const NUMBER = "4242424242424242";
const TOKENS_URL = "https://api.stripe.com/v1/confirmation_tokens";

/** What Stripe's Payment Element posts with the card; `step` differs between its two sends. */
function cardForm(step: string): string {
  return new URLSearchParams({
    "payment_method_data[type]": "card",
    "payment_method_data[card][number]": "4242 4242 4242 4242",
    "payment_method_data[card][cvc]": "123",
    "payment_method_data[card][exp_month]": "12",
    "payment_method_data[card][exp_year]": "30",
    "client_attribution_metadata[step]": step,
  }).toString();
}

const relayed = (id: string): RelayResponse => ({
  outcome: "relayed",
  response: {
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, object: "confirmation_token" }),
  },
});

/**
 * A checkout that sends the card in two requests. The interceptor holds no
 * count of sends: each held request goes to the relay under its own
 * idempotency key, and the relay decides whether the second is sent.
 */
describe("a checkout that sends the card twice", () => {
  let stub: CdpStub | undefined;
  let handle: InterceptorHandle | undefined;

  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
    handle = undefined;
    stub = undefined;
  });

  async function twoSends(answers: RelayResponse[]) {
    const calls: RelayRequest[] = [];
    const events: InterceptorEvent[] = [];
    stub = await startCdpStub((command) =>
      command.method === "Target.getTargets" ? { targetInfos: [] } : undefined,
    );
    handle = await attachInterceptor(stub.url, {
      placeholder: { number: NUMBER, injectionRef: "inj_two_sends" },
      relay: {
        async relay(request) {
          calls.push(request);
          return answers[calls.length - 1]!;
        },
      },
    });
    handle.on((event) => events.push(event));
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "page-1",
        waitingForDebugger: true,
        targetInfo: {
          targetId: "target-page",
          type: "page",
          url: "https://shop.example/checkout",
        },
      },
    });
    await waitFor(
      () => stub!.commands.some((command) => command.method === "Fetch.enable"),
      "Fetch.enable",
    );
    const settled = () =>
      stub!.commands.filter(
        (command) =>
          command.method === "Fetch.fulfillRequest" ||
          command.method === "Fetch.failRequest",
      );
    for (const [index, step] of ["continue", "purchase"].entries()) {
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "page-1",
        params: {
          requestId: `req-${step}`,
          request: {
            url: TOKENS_URL,
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            postData: cardForm(step),
          },
        },
      });
      await waitFor(() => settled().length === index + 1, `${step} settled`);
    }
    return { calls, events, settled: settled() };
  }

  it("relays both requests, each under its own idempotency key, and fulfills both", async () => {
    const { calls, settled } = await twoSends([
      relayed("ctoken_1"),
      relayed("ctoken_2"),
    ]);

    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.request.url)).toEqual([
      TOKENS_URL,
      TOKENS_URL,
    ]);
    expect(calls.map((call) => call.injectionRef)).toEqual([
      "inj_two_sends",
      "inj_two_sends",
    ]);
    expect(calls[0]!.idempotencyKey).not.toBe(calls[1]!.idempotencyKey);
    // The relay refuses a profile it doesn't know, so the processor is never named here.
    expect(calls.every((call) => call.profileId === undefined)).toBe(true);
    expect(
      settled.map((command) => [command.method, command.params.requestId]),
    ).toEqual([
      ["Fetch.fulfillRequest", "req-continue"],
      ["Fetch.fulfillRequest", "req-purchase"],
    ]);
    const bodies = settled.map((command) =>
      Buffer.from(command.params.body as string, "base64").toString(),
    );
    expect(bodies[0]).toContain("ctoken_1");
    expect(bodies[1]).toContain("ctoken_2");
  });

  it("fails only the second request when the relay refuses it already_relayed", async () => {
    const { calls, events, settled } = await twoSends([
      relayed("ctoken_1"),
      { outcome: "refused", reason: "already_relayed" },
    ]);

    expect(calls).toHaveLength(2);
    expect(
      settled.map((command) => [command.method, command.params.requestId]),
    ).toEqual([
      ["Fetch.fulfillRequest", "req-continue"],
      ["Fetch.failRequest", "req-purchase"],
    ]);
    const refusals = () => events.filter((event) => event.type === "refused");
    await waitFor(() => refusals().length === 1, "refused event");
    expect(refusals()).toEqual([
      {
        type: "refused",
        url: "https://api.stripe.com",
        reason: "already_relayed",
      },
    ]);
  });
});
