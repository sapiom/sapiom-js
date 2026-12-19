import { createPublicKey } from "node:crypto";
import {
  extractNeweggPublicKeyPem,
  isNeweggSaveSuccess,
  neweggHandler,
  NEWEGG_CARD_ORIGIN,
  NEWEGG_CHECKOUT_ORIGIN,
} from "./newegg-handler";

const saveBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    Billing: { Address1: "1 Example St", ZipCode: "90210", TransNumber: 0 },
    CreditCard: {
      PaytermsLabel: "MasterCard",
      IsDefault: false,
      HolderName: "Test Buyer",
      CreditCardNumber2: Buffer.alloc(32, 1).toString("base64"),
      ShippingTransactionNumber: 0,
      ExpirationDate: "09/29",
      PaytermsCode: "MC",
      DoNotSave: false,
      Cvv22: Buffer.alloc(32, 2).toString("base64"),
      ...overrides,
    },
    AccertifyIdentityInfo: { pageID: 1 },
    Token: "tok-1",
    TokenID: "tid-1",
  });

const ports = (overrides: Record<string, unknown> = {}) => ({
  frameInSession: async () => true,
  placeholderOrigin: async () => NEWEGG_CARD_ORIGIN,
  profileSelected: () => true,
  profileRelayed: () => false,
  ...overrides,
});

describe("neweggHandler", () => {
  it("recognises SaveCardEdit with query params, 9-field CreditCard, DoNotSave=false, and 32-byte ciphertext", async () => {
    const result = await neweggHandler.recognise(
      {
        method: "POST",
        url: "https://pmtcards.newegg.com/payment/api/SaveCardEdit?timestamp=1&nonce=2&appId=3",
        resourceType: "XHR",
        body: saveBody(),
        frameId: "frame-1",
        observedHashes: [],
      },
      ports(),
    );
    expect(result).toEqual({
      environment: "live",
      origin: NEWEGG_CARD_ORIGIN,
      forwardHeaders: "browser",
    });
  });

  it("recognises SaveCardEdit with 256-byte ciphertext and checkout origin", async () => {
    const result = await neweggHandler.recognise(
      {
        method: "POST",
        url: "https://pmtcards.newegg.com/payment/api/SaveCardEdit",
        resourceType: "Fetch",
        body: saveBody({
          DoNotSave: true,
          CreditCardNumber2: Buffer.alloc(256, 3).toString("base64"),
          Cvv22: Buffer.alloc(256, 4).toString("base64"),
        }),
        frameId: "frame-1",
        observedHashes: [],
      },
      ports({ placeholderOrigin: async () => NEWEGG_CHECKOUT_ORIGIN }),
    );
    expect(result?.environment).toBe("live");
  });

  it("ignores SaveCardEdit from unrelated origin or with TransactionNumber", async () => {
    expect(
      await neweggHandler.recognise(
        {
          method: "POST",
          url: "https://pmtcards.newegg.com/payment/api/SaveCardEdit",
          resourceType: "XHR",
          body: saveBody(),
          frameId: "frame-1",
          observedHashes: [],
        },
        ports({ placeholderOrigin: async () => "https://evil.example" }),
      ),
    ).toBeUndefined();

    expect(
      await neweggHandler.recognise(
        {
          method: "POST",
          url: "https://pmtcards.newegg.com/payment/api/SaveCardEdit",
          resourceType: "XHR",
          body: saveBody({ TransactionNumber: 12345 }),
          frameId: "frame-1",
          observedHashes: [],
        },
        ports(),
      ),
    ).toBeUndefined();
  });

  it("recognises PlaceOrderApi continuation only after SaveCardEdit relayed and when Cvv2 is non-empty", async () => {
    const req = {
      method: "POST",
      url: "https://secure.newegg.com/shop/api/PlaceOrderApi?timestamp=1&nonce=2&appId=3",
      resourceType: "XHR",
      body: JSON.stringify({ SessionID: "s1", Cvv2: "456" }),
      frameId: "page-1",
      observedHashes: [],
    };
    expect(
      await neweggHandler.recognise(
        req,
        ports({ profileRelayed: () => false }),
      ),
    ).toBeUndefined();
    expect(
      await neweggHandler.recognise(
        { ...req, body: JSON.stringify({ SessionID: "s1", Cvv2: "" }) },
        ports({ profileRelayed: () => true }),
      ),
    ).toBeUndefined();
    expect(
      await neweggHandler.recognise(req, ports({ profileRelayed: () => true })),
    ).toEqual({
      environment: "live",
      forwardHeaders: "browser",
    });
  });
});

