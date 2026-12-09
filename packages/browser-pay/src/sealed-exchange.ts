import type { ProcessorEnvironment } from "./psp-handler.js";
import { createHash, timingSafeEqual } from "node:crypto";
import nacl from "tweetnacl";

export interface SealedDocument {
  sessionId: string;
  frameId: string;
  loaderId: string;
  injectionRef: string;
}
export interface SealedBinding {
  documentId: string;
  requestHash: string;
  recipientKey: string;
}
export interface SealedContinuation extends SealedBinding {
  token: string;
}
export interface SealedCapturedRequest extends SealedBinding {
  url: string;
  body: string;
}
/** Pure wire description. It receives no transport, key material or lifecycle callbacks. */
export interface SealedExchangeProtocol {
  readonly profileId: string;
  readonly keyEnvironments: Readonly<Record<string, ProcessorEnvironment>>;
  readonly keySiblings: Readonly<Record<string, string>>;
  readonly keyPath: string;
  readonly tokenPath: string;
  readonly encodePlaceholder: (value: {
    number: string;
    cvc: string;
  }) => string;
  readonly encodeToken: (token: string) => string;
}

export function sealedEndpoint(
  protocol: SealedExchangeProtocol,
  raw: string,
  kind: "key" | "token",
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("bolt_destination");
  }
  if (
    url.protocol !== "https:" ||
    !Object.prototype.hasOwnProperty.call(protocol.keySiblings, url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== (kind === "key" ? protocol.keyPath : protocol.tokenPath)
  )
    throw new Error("bolt_destination");
  return url;
}

function bytes(value: unknown, length?: number): Buffer {
  if (typeof value !== "string" || value.length > 8192)
    throw new Error("bolt_encoding");
  const decoded = Buffer.from(value, "base64");
  if (
    decoded.toString("base64") !== value ||
    (length !== undefined && decoded.length !== length)
  )
    throw new Error("bolt_encoding");
  return decoded;
}
function documentId(scope: SealedDocument): string {
  if (
    [scope.sessionId, scope.frameId, scope.loaderId, scope.injectionRef].some(
      (value) => typeof value !== "string" || !value || value.length > 256,
    )
  )
    throw new Error("bolt_document");
  return createHash("sha256")
    .update(
      JSON.stringify([
        scope.sessionId,
        scope.frameId,
        scope.loaderId,
        scope.injectionRef,
      ]),
    )
    .digest("hex");
}

/** The interceptor must retire this instance on navigation, detach, or purchase cancellation. */
export class SealedDocumentSession {
  private readonly id: string;
  private readonly secret: Uint8Array;
  private readonly publicKey: Uint8Array;
  private readonly expiresAt: number;
  private readonly expiryTimer: ReturnType<typeof setTimeout>;
  private state: "new" | "prepared" | "key" | "captured" | "closed" = "new";
  private origin?: string;
  private recipientKey?: string;
  private captured?: {
    binding: SealedCapturedRequest;
    sender: Buffer;
    nonce: Buffer;
  };

  constructor(
    private readonly scope: SealedDocument,
    private readonly protocol: SealedExchangeProtocol,
    private readonly now = Date.now,
  ) {
    this.protocol = Object.freeze({
      ...protocol,
      keySiblings: Object.freeze({ ...protocol.keySiblings }),
    });
    if (
      !protocol.profileId ||
      !protocol.keyPath.startsWith("/") ||
      !protocol.tokenPath.startsWith("/")
    )
      throw new Error("bolt_destination");
    this.scope = { ...scope };
    this.id = documentId(scope);
    const pair = nacl.box.keyPair();
    this.secret = pair.secretKey;
    this.publicKey = pair.publicKey;
    this.expiresAt = now() + 120_000;
    this.expiryTimer = setTimeout(() => this.close(), 120_000);
    this.expiryTimer.unref();
  }

  get remainingMs(): number {
    return this.state === "closed"
      ? 0
      : Math.max(0, this.expiresAt - this.now());
  }

  documentEvent(
    method: string,
    sessionId: string,
    frameId?: string,
    loaderId?: string,
  ): void {
    if (sessionId !== this.scope.sessionId) return;
    if (
      method === "Target.detachedFromTarget" ||
      method === "Runtime.executionContextsCleared" ||
      (frameId === this.scope.frameId &&
        (method === "Page.frameDetached" ||
          (method === "Page.frameNavigated" &&
            loaderId !== this.scope.loaderId)))
    )
      this.close();
  }

  private check(scope: SealedDocument): void {
    if (
      this.state === "closed" ||
      this.now() >= this.expiresAt ||
      documentId(scope) !== this.id
    ) {
      this.close();
      throw new Error("bolt_document");
    }
  }

