import {
  SealedDocumentSession,
  sealedEndpoint,
  type SealedDocument,
  type SealedExchangeProtocol,
} from "./sealed-exchange.js";
import type { CdpConnection, CdpEvent } from "./cdp.js";
import { isRecord } from "./guards.js";

function endpoint(
  protocol: SealedExchangeProtocol,
  url: string,
  kind: "key" | "token",
): URL | undefined {
  try {
    return sealedEndpoint(protocol, url, kind);
  } catch {
    return undefined;
  }
}
function frame(tree: unknown, id: string): Record<string, unknown> | undefined {
  if (!isRecord(tree)) return;
  if (isRecord(tree.frame) && tree.frame.id === id) return tree.frame;
  if (Array.isArray(tree.childFrames)) {
    for (const child of tree.childFrames) {
      const found = frame(child, id);
      if (found) return found;
    }
  }
}

interface ActiveDocument {
  scope: SealedDocument;
  session: SealedDocumentSession;
  active: number;
  substituted: boolean;
  continuation?: { answer: string; body: string; expiresAt: number };
}

export class SealedExchangeRuntime {
  private readonly documents = new Map<string, ActiveDocument>();
  private readonly keys = new Map<string, ActiveDocument>();
  private closed = false;
  constructor(
    private readonly connection: Pick<CdpConnection, "send">,
    private readonly protocol: SealedExchangeProtocol,
    private readonly placeholder: {
      number: string;
      injectionRef: string;
      cvc: string;
    },
    private readonly relayTimeoutMs = 55_000,
  ) {
    this.protocol = Object.freeze({
      ...protocol,
      keySiblings: Object.freeze({ ...protocol.keySiblings }),
    });
    this.placeholder = { ...placeholder };
  }

  token(url: string): boolean {
    return !!endpoint(this.protocol, url, "token");
  }
  key(url: string): boolean {
    return !!endpoint(this.protocol, url, "key");
  }

  event(event: CdpEvent): void {
    const sessionId =
      event.method === "Target.detachedFromTarget"
        ? event.params.sessionId
        : event.sessionId;
    const navigated = isRecord(event.params.frame)
      ? event.params.frame
      : undefined;
    const frameId = navigated?.id ?? event.params.frameId;
    const retired = (scope: SealedDocument) =>
      sessionId === scope.sessionId &&
      (event.method === "Target.detachedFromTarget" ||
        event.method === "Runtime.executionContextsCleared" ||
        ((event.method === "Page.frameNavigated" ||
          event.method === "Page.frameDetached") &&
          frameId === scope.frameId));
    for (const [id, document] of this.documents) {
      if (retired(document.scope)) {
        document.continuation = undefined;
        document.session.close();
        this.documents.delete(id);
      }
    }
    for (const [id, pending] of this.keys) {
      if (retired(pending.scope)) {
        pending.session.close();
        this.keys.delete(id);
      }
    }
  }

  private async scope(
    sessionId: string,
    frameId: string,
  ): Promise<SealedDocument> {
    const result = await this.connection.send(
      "Page.getFrameTree",
      {},
      sessionId,
    );
    const current = isRecord(result)
      ? frame(result.frameTree, frameId)
      : undefined;
    if (
      this.closed ||
      !current ||
      typeof current.loaderId !== "string" ||
      !current.loaderId
    )
      throw new Error("bolt_document");
    return {
      sessionId,
      frameId,
      loaderId: current.loaderId,
      injectionRef: this.placeholder.injectionRef,
    };
  }

