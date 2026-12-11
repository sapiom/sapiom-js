import { cloverHandler } from "./clover-handler";
import type { HandlerPorts, HeldRequest } from "./psp-handler";

const number = "4111111111111111";
const tokens = "https://token-sandbox.dev.clover.com/v1/tokens";
const card = {
  encrypted_pan: Buffer.alloc(256, 1).toString("base64"),
  first6: "411111",
  last4: "1111",
  brand: "VISA",
  exp_month: "4",
  exp_year: "29",
  cvv: "000",
};
const held = (overrides: Partial<HeldRequest> = {}, fields = {}) =>
  ({
    url: tokens,
    method: "POST",
    body: JSON.stringify({ card: { ...card, ...fields } }),
    frameId: "intermediate",
    resourceType: "Fetch",
    observedHashes: [],
    placeholderDigits: number,
    ...overrides,
  }) as HeldRequest;
const ports = (inSession = true): HandlerPorts => ({
  frameInSession: async () => inSession,
  placeholderOrigin: async () => undefined,
});

describe("Clover handler", () => {
  it("recognises the sandbox widget's tokens request for this placeholder", async () => {
    expect(await cloverHandler.recognise(held(), ports())).toEqual({
      environment: "test",
      origin: "https://checkout.sandbox.dev.clover.com",
      forwardHeaders: ["accept", "apikey", "content-type", "user-agent"],
    });
  });

  it("recognises the live host as live", async () => {
    expect(
      await cloverHandler.recognise(
        held({ url: "https://token.clover.com/v1/tokens" }),
        ports(),
      ),
    ).toMatchObject({
      environment: "live",
      origin: "https://checkout.clover.com",
    });
  });

  it.each([
    ["another card's first six digits", held({}, { first6: "555555" })],
    ["another card's last four digits", held({}, { last4: "4444" })],
    ["the AP and EU widgets' key hash", held({}, { public_key_hash: "x" })],
    ["no ciphertext", held({}, { encrypted_pan: undefined })],
    ["another path", held({ url: tokens.replace("tokens", "charges") })],
    ["a GET", held({ method: "GET" })],
    ["a document load", held({ resourceType: "Document" })],
    ["no placeholder digits", held({ placeholderDigits: undefined })],
    ["a body that is not JSON", held({ body: "card=1" })],
  ])("ignores %s", async (_, request) => {
    expect(await cloverHandler.recognise(request, ports())).toBeUndefined();
  });

  it("ignores a frame outside the session", async () => {
    expect(await cloverHandler.recognise(held(), ports(false))).toBeUndefined();
  });
});
