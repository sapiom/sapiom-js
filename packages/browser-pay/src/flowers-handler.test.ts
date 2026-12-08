import { flowersHandler } from "./flowers-handler";
const origin = "https://www.harryanddavid.com";
const path = "/r/api/checkout/v2/cart/cart-a/submitcart";
describe("Flowers route", () => {
  it("holds even malformed bodies for authoritative backend refusal", () => {
    expect(flowersHandler.recognise("{", [], origin + path)).toBe(true);
    expect(flowersHandler.send({ method: "POST", pageOrigin: origin })).toEqual(
      { kind: "prepared", profileId: "flowers-order" },
    );
  });
  it.each([
    "https://www.cheryls.com" + path,
    origin + path + "/",
    origin + path + "#x",
    "https://user@www.harryanddavid.com" + path,
    "https://payment.18f.tech/r/api/payment-services/protect/v1/tokenize-card",
    origin + path.replace("cart-a", "cart%2Da"),
  ])("leaves other destinations unselected", (url) => {
    expect(flowersHandler.recognise("{}", [], url)).toBe(false);
  });
  it("refuses a different page origin or method", () => {
    expect(
      flowersHandler.send({ method: "GET", pageOrigin: origin }).kind,
    ).toBe("refused");
    expect(
      flowersHandler.send({
        method: "POST",
        pageOrigin: "https://www.cheryls.com",
      }).kind,
    ).toBe("refused");
  });
});