  async keyPause(event: CdpEvent): Promise<void> {
    const {
      requestId,
      frameId,
      request,
      responseStatusCode,
      responseErrorReason,
    } = event.params;
    const responseStage =
      responseStatusCode !== undefined || responseErrorReason !== undefined;
    const sessionId = event.sessionId;
    if (!sessionId || typeof requestId !== "string" || !isRecord(request))
      return;
    const id = `${sessionId}\0${requestId}`;
    let document = this.keys.get(id);
    try {
      const url = sealedEndpoint(this.protocol, String(request.url), "key");
      if (
        this.closed ||
        request.method !== "GET" ||
        typeof frameId !== "string"
      )
        throw new Error("bolt_key");
      if (!responseStage) {
        if (this.keys.size >= 64 || this.documents.size >= 256)
          throw new Error("bolt_capacity");
        const scope = await this.scope(sessionId, frameId);
        const documentKey = `${sessionId}\0${frameId}`;
        document = this.documents.get(documentKey);
        if (document && document.active > 0) {
          document = undefined;
          throw new Error("bolt_in_progress");
        }
        if (
          document &&
          (document.scope.loaderId !== scope.loaderId ||
            document.session.remainingMs <= this.relayTimeoutMs + 1000)
        ) {
          document.session.close();
          document = undefined;
        }
        document ??= {
          scope,
          session: new SealedDocumentSession(scope, this.protocol),
          active: 0,
          substituted: false,
        };
        this.documents.set(documentKey, document);
        this.keys.set(id, document);
        await this.connection.send(
          "Fetch.continueRequest",
          { requestId, interceptResponse: true },
          sessionId,
        );
        return;
      }
      if (
        !document ||
        responseErrorReason !== undefined ||
        responseStatusCode !== 200
      )
        throw new Error("bolt_key");
      const scope = await this.scope(sessionId, frameId);
      const raw = await this.connection.send(
        "Fetch.getResponseBody",
        { requestId },
        sessionId,
      );
      if (
        !isRecord(raw) ||
        typeof raw.body !== "string" ||
        raw.body.length > 256
      )
        throw new Error("bolt_key");
      const body = raw.base64Encoded
        ? Buffer.from(raw.body, "base64").toString("utf8")
        : raw.body;
      const siblingUrl = `https://${this.protocol.keySiblings[url.hostname]}${this.protocol.keyPath}`;
      // A sibling must itself be an exact declared key endpoint before any I/O.
      sealedEndpoint(this.protocol, siblingUrl, "key");
      const sibling = await fetch(siblingUrl, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (sibling.status !== 200 || !sibling.body) throw new Error("bolt_key");
      const reader = sibling.body.getReader();
      let siblingBody = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          siblingBody += Buffer.from(value).toString("utf8");
          if (siblingBody.length > 64) throw new Error("bolt_key");
        }
      } finally {
        await reader.cancel();
      }
      if (
        this.closed ||
        this.documents.get(`${sessionId}\0${frameId}`) !== document ||
        document.active > 0
      )
        throw new Error("bolt_in_progress");
      const substitute = document.session.keyResponse(
        scope,
        { url: url.href, status: 200, body },
        { url: siblingUrl, status: 200, body: siblingBody },
      );
      // A missing acknowledgement does not prove Chrome failed to install this key.
      document.substituted = true;
      await this.connection.send(
        "Fetch.fulfillRequest",
        {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "content-type", value: "text/plain" },
            { name: "access-control-allow-origin", value: "*" },
            { name: "cache-control", value: "no-store" },
          ],
          body: Buffer.from(substitute).toString("base64"),
        },
        sessionId,
      );
      document.session.keyFulfilled(scope, substitute);
    } catch {
      this.keys.delete(id);
      if (document && document.active === 0) document.session.close();
      await this.connection
        .send(
          "Fetch.failRequest",
          { requestId, errorReason: "Aborted" },
          sessionId,
        )
        .catch(() => {});
    } finally {
      if (responseStage) this.keys.delete(id);
    }
  }

  ownsSubstitutedKey(sessionId: string, frameId: string): boolean {
    return this.documents.get(`${sessionId}\0${frameId}`)?.substituted === true;
  }

  async capture(
    sessionId: string,
    frameId: string | undefined,
    url: string,
    body: string,
  ) {
    sealedEndpoint(this.protocol, url, "token");
    if (!frameId) throw new Error("bolt_document");
    const scope = await this.scope(sessionId, frameId);
    const document = this.documents.get(`${sessionId}\0${frameId}`);
    if (!document) throw new Error("bolt_document");
    if (document.session.remainingMs <= this.relayTimeoutMs + 1000)
      throw new Error("bolt_expiring");
    document.session.capture(scope, url, body, {
      number: this.placeholder.number,
      cvc: this.placeholder.cvc,
    });
    const envelope = document.session.relayEnvelope(scope);
    document.active++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        if (--document.active === 0) {
          document.continuation = undefined;
          document.session.close();
        }
      },
      body: envelope,
      continue: (answer: string) => {
        if (typeof answer !== "string" || Buffer.byteLength(answer) > 8192)
          throw new Error("bolt_continuation");
        if (
          released ||
          this.closed ||
          this.documents.get(`${sessionId}\0${frameId}`) !== document
        )
          throw new Error("bolt_document");
        if (document.continuation) {
          if (
            document.continuation.answer !== answer ||
            Date.now() >= document.continuation.expiresAt
          )
            throw new Error("bolt_continuation");
          return document.continuation.body;
        }
        const expiresAt = Date.now() + document.session.remainingMs;
        const body = document.session.continue(scope, JSON.parse(answer));
        document.continuation = { answer, body, expiresAt };
        return body;
      },
    };
  }

  close(): void {
    this.closed = true;
    for (const document of this.documents.values()) {
      document.continuation = undefined;
      document.session.close();
    }
    this.documents.clear();
    this.keys.clear();
  }
}

/** Check all registered descriptors; an ambiguous key route is never first-match wins. */
export function selectSealedExchange(
  url: string,
  protocols: readonly SealedExchangeProtocol[],
):
  | { kind: "none" }
  | { kind: "refused" }
  | { kind: "matched"; protocol: SealedExchangeProtocol } {
  let selected: SealedExchangeProtocol | undefined;
  for (const protocol of protocols) {
    if (!endpoint(protocol, url, "key")) continue;
    if (selected || !protocol.profileId) return { kind: "refused" };
    selected = protocol;
  }
  return selected ? { kind: "matched", protocol: selected } : { kind: "none" };
}
