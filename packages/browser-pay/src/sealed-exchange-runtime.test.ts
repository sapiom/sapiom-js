import nacl from "tweetnacl";
import { BOLT_EXCHANGE } from "./bolt";
import {
  SealedExchangeRuntime,
  selectSealedExchange,
} from "./sealed-exchange-runtime";
import type { CdpConnection, CdpEvent } from "./cdp";

const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64");
const placeholder = {
  number: "4111111111111111",
  cvc: "123",
  injectionRef: "held",
};
const keyUrl = "https://sandbox.bolttk.com/public_key";
const tokenUrl = "https://sandbox.bolttk.com/token";

describe("runtime-owned sealed exchange", () => {
  let runtime: SealedExchangeRuntime;
  afterEach(() => {
    runtime?.close();
    jest.restoreAllMocks();
  });
  async function setup() {
    const provider = nacl.box.keyPair();
    const page = nacl.box.keyPair();
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const send = jest.fn(
      async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "Page.getFrameTree")
          return { frameTree: { frame: { id: "frame", loaderId: "loader" } } };
        if (method === "Fetch.getResponseBody")
          return { body: b64(provider.publicKey) };
        return {};
      },
    );
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(b64(provider.publicKey)));
    runtime = new SealedExchangeRuntime(
      { send } as unknown as Pick<CdpConnection, "send">,
      BOLT_EXCHANGE,
      placeholder,
    );
    const pause = (response = false): CdpEvent => ({
      method: "Fetch.requestPaused",
      sessionId: "session",
      params: {
        requestId: "key",
        frameId: "frame",
        request: { url: keyUrl, method: "GET" },
        ...(response ? { responseStatusCode: 200 } : {}),
      },
    });
    await runtime.keyPause(pause());
    await runtime.keyPause(pause(true));
    const fulfill = calls.find((c) => c.method === "Fetch.fulfillRequest")!;
    const key = Buffer.from(fulfill.params.body as string, "base64").toString();
    const nonce = nacl.randomBytes(24);
    const body = JSON.stringify({
      nonce: b64(nonce),
      public_key: b64(page.publicKey),
      payload: b64(
        nacl.box(
          Buffer.from(
            JSON.stringify({ cc: placeholder.number, cvv: placeholder.cvc }),
          ),
          nonce,
          Buffer.from(key, "base64"),
          page.secretKey,
        ),
      ),
    });
    return { calls, body, key, page };
  }
  it("shares a bounded resealed answer between active duplicate waiters and releases it after the last waiter", async () => {
    const f = await setup();
    const one = await runtime.capture("session", "frame", tokenUrl, f.body);
    const two = await runtime.capture("session", "frame", tokenUrl, f.body);
    expect(two.body).toBe(one.body);
    const envelope = JSON.parse(one.body);
    const { createHash } = await import("node:crypto");
    const documentId = createHash("sha256")
      .update(JSON.stringify(["session", "frame", "loader", "held"]))
      .digest("hex");
    const answer = JSON.stringify({
      documentId,
      requestHash: envelope.requestHash,
      recipientKey: envelope.recipientKey,
      token: "synthetic-token",
    });
    const first = one.continue(answer);
    one.release();
    expect(two.continue(answer)).toBe(first);
    const sealed = JSON.parse(first);
    const clear = nacl.box.open(
      Buffer.from(sealed.payload, "base64"),
      Buffer.from(sealed.nonce, "base64"),
      Buffer.from(f.key, "base64"),
      f.page.secretKey,
    );
    expect(JSON.parse(Buffer.from(clear!).toString())).toEqual({
      token: "synthetic-token",
    });
    two.release();
    expect(() => two.continue(answer)).toThrow("bolt_document");
    expect(
      f.calls.filter((c) => c.method === "Fetch.continueRequest"),
    ).toHaveLength(1);
  });
  it("rejects an oversized continuation before parsing or retaining it", async () => {
    const f = await setup();
    const capture = await runtime.capture("session", "frame", tokenUrl, f.body);
    // 4097 characters but 8194 UTF-8 bytes: the limit is bytes, before JSON.parse.
    expect(() => capture.continue("é".repeat(4097))).toThrow(
      "bolt_continuation",
    );
    const duplicate = await runtime.capture(
      "session",
      "frame",
      tokenUrl,
      f.body,
    );
    const envelope = JSON.parse(capture.body);
    const { createHash } = await import("node:crypto");
    const documentId = createHash("sha256")
      .update(JSON.stringify(["session", "frame", "loader", "held"]))
      .digest("hex");
    const answer = JSON.stringify({
      documentId,
      requestHash: envelope.requestHash,
      recipientKey: envelope.recipientKey,
      token: "synthetic-token",
    });
    const valid = duplicate.continue(answer);
    expect(capture.continue(answer)).toBe(valid);
    capture.release();
    duplicate.release();
  });
  it("invalidates captured continuations on document retirement", async () => {
    const f = await setup();
    const capture = await runtime.capture("session", "frame", tokenUrl, f.body);
    runtime.event({
      method: "Page.frameNavigated",
      sessionId: "session",
      params: { frame: { id: "frame", loaderId: "next" } },
    });
    expect(() => capture.continue("{}")).toThrow("bolt_document");
    capture.release();
  });
  it("retains key-substitution evidence when fulfillment acknowledgement is lost", async () => {
    const provider = nacl.box.keyPair();
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(b64(provider.publicKey)));
    const send = jest.fn(async (method: string) => {
      if (method === "Page.getFrameTree")
        return { frameTree: { frame: { id: "frame", loaderId: "loader" } } };
      if (method === "Fetch.getResponseBody")
        return { body: b64(provider.publicKey) };
      if (method === "Fetch.fulfillRequest")
        throw new Error("lost acknowledgement");
      return {};
    });
    runtime = new SealedExchangeRuntime(
      { send } as unknown as Pick<CdpConnection, "send">,
      BOLT_EXCHANGE,
      placeholder,
    );
    const event: CdpEvent = {
      method: "Fetch.requestPaused",
      sessionId: "session",
      params: {
        requestId: "key",
        frameId: "frame",
        request: { url: keyUrl, method: "GET" },
      },
    };
    await runtime.keyPause(event);
    await runtime.keyPause({
      ...event,
      params: { ...event.params, responseStatusCode: 200 },
    });
    expect(runtime.ownsSubstitutedKey("session", "frame")).toBe(true);
    runtime.event({
      method: "Page.frameNavigated",
      sessionId: "session",
      params: { frame: { id: "frame", loaderId: "next" } },
    });
    expect(runtime.ownsSubstitutedKey("session", "frame")).toBe(false);
  });
  it("refuses an undeclared sibling before network I/O", async () => {
    const f = await setup();
    runtime.close();
    const network = jest.mocked(globalThis.fetch);
    network.mockClear();
    const send = jest.fn(async (method: string) =>
      method === "Page.getFrameTree"
        ? { frameTree: { frame: { id: "frame", loaderId: "loader" } } }
        : { body: f.key },
    );
    runtime = new SealedExchangeRuntime(
      { send } as unknown as Pick<CdpConnection, "send">,
      {
        ...BOLT_EXCHANGE,
        keySiblings: { "sandbox.bolttk.com": "unapproved.example" },
      },
      placeholder,
    );
    const event: CdpEvent = {
      method: "Fetch.requestPaused",
      sessionId: "session",
      params: {
        requestId: "key2",
        frameId: "frame",
        request: { url: keyUrl, method: "GET" },
      },
    };
    await runtime.keyPause(event);
    await runtime.keyPause({
      ...event,
      params: { ...event.params, responseStatusCode: 200 },
    });
    expect(network).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      "Fetch.failRequest",
      { requestId: "key2", errorReason: "Aborted" },
      "session",
    );
  });
});

it("refuses a second sealed key claimant, including the same profile twice", () => {
  expect(
    selectSealedExchange(keyUrl, [
      BOLT_EXCHANGE,
      { ...BOLT_EXCHANGE, profileId: "other" },
    ]),
  ).toEqual({ kind: "refused" });
  expect(selectSealedExchange(keyUrl, [BOLT_EXCHANGE, BOLT_EXCHANGE])).toEqual({
    kind: "refused",
  });
  expect(
    selectSealedExchange("https://unrelated.example/public_key", [
      BOLT_EXCHANGE,
    ]),
  ).toEqual({ kind: "none" });
});
