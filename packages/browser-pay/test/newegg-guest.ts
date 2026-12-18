// Synthetic values with the field names and types captured at the browser
// adapter of the archived guest client. No merchant code or session data.
const origin = "https://pmtcards.newegg.com";
export const guestSave = {
  origin,
  page: "https://secure.newegg.com/shop/checkout",
  url: origin + "/payment/api/SaveCardEdit",
  data: {
    Billing: {
      Address1: "1 Example Street",
      City: "Example",
      State: "CA",
      ZipCode: "90210",
      ContactWith: "Example",
      Phone: "",
      Fax: "",
      TransNumber: 0,
    },
    CreditCard: {
      IsDefault: false,
      HolderName: "Example",
      CreditCardNumber2: Buffer.alloc(256, 1).toString("base64"),
      ShippingTransactionNumber: 0,
      ExpirationDate: "09/99",
      PaytermsCode: "VI",
      DoNotSave: false,
      Cvv22: Buffer.alloc(256, 2).toString("base64"),
    },
    AccertifyIdentityInfo: {},
    Token: "fixture",
    TokenID: "fixture-id",
  },
};
