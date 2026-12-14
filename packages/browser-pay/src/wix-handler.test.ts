import { wixHandler, WIX_DETAILS_PATH, WIX_TOKENIZE_URL } from "./wix-handler";
import type { HandlerPorts, HeldRequest } from "./psp-handler";
const ports: HandlerPorts = {
  profileSelected: () => true,
  frameInSession: async () => true,
  placeholderOrigin: async () => undefined,
  profileRelayed: () => true,
};
const request = (url = WIX_TOKENIZE_URL): HeldRequest => ({
  url,
  method: "POST",
  body: JSON.stringify({
    creditCard: { number: "4242424242424242" },
  }),
  placeholderDigits: "4242424242424242",
  observedHashes: [],
  frameId: "frame",
  resourceType: "XHR",
});
describe("Wix handler", () => {
  it("leaves the generic route intact unless explicitly selected", async () => {
    expect(
      await wixHandler.recognise(request(), {
        ...ports,
        profileSelected: () => false,
      }),
    ).toBeUndefined();
  });
  it("recognizes only its held initial PAN and preserves merchant session headers", async () => {
    expect(await wixHandler.recognise(request(), ports)).toEqual({
      environment: "live",
      forwardHeaders: "request",
    });
    expect(
      await wixHandler.recognise(
        { ...request(), placeholderDigits: "4111111111111111" },
        ports,
      ),
    ).toBeUndefined();
  });
  it("holds a token-only continuation only after this page's initial relay", async () => {
    const input = {
      ...request("https://merchant.example" + WIX_DETAILS_PATH),
      body: '{"details":{"card":{"numberToken":"synthetic"}}}',
    };
    expect(await wixHandler.recognise(input, ports)).toBeDefined();
    expect(
      await wixHandler.recognise(input, {
        ...ports,
        profileRelayed: () => false,
      }),
    ).toBeUndefined();
    expect(
      await wixHandler.recognise(input, {
        ...ports,
        profileRelayed: undefined,
      }),
    ).toBeUndefined();
  });
  it.each(["{broken", "[]", "x".repeat(65537)])(
    "holds a malformed owned continuation",
    async (body) => {
      expect(
        await wixHandler.recognise(
          { ...request("https://merchant.example" + WIX_DETAILS_PATH), body },
          ports,
        ),
      ).toBeDefined();
    },
  );
  it.each([
    "https://merchant.example/unrelated",
    "http://merchant.example" + WIX_DETAILS_PATH,
    "https://merchant.example" + WIX_DETAILS_PATH + "?redirect=other",
  ])("does not broaden the destination %s", async (url) => {
    expect(await wixHandler.recognise(request(url), ports)).toBeUndefined();
  });
});
