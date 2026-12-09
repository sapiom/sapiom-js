import nacl from "tweetnacl";
import { BoltDocumentSession, BoltDocument } from "./bolt";

const scope: BoltDocument = {
  sessionId: "s",
  frameId: "f",
  loaderId: "document-1",
  injectionRef: "held-card",
};
const placeholder = { number: "4111111111111111", cvc: "123" };
const keyUrl = "https://sandbox.bolttk.com/public_key";
const tokenUrl = "https://sandbox.bolttk.com/token";
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
function fixture() {
  let now = 1;
  const session = new BoltDocumentSession(scope, () => now);
  const provider = nacl.box.keyPair();
  const page = nacl.box.keyPair();
  const response = { url: keyUrl, status: 200, body: b64(provider.publicKey) };
  const sibling = {
    ...response,
    url: "https://tokenizer-sandbox.boltapp.com/public_key",
  };
  const standIn = session.keyResponse(scope, response, sibling);
  session.keyFulfilled(scope, standIn);
  const seal = (card = placeholder) => {
    const nonce = nacl.randomBytes(24);
    return JSON.stringify({
      nonce: b64(nonce),
      public_key: b64(page.publicKey),
      payload: b64(
        nacl.box(
          Buffer.from(JSON.stringify({ cc: card.number, cvv: card.cvc })),
          nonce,
          Buffer.from(standIn, "base64"),
          page.secretKey,
        ),
      ),
    });
  };
  return {
    session,
    page,
    response,
    sibling,
    standIn,
    seal,
    expire: () => {
      now += 120_000;
    },
  };
}

describe("Bolt document continuation", () => {
  it("exports bounded placeholder verification evidence only for the captured document", () => {
    const f = fixture();
    expect(() => f.session.relayEnvelope(scope)).toThrow("bolt_request");
    const body = f.seal();
    const captured = f.session.capture(scope, tokenUrl, body, placeholder);
    const evidence = JSON.parse(f.session.relayEnvelope(scope));
    expect(Object.keys(evidence).sort()).toEqual([
      "document",
      "recipientKey",
      "requestHash",
      "sealedBody",
      "standInSecret",
      "version",
    ]);
    expect(evidence).toMatchObject({
      version: 1,
      document: scope,
      sealedBody: body,
      requestHash: captured.requestHash,
      recipientKey: captured.recipientKey,
    });
    expect(
      b64(
        nacl.box.keyPair.fromSecretKey(
          Buffer.from(evidence.standInSecret, "base64"),
        ).publicKey,
      ),
    ).toBe(f.standIn);
    expect(JSON.stringify(evidence)).not.toContain(placeholder.number);
    expect(() =>
      f.session.relayEnvelope({ ...scope, loaderId: "other" }),
    ).toThrow("bolt_document");
    expect(() => f.session.relayEnvelope(scope)).toThrow("bolt_document");
  });

  it("substitutes a key, verifies the sealed placeholder and returns only the token to the original sender", () => {
    const f = fixture();
    const body = f.seal();
    const captured = f.session.capture(scope, tokenUrl, body, placeholder);
    expect(f.session.capture(scope, tokenUrl, body, placeholder)).toEqual(
      captured,
    );
    const reply = JSON.parse(
      f.session.continue(scope, { ...captured, token: "synthetic-token" }),
    );
    const opened = nacl.box.open(
      Buffer.from(reply.payload, "base64"),
      Buffer.from(reply.nonce, "base64"),
      Buffer.from(f.standIn, "base64"),
      f.page.secretKey,
    );
    expect(JSON.parse(Buffer.from(opened!).toString())).toEqual({
      token: "synthetic-token",
    });
    expect(() =>
      f.session.continue(scope, { ...captured, token: "synthetic-token" }),
    ).toThrow("bolt_document");
  });

  it("does not open or relay ciphertext of a different published test card", () => {
    const f = fixture();
    expect(() =>
      f.session.capture(
        scope,
        tokenUrl,
        f.seal({ number: "5555555555554444", cvc: "321" }),
        placeholder,
      ),
    ).toThrow("bolt_placeholder");
  });

  it.each(["loaderId", "frameId", "sessionId", "injectionRef"] as const)(
    "rejects a different %s",
    (field) => {
      const f = fixture();
      expect(() =>
        f.session.capture(
          { ...scope, [field]: "other" },
          tokenUrl,
          f.seal(),
          placeholder,
        ),
      ).toThrow("bolt_document");
    },
  );

  it("invalidates the key on navigation but not a same-document hash change or another frame", () => {
    const f = fixture();
    f.session.documentEvent("Page.frameNavigated", "s", "other", "other");
    f.session.documentEvent("Page.navigatedWithinDocument", "s", "f");
    const captured = f.session.capture(scope, tokenUrl, f.seal(), placeholder);
    f.session.documentEvent("Page.frameNavigated", "s", "f", "document-2");
    expect(() =>
      f.session.continue(scope, { ...captured, token: "token" }),
    ).toThrow("bolt_document");
  });

  it.each(["close", "expire"] as const)(
    "refuses continuation after %s",
    (action) => {
      const f = fixture();
      const captured = f.session.capture(
        scope,
        tokenUrl,
        f.seal(),
        placeholder,
      );
      if (action === "close") f.session.close();
      else f.expire();
      expect(() =>
        f.session.continue(scope, { ...captured, token: "token" }),
      ).toThrow("bolt_document");
    },
  );

  it("rejects changed requests and misbound replies", () => {
    const f = fixture();
    const captured = f.session.capture(scope, tokenUrl, f.seal(), placeholder);
    expect(() =>
      f.session.capture(scope, tokenUrl, f.seal(), placeholder),
    ).toThrow("bolt_duplicate");
    expect(() =>
      f.session.continue(scope, {
        ...captured,
        requestHash: "wrong",
        token: "token",
      }),
    ).toThrow("bolt_continuation");
  });

  it("does not capture before the substitute key is fulfilled to the page", () => {
    const f = fixture();
    const session = new BoltDocumentSession(scope);
    session.keyResponse(scope, f.response, f.sibling);
    expect(() =>
      session.capture(scope, tokenUrl, f.seal(), placeholder),
    ).toThrow("bolt_unobserved_key");
  });

  it("rejects missing keys, changed keys and environment mismatch", () => {
    const f = fixture();
    expect(() =>
      new BoltDocumentSession(scope).capture(
        scope,
        tokenUrl,
        f.seal(),
        placeholder,
      ),
    ).toThrow("bolt_unobserved_key");
    expect(() =>
      f.session.capture(
        scope,
        "https://production.bolttk.com/token",
        f.seal(),
        placeholder,
      ),
    ).toThrow("bolt_unobserved_key");
    expect(() =>
      f.session.keyResponse(scope, f.response, {
        ...f.sibling,
        url: "https://tokenizer.boltapp.com/public_key",
      }),
    ).toThrow("bolt_key");
    const other = fixture();
    expect(() =>
      other.session.keyResponse(scope, other.response, {
        ...other.sibling,
        body: b64(nacl.box.keyPair().publicKey),
      }),
    ).toThrow("bolt_key");
  });
});

it("preserves the destination refusal code for malformed token URLs", () => {
  const f = fixture();
  expect(() =>
    f.session.capture(scope, "not a URL", f.seal(), placeholder),
  ).toThrow("bolt_destination");
  f.session.close();
});