  keyResponse(
    scope: SealedDocument,
    response: { url: string; status: number; body: string },
    sibling: { url: string; status: number; body: string },
  ): string {
    this.check(scope);
    try {
      const endpoint = sealedEndpoint(this.protocol, response.url, "key");
      const siblingUrl = sealedEndpoint(this.protocol, sibling.url, "key");
      if (
        response.status !== 200 ||
        sibling.status !== 200 ||
        siblingUrl.hostname !== this.protocol.keySiblings[endpoint.hostname]
      )
        throw new Error("bolt_key");
      const key = response.body.trim();
      const siblingKey = sibling.body.trim();
      bytes(key, 32);
      bytes(siblingKey, 32);
      if (
        key !== siblingKey ||
        (this.origin && this.origin !== endpoint.origin) ||
        (this.recipientKey && this.recipientKey !== key) ||
        this.state === "captured"
      ) {
        this.close();
        throw new Error("bolt_key");
      }
      this.origin = endpoint.origin;
      this.recipientKey = key;
      if (this.state === "new") this.state = "prepared";
      return Buffer.from(this.publicKey).toString("base64");
    } catch {
      this.close();
      throw new Error("bolt_key");
    }
  }

  keyFulfilled(scope: SealedDocument, publicKey: string): void {
    this.check(scope);
    if (
      !["prepared", "key", "captured"].includes(this.state) ||
      publicKey !== Buffer.from(this.publicKey).toString("base64")
    ) {
      this.close();
      throw new Error("bolt_key");
    }
    if (this.state === "prepared") this.state = "key";
  }

  capture(
    scope: SealedDocument,
    url: string,
    body: string,
    placeholder: { number: string; cvc: string },
  ): SealedCapturedRequest {
    this.check(scope);
    const endpoint = sealedEndpoint(this.protocol, url, "token");
    if (
      endpoint.origin !== this.origin ||
      !this.recipientKey ||
      (this.state !== "key" && this.state !== "captured") ||
      body.length > 8192
    )
      throw new Error("bolt_unobserved_key");
    const requestHash = createHash("sha256")
      .update(`POST\0${endpoint.href}\0${body}`)
      .digest("hex");
    if (this.captured) {
      if (this.captured.binding.requestHash !== requestHash)
        throw new Error("bolt_duplicate");
      return { ...this.captured.binding };
    }
    if (
      !/^\d{13,19}$/.test(placeholder.number) ||
      !/^\d{3,4}$/.test(placeholder.cvc)
    )
      throw new Error("bolt_placeholder");
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error("bolt_request");
    }
    if (
      !parsed ||
      Object.keys(parsed).sort().join() !== "nonce,payload,public_key"
    )
      throw new Error("bolt_request");
    const nonce = bytes(parsed.nonce, 24);
    const sender = bytes(parsed.public_key, 32);
    const payload = bytes(parsed.payload);
    const clear = this.protocol.encodePlaceholder(placeholder);
    if (typeof clear !== "string" || Buffer.byteLength(clear) > 8192)
      throw new Error("bolt_placeholder");
    // Re-encryption compares only the held placeholder; arbitrary page ciphertext is never opened.
    const expected = Buffer.from(
      nacl.box(Buffer.from(clear), nonce, sender, this.secret),
    );
    if (
      payload.length !== expected.length ||
      !timingSafeEqual(payload, expected)
    )
      throw new Error("bolt_placeholder");
    const binding = {
      documentId: this.id,
      requestHash,
      recipientKey: this.recipientKey,
      url: endpoint.href,
      body,
    };
    this.captured = { binding, sender, nonce };
    this.state = "captured";
    return { ...binding };
  }

  /** Only the authenticated relay receives this stand-in key; it never encrypted a real card. */
  relayEnvelope(scope: SealedDocument): string {
    this.check(scope);
    if (this.state !== "captured" || !this.captured)
      throw new Error("bolt_request");
    return JSON.stringify({
      version: 1,
      document: {
        sessionId: scope.sessionId,
        frameId: scope.frameId,
        loaderId: scope.loaderId,
        injectionRef: scope.injectionRef,
      },
      sealedBody: this.captured.binding.body,
      requestHash: this.captured.binding.requestHash,
      recipientKey: this.captured.binding.recipientKey,
      standInSecret: Buffer.from(this.secret).toString("base64"),
    });
  }

  continue(scope: SealedDocument, answer: SealedContinuation): string {
    this.check(scope);
    const capture = this.captured;
    if (
      !capture ||
      this.state !== "captured" ||
      answer.documentId !== this.id ||
      answer.requestHash !== capture.binding.requestHash ||
      answer.recipientKey !== this.recipientKey ||
      typeof answer.token !== "string" ||
      !/^[A-Za-z0-9_-]{1,2048}$/.test(answer.token)
    ) {
      this.close();
      throw new Error("bolt_continuation");
    }
    const clear = this.protocol.encodeToken(answer.token);
    if (typeof clear !== "string" || Buffer.byteLength(clear) > 8192)
      throw new Error("bolt_continuation");
    const nonce = nacl.randomBytes(24);
    const payload = nacl.box(
      Buffer.from(clear),
      nonce,
      capture.sender,
      this.secret,
    );
    this.close();
    return JSON.stringify({
      payload: Buffer.from(payload).toString("base64"),
      nonce: Buffer.from(nonce).toString("base64"),
    });
  }

  close(): void {
    clearTimeout(this.expiryTimer);
    this.secret.fill(0);
    this.captured = undefined;
    this.state = "closed";
  }
}
