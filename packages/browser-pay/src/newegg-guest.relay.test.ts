import { guestSession } from "../test/newegg-session";
import { guestSave } from "../test/newegg-guest";
import { stubPaymentRelay } from "../test/stub-relay";
import type { RelayRequest } from "./contract";
const { data, page, origin } = guestSave;
const body = (changes: object = {}) =>
  JSON.stringify({
    ...data,
    CreditCard: { ...data.CreditCard, DoNotSave: true, ...changes },
  });

it("pauses a bound guest save once and drops stale browser authority", async () => {
  const relay = jest.fn(async (_request: RelayRequest) => ({
    outcome: "relayed" as const,
    response: { status: 200, headers: {}, body: "{}" },
  }));
  const result = await guestSession(stubPaymentRelay(relay), "fixture", body());
  expect(relay).toHaveBeenCalledTimes(1);
  expect(relay.mock.calls[0]?.[0]).toMatchObject({
    profileId: "newegg-guest",
    pageUrl: page,
    injectionRef: "fixture",
  });
  expect(relay.mock.calls[0]?.[0].request.headers).toEqual({
    "content-type": "application/json",
    origin,
  });
  expect(result.commands.map((c) => c.method)).toEqual([
    "Fetch.fulfillRequest",
  ]);
  expect(JSON.stringify(result.events)).not.toContain(
    data.CreditCard.CreditCardNumber2,
  );
});

it.each([
  ["default SDK", body(), page, false],
  ["retention unknown", body({ DoNotSave: false }), page, true],
  ["changed checkout", body(), page + "/other", true],
  [
    "unsupported block lengths",
    body({
      CreditCardNumber2: Buffer.alloc(32, 1).toString("base64"),
      Cvv22: Buffer.alloc(32, 2).toString("base64"),
    }),
    page,
    true,
  ],
] as const)("stops %s before the relay", async (_, input, top, enabled) => {
  const relay = jest.fn(async () => ({ outcome: "unknown" as const }));
  const result = await guestSession(
    stubPaymentRelay(relay),
    "fixture",
    input,
    top,
    enabled,
  );
  expect(relay).not.toHaveBeenCalled();
  expect(result.commands.map((c) => c.method)).toEqual(["Fetch.failRequest"]);
});
