import { boltHandler } from "./bolt-handler";
import { PSP_HANDLERS } from "./handler-registry";
import type { HandlerPorts, HeldRequest } from "./psp-handler";

const ports: HandlerPorts = {
  frameInSession: async () => false,
  placeholderOrigin: async () => undefined,
};
const request: HeldRequest = {
  url: "https://sandbox.bolttk.com/token",
  method: "POST",
  body: "sealed",
  frameId: "frame",
  resourceType: "XHR",
  observedHashes: [],
};
it("declares delivery without performing I/O or registering itself", async () => {
  expect(await boltHandler.recognise(request, ports)).toEqual({
    environment: "test",
    delivery: { kind: "sealed-exchange" },
    forwardHeaders: [
      "accept",
      "content-type",
      "origin",
      "referer",
      "user-agent",
    ],
  });
  expect(boltHandler.sealedExchange?.profileId).toBe(boltHandler.profileId);
  expect(PSP_HANDLERS).not.toContain(boltHandler);
});
it.each([
  "https://sandbox.bolttk.com/token?x=1",
  "https://sandbox.bolttk.com/token#fragment",
  "https://other.example/token",
  "http://sandbox.bolttk.com/token",
  "https://sandbox.bolttk.com/public_key",
])("does not claim unrelated destination %s", async (url) => {
  expect(
    await boltHandler.recognise({ ...request, url }, ports),
  ).toBeUndefined();
});
it("leaves preflight to ordinary browser transport but claims malformed token requests for runtime refusal", async () => {
  expect(
    await boltHandler.recognise({ ...request, method: "OPTIONS" }, ports),
  ).toBeUndefined();
  expect(
    await boltHandler.recognise({ ...request, method: "GET", body: "" }, ports),
  ).toMatchObject({ delivery: { kind: "sealed-exchange" } });
});

it.each(["production.bolttk.com", "tokenizer.boltapp.com"])(
  "fits synthetic Lucky Brand retained live token route %s without registering it",
  async (host) => {
    expect(
      await boltHandler.recognise(
        {
          ...request,
          url: `https://${host}/token`,
          resourceType: "Fetch",
          body: JSON.stringify({
            public_key: "synthetic",
            nonce: "synthetic",
            payload: "synthetic",
          }),
        },
        ports,
      ),
    ).toMatchObject({
      environment: "live",
      delivery: { kind: "sealed-exchange" },
    });
    expect(
      boltHandler.sealedExchange?.encodePlaceholder({
        number: "4242424242424242",
        cvc: "123",
      }),
    ).toBe('{"cc":"4242424242424242","cvv":"123"}');
    expect(PSP_HANDLERS).not.toContain(boltHandler);
  },
);
it("does not expand trust to the additional retained Lucky Brand fallback host", async () => {
  expect(
    await boltHandler.recognise(
      { ...request, url: "https://tokenizer.bolt.com/token" },
      ports,
    ),
  ).toBeUndefined();
});