describe("extractNeweggPublicKeyPem", () => {
  const modulus = Buffer.from([
    0xc1,
    ...Array(5).fill([0xfb, 0xef, 0xbe, 0xff, 0xff, 0xff]).flat(),
    0x01,
  ]);
  const realPem = createPublicKey({
    key: { kty: "RSA", n: modulus.toString("base64url"), e: "AQAB" },
    format: "jwk",
  })
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();
  const sampleB64 = realPem.split("\n").slice(1, -1).join("");
  it("extracts literal PEM from payment/edit HTML", () => {
    const html =
      '<script>var Key = "-----BEGIN PUBLIC KEY-----\\n' +
      sampleB64 +
      '\\n-----END PUBLIC KEY-----";</script>';
    const pem = extractNeweggPublicKeyPem(html);
    expect(pem).toContain("-----BEGIN PUBLIC KEY-----");
    expect(pem).toContain(sampleB64.slice(0, 64));
    expect(pem).toContain("-----END PUBLIC KEY-----");
  });
  it("extracts raw base64 Key field from payment/edit HTML", () => {
    const html =
      '<script>window.__STATE__ = {"Key":"' + sampleB64 + '"};</script>';
    const pem = extractNeweggPublicKeyPem(html);
    expect(pem).toContain("-----BEGIN PUBLIC KEY-----");
    expect(pem).toContain("-----END PUBLIC KEY-----");
  });
  const escapeJson = (text: string) =>
    text
      .replace(/\//g, "\\u002F")
      .replace(/\+/g, "\\u002B")
      .replace(/=/g, "\\u003D");
  it("extracts a 256-bit PEM from unicode-escaped JSON with a publicKey field", () => {
    expect(realPem).toMatch(/[+/]/);
    const html =
      "<script>window.cfg = " +
      escapeJson(JSON.stringify({ publicKey: realPem })) +
      ";</script>";
    expect(html).not.toContain("-----BEGIN PUBLIC KEY-----\n");
    const pem = extractNeweggPublicKeyPem(html);
    expect(pem).toBe(realPem);
    expect(createPublicKey(pem!).asymmetricKeyDetails?.modulusLength).toBe(256);
  });
  it("extracts a slash-escaped PEM and an unquoted PublicKey base64 field", () => {
    expect(
      extractNeweggPublicKeyPem(JSON.stringify(realPem).replace(/\//g, "\\/")),
    ).toBe(realPem);
    const b64 = realPem.split("\n").slice(1, -1).join("");
    expect(extractNeweggPublicKeyPem("{ PublicKey: '" + b64 + "' }")).toBe(
      realPem,
    );
  });
  it("returns undefined when no key is present or only an unrelated key field", () => {
    const b64 = realPem.split("\n").slice(1, -1).join("");
    expect(
      extractNeweggPublicKeyPem("<html><body>no key</body></html>"),
    ).toBeUndefined();
    expect(
      extractNeweggPublicKeyPem('{"apiKey":"' + b64 + '"}'),
    ).toBeUndefined();
    expect(extractNeweggPublicKeyPem("")).toBeUndefined();
  });
  it("skips a bogus PEM, an EC key and a short Key field for a later valid RSA key", () => {
    const bogusPem =
      "-----BEGIN PUBLIC KEY-----\n" +
      "A".repeat(64) +
      "\n-----END PUBLIC KEY-----";
    const ecPem = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
        y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
      },
      format: "jwk",
    })
      .export({ type: "spki", format: "pem" })
      .toString()
      .trim();
    const html =
      "<script>" +
      JSON.stringify({ other: bogusPem, ec: ecPem, Key: "c2hvcnQ=" }) +
      ';var cfg = {"Key":"' +
      "B".repeat(64) +
      '"};' +
      "var real = " +
      JSON.stringify({ publicKey: sampleB64 }) +
      "</script>";
    expect(extractNeweggPublicKeyPem(html)).toBe(realPem);
    expect(
      extractNeweggPublicKeyPem(JSON.stringify({ bogusPem, ecPem })),
    ).toBeUndefined();
  });
  it("refuses two distinct valid RSA keys but accepts repeated copies of one", () => {
    const otherPem = createPublicKey({
      key: {
        kty: "RSA",
        n: Buffer.from([0xc1, ...Array(30).fill(0xab), 0x01]).toString(
          "base64url",
        ),
        e: "AQAB",
      },
      format: "jwk",
    })
      .export({ type: "spki", format: "pem" })
      .toString()
      .trim();
    expect(
      extractNeweggPublicKeyPem(realPem + "\n" + otherPem),
    ).toBeUndefined();
    expect(
      extractNeweggPublicKeyPem(
        realPem + "\n" + realPem + '\n{"Key":"' + sampleB64 + '"}',
      ),
    ).toBe(realPem);
  });
  it("prefers a later valid PEM over an earlier unparseable one", () => {
    const bogusPem =
      "-----BEGIN PUBLIC KEY-----\n" +
      "A".repeat(64) +
      "\n-----END PUBLIC KEY-----";
    expect(extractNeweggPublicKeyPem(bogusPem + "\n" + realPem)).toBe(realPem);
  });
  it("passes per-session publicKeyPem through neweggHandler.recognise", async () => {
    const samplePem =
      "-----BEGIN PUBLIC KEY-----\n" + sampleB64 + "\n-----END PUBLIC KEY-----";
    const body = JSON.stringify({
      Billing: { Country: "USA" },
      CreditCard: {
        DoNotSave: false,
        IsDefault: false,
        ExpirationDate: "12/30",
        CreditCardNumber2: "AAA",
        Cvv22: "BBB",
      },
    });
    const res = await neweggHandler.recognise(
      {
        url: "https://pmtcards.newegg.com/payment/api/SaveCardEdit?timestamp=1&nonce=2&appId=3",
        method: "POST",
        body,
        frameId: "f1",
        resourceType: "XHR",
        observedHashes: [],
      },
      {
        frameInSession: async () => true,
        placeholderOrigin: async () => "https://pmtcards.newegg.com",
        readFramePublicKeyPem: async () => samplePem,
      },
    );
    expect(res?.newegg?.publicKeyPem).toBe(samplePem);
  });
});

describe("isNeweggSaveSuccess", () => {
  const saveUrl = NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit?appId=1";
  it("is true only for a 200 SaveCardEdit answer reporting Result Success", () => {
    const ok = JSON.stringify({ Result: "Success" });
    expect(isNeweggSaveSuccess(saveUrl, { status: 200, body: ok })).toBe(true);
    expect(isNeweggSaveSuccess(saveUrl, { status: 403, body: ok })).toBe(false);
    expect(
      isNeweggSaveSuccess(saveUrl, {
        status: 200,
        body: JSON.stringify({ Result: "Failed" }),
      }),
    ).toBe(false);
    expect(isNeweggSaveSuccess(saveUrl, { status: 200, body: "" })).toBe(false);
    expect(
      isNeweggSaveSuccess(
        NEWEGG_CHECKOUT_ORIGIN + "/payment/api/SaveCardEdit",
        { status: 200, body: ok },
      ),
    ).toBe(false);
  });
});
