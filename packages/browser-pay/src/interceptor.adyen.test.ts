import { adyenBodies, hmBody } from "../test/adyen-bodies";
import { createHash } from "node:crypto";

import { ADYEN_BLOB_BINDING, ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { CdpConnection } from "./cdp";
import type {
  AdyenResultRequest,
  AdyenResultResponse,
  RelayRequest,
  RelayResponse,
} from "./contract";
import type { HeldPlaceholder } from "./detect";
import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import type { PayLogger } from "./logger";
import type { PaymentRelay } from "./relay";
import {
  NO_REPLY,
  startCdpStub,
  waitFor,
  type CdpCommand,
  type CdpStub,
} from "../test/cdp-stub";

const HELD: HeldPlaceholder = {
  number: "4242424242424242",
  injectionRef: "inj_adyen",
};
const PAGE_ORIGIN = "https://shop.example";
const CLIENT_KEY = "test_FRAMEKEY123";
const ADYEN_TEST = "https://checkoutshopper-test.adyen.com/checkoutshopper";
const frameUrl = (key: string, field = "encryptedCardNumber") =>
  `https://checkoutshopper-test.adyen.com/checkoutshopper/securedfields/${key}/6.4.1/securedFields.html?type=card&d=${field}`;

/** What the page's secured fields encrypted: the placeholder card. */
const PLACEHOLDER_BLOBS = {
  encryptedCardNumber:
    "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PLACEHOLDER_NUMBER_BLOB.aXY.Y2lwaGVy.dGFn",
  encryptedExpiryMonth:
    "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PLACEHOLDER_MONTH_BLOB.aXY.Y2lwaGVy.dGFn",
  encryptedExpiryYear:
    "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PLACEHOLDER_YEAR_BLOB.aXY.Y2lwaGVy.dGFn",
  encryptedSecurityCode:
    "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PLACEHOLDER_CVC_BLOB.aXY.Y2lwaGVy.dGFn",
};
type BlobField = keyof typeof PLACEHOLDER_BLOBS;

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const HASHES = Object.fromEntries(
  Object.entries(PLACEHOLDER_BLOBS).map(([field, blob]) => [
    field,
    sha256(blob),
  ]),
) as Record<BlobField, string>;

const ADVANCED = {
  url: "https://shop.example/api/payments",
  body: {
    amount: { currency: "EUR", value: 1000 },
    reference: "order-1",
    paymentMethod: {
      type: "scheme",
      holderName: "J. Smith",
      ...PLACEHOLDER_BLOBS,
      checkoutAttemptId: "attempt-1",
    },
    browserInfo: { userAgent: "agent" },
  },
};
const SESSIONS = {
  url: `https://checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/CS123/payments?clientKey=${CLIENT_KEY}`,
  body: {
    sessionData: "Ab02b4c0!session",
    paymentMethod: { type: "scheme", ...PLACEHOLDER_BLOBS },
    origin: PAGE_ORIGIN,
  },
};

const AUTHORISED: RelayResponse = {
  outcome: "relayed",
  response: {
    status: 200,
    headers: { "content-type": "application/json" },
    setCookies: ["adyen_session=s1; Path=/; HttpOnly"],
    body: JSON.stringify({ resultCode: "Authorised", pspReference: "PSP1" }),
  },
};

interface Harness {
  stub: CdpStub;
  events: InterceptorEvent[];
  warnings: string[];
  relayCalls: RelayRequest[];
  resultCalls: AdyenResultRequest[];
  detach(): Promise<void>;
}

async function arm(options: {
  frames?: { sessionId: string; url: string }[];
  recoveredFrames?: { sessionId: string; url: string; pageSessionId: string }[];
  /** URLs of in-process iframes the page had loaded before the attach. */
  loadedFrames?: string[];
  existingPages?: number;
  attachAnnouncement?: "before-reply" | "after-reply";
  evaluate?: (command: CdpCommand) => unknown;
  answer?: (request: RelayRequest) => Promise<RelayResponse>;
  profileId?: string;
  attemptTimeoutMs?: number;
  /** Answer bodies the browser read for requests paused at the Response stage. */
  responseBodies?: Record<string, string>;
  /** `null` gives a relay without `adyenResult`. */
  adyenResult?: PaymentRelay["adyenResult"] | null;
  logger?: PayLogger;
  /** Blobs the page's secured fields posted; all four unless given. */
  observed?: Partial<Record<BlobField, string>>;
  /** Paused requests whose `Fetch.fulfillRequest` the browser rejects. */
  unfulfillable?: string[];
  /** Paused requests whose `Fetch.fulfillRequest` the browser never acknowledges. */
  unacknowledged?: string[];
}): Promise<Harness> {
  const announced = new Set<string>();
  const announceFrame = (frame: { sessionId: string; url: string }) => {
    announced.add(frame.sessionId);
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: frame.sessionId,
        waitingForDebugger: false,
        targetInfo: {
          targetId: `target-${frame.sessionId}`,
          type: "iframe",
          url: frame.url,
        },
      },
    });
  };
  const stub = await startCdpStub((command) => {
    if (
      command.method === "Target.setAutoAttach" &&
      options.attachAnnouncement === "after-reply"
    ) {
      const frame = options.recoveredFrames?.find(
        (frame) => frame.sessionId === command.sessionId,
      );
      if (frame && !announced.has(frame.sessionId)) announceFrame(frame);
    }
    if (command.method === "Target.getTargets" && options.recoveredFrames) {
      for (let index = 1; index <= (options.existingPages ?? 1); index++) {
        stub.emit({
          method: "Target.attachedToTarget",
          params: {
            sessionId: `page-${index}`,
            waitingForDebugger: true,
            targetInfo: {
              targetId: `target-page-${index}`,
              type: "page",
              url: `${PAGE_ORIGIN}/checkout`,
            },
          },
        });
      }
      return {
        targetInfos: options.recoveredFrames.map((frame) => ({
          targetId: `target-${frame.sessionId}`,
          type: "iframe",
          url: frame.url,
        })),
      };
    }
    if (command.method === "Target.attachToTarget" && options.recoveredFrames) {
      const frame = options.recoveredFrames.find(
        (frame) => `target-${frame.sessionId}` === command.params.targetId,
      );
      if (frame && options.attachAnnouncement === "before-reply") {
        announceFrame(frame);
      }
      return frame ? { sessionId: frame.sessionId } : undefined;
    }
    if (command.method === "Page.getFrameTree" && options.loadedFrames) {
      return {
        frameTree: {
          frame: { id: "target-page", url: `${PAGE_ORIGIN}/checkout` },
          childFrames: [
            {
              frame: { id: "wrapper", url: "about:blank" },
              childFrames: options.loadedFrames.map((url, index) => ({
                frame: { id: `loaded-${index}`, url },
              })),
            },
          ],
        },
      };
    }
    if (command.method === "Page.getFrameTree" && options.recoveredFrames) {
      return {
        frameTree: {
          frame: { id: `root-${command.sessionId}` },
          childFrames: [
            {
              frame: { id: `nested-${command.sessionId}` },
              childFrames: options.recoveredFrames
                .filter((frame) => frame.pageSessionId === command.sessionId)
                .map((frame) => ({
                  frame: { id: `target-${frame.sessionId}` },
                })),
            },
          ],
        },
      };
    }
    if (
      command.method === "Fetch.fulfillRequest" &&
      options.unfulfillable?.includes(command.params.requestId as string)
    ) {
      throw new Error("Invalid InterceptionId.");
    }
    if (
      command.method === "Fetch.fulfillRequest" &&
      options.unacknowledged?.includes(command.params.requestId as string)
    ) {
      return NO_REPLY;
    }
    if (command.method === "Fetch.getResponseBody") {
      const body =
        options.responseBodies?.[command.params.requestId as string] ?? "";
      return { body, base64Encoded: false };
    }
    if (command.method !== "Runtime.evaluate") return undefined;
    if (options.evaluate) return options.evaluate(command);
    if (
      command.params.expression === "location.origin" ||
      (options.recoveredFrames &&
        command.params.expression ===
          "location.ancestorOrigins[location.ancestorOrigins.length - 1]")
    ) {
      return { result: { type: "string", value: PAGE_ORIGIN } };
    }
    return undefined;
  });
  const events: InterceptorEvent[] = [];
  const warnings: string[] = [];
  const relayCalls: RelayRequest[] = [];
  const resultCalls: AdyenResultRequest[] = [];
  const answer = options.answer ?? (async () => AUTHORISED);
  const relay: PaymentRelay = {
    async relay(request) {
      relayCalls.push(request);
      return answer(request);
    },
  };
  if (options.adyenResult !== null) {
    const report: NonNullable<PaymentRelay["adyenResult"]> =
      options.adyenResult ??
      (async (request: AdyenResultRequest) => ({
        outcome: "completed" as const,
        resultCode: request.resultCode,
      }));
    relay.adyenResult = async (request, call) => {
      resultCalls.push(request);
      return report(request, call);
    };
  }
  const logger: PayLogger = options.logger ?? {
    warn(message, fields) {
      warnings.push(JSON.stringify({ message, fields }));
    },
  };
  const handle = await attachInterceptor(stub.url, {
    relay,
    placeholder: HELD,
    logger,
    attemptTimeoutMs: options.attemptTimeoutMs,
    ...(options.profileId ? { profileId: options.profileId } : {}),
  });
  handle.on((event) => events.push(event));
  const harness: Harness = {
    stub,
    events,
    warnings,
    relayCalls,
    resultCalls,
    detach: () => handle.detach(),
  };
  if (!options.recoveredFrames) {
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "page-1",
        waitingForDebugger: !options.loadedFrames,
        targetInfo: {
          targetId: "target-page",
          type: "page",
          url: `${PAGE_ORIGIN}/checkout`,
        },
      },
    });
  }
  for (const frame of options.frames ?? []) {
    stub.emit({
      method: "Target.attachedToTarget",
      sessionId: "page-1",
      params: {
        sessionId: frame.sessionId,
        waitingForDebugger: true,
        targetInfo: {
          targetId: `target-${frame.sessionId}`,
          type: "iframe",
          url: frame.url,
        },
      },
    });
  }
  const sessions =
    (options.existingPages ?? 1) +
    (options.frames?.length ?? 0) +
    (options.recoveredFrames?.length ?? 0);
  await waitFor(
    () => count(stub.commands, "Fetch.enable") === sessions,
    "Fetch.enable on every session",
  );
  if (options.loadedFrames) {
    // Sent only after the frame tree's reply was read.
    await waitFor(
      () => count(stub.commands, "Page.addScriptToEvaluateOnNewDocument") === 1,
      "loaded frames read",
    );
  }
  observe(stub, options.observed ?? PLACEHOLDER_BLOBS);
  return harness;
}

/** What the watch script reports for each secured-fields encryption message. */
function observe(
  stub: CdpStub,
  blobs: Partial<Record<BlobField, string>>,
  sessionId = "page-1",
  name = ADYEN_BLOB_BINDING,
  world = ADYEN_WATCH_WORLD,
): void {
  stub.emit({
    method: "Runtime.executionContextCreated",
    sessionId,
    params: { context: { id: 1, name: world, auxData: { isDefault: false } } },
  });
  for (const [field, blob] of Object.entries(blobs)) {
    stub.emit({
      method: "Runtime.bindingCalled",
      sessionId,
      params: {
        name,
        payload: JSON.stringify({ field, blob }),
        executionContextId: 1,
      },
    });
  }
}

function count(commands: CdpCommand[], method: string): number {
  return commands.filter((command) => command.method === method).length;
}

function pause(
  stub: CdpStub,
  requestId: string,
  request: {
    url: string;
    body?: unknown;
    rawBody?: string;
    method?: string;
    headers?: Record<string, string>;
  },
  sessionId = "page-1",
  redirectedRequestId?: string,
): void {
  stub.emit({
    method: "Fetch.requestPaused",
    sessionId,
    params: {
      requestId,
      ...(redirectedRequestId ? { redirectedRequestId } : {}),
      request: {
        url: request.url,
        method: request.method ?? "POST",
        headers: { "content-type": "application/json", ...request.headers },
        ...(request.rawBody !== undefined || request.body !== undefined
          ? {
              postData: request.rawBody ?? JSON.stringify(request.body),
              hasPostData: true,
            }
          : {}),
      },
    },
  });
}

function settledWith(stub: CdpStub, requestId: string): CdpCommand | undefined {
  return stub.commands.find(
    (command) =>
      (command.method === "Fetch.continueRequest" ||
        command.method === "Fetch.fulfillRequest" ||
        command.method === "Fetch.failRequest") &&
      command.params.requestId === requestId,
  );
}

async function settle(stub: CdpStub, requestId: string): Promise<CdpCommand> {
  await waitFor(
    () => settledWith(stub, requestId) !== undefined,
    `request ${requestId} settled`,
  );
  return settledWith(stub, requestId)!;
}

function failures(harness: Harness): InterceptorEvent[] {
  return harness.events.filter((event) => event.type === "failed");
}

/** A request's failure is emitted only after `Fetch.failRequest` replies. */
async function nextFailure(
  harness: Harness,
  failuresBefore: number,
): Promise<InterceptorEvent> {
  await waitFor(
    () => failures(harness).length === failuresBefore + 1,
    "failed event",
  );
  return failures(harness).at(-1)!;
}

/**
 * Waits until `pauses` requests read the page origin, the last await before
 * they join a relay flight, then until the SDK has handled those reads'
 * replies: a probe request paused after them on the same socket is continued
 * only once they were handled, and each join runs in the microtasks right
 * after its reply, before the probe's continue can reach the stub.
 */
async function joinedRelay(harness: Harness, pauses: number): Promise<void> {
  await waitFor(
    () =>
      harness.stub.commands.filter(
        (command) =>
          command.method === "Runtime.evaluate" &&
          command.params.expression === "location.origin",
      ).length === pauses,
    "pauses read the page origin",
  );
  pause(harness.stub, "join-probe", {
    url: `${PAGE_ORIGIN}/join-probe`,
    method: "GET",
  });
  expect((await settle(harness.stub, "join-probe")).params).toStrictEqual({
    requestId: "join-probe",
  });
}

const SECRETS = [
  CLIENT_KEY,
  "FRAMEKEY",
  "PLACEHOLDER_",
  "eyJ",
  "s1;",
  "shop_session",
  ...Object.values(HASHES),
];

function assertNothingSecret(harness: Harness): void {
  const text = JSON.stringify(harness.events) + harness.warnings.join("\n");
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

const KEY_FRAME = [{ sessionId: "frame-number", url: frameUrl(CLIENT_KEY) }];

describe("interceptor on Adyen secured-fields checkouts", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.detach();
    await harness?.stub.close();
    harness = undefined;
  });

  it.each(["location.origin", "location.origin + location.pathname"])(
    "validates observations arriving while %s is pending",
    async (expression) => {
      let release: (() => void) | undefined;
      harness = await arm({
        frames: KEY_FRAME,
        observed: {},
        evaluate: (command) =>
          command.params.expression === expression
            ? new Promise((resolve) => {
                release = () =>
                  resolve({ result: { type: "string", value: PAGE_ORIGIN } });
              })
            : { result: { type: "string", value: PAGE_ORIGIN } },
      });
      pause(harness.stub, "late-observations", ADVANCED);
      await waitFor(() => release !== undefined, "page read pending");
      observe(harness.stub, PLACEHOLDER_BLOBS, "frame-number");
      release!();
      expect((await settle(harness.stub, "late-observations")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls).toHaveLength(1);
      expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(
        HASHES,
      );

      const before = failures(harness).length;
      release = undefined;
      pause(harness.stub, "late-unobserved", {
        ...ADVANCED,
        rawBody: JSON.stringify(ADVANCED.body).replace(
          "PLACEHOLDER_NUMBER_BLOB",
          "UNOBSERVED_NUMBER_BLOB",
        ),
      });
      await waitFor(() => release !== undefined, "second page read pending");
      release!();
      expect((await settle(harness.stub, "late-unobserved")).method).toBe(
        "Fetch.failRequest",
      );
      expect(await nextFailure(harness, before)).toMatchObject({
        reason: "adyen_placeholder_unobserved",
      });
      expect(harness.relayCalls).toHaveLength(1);
    },
  );

  it.each(["before-reply", "after-reply"] as const)(
    "shares recovered iframe observations only with its page (%s)",
    async (attachAnnouncement) => {
      harness = await arm({
        existingPages: 2,
        recoveredFrames: [
          {
            sessionId: "frame-key",
            url: frameUrl(CLIENT_KEY),
            pageSessionId: "page-2",
          },
        ],
        attachAnnouncement,
        observed: {},
      });
      observe(harness.stub, PLACEHOLDER_BLOBS, "frame-key");
      pause(harness.stub, "own-page", ADVANCED, "page-2");
      expect((await settle(harness.stub, "own-page")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls).toHaveLength(1);
      expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(
        HASHES,
      );

      pause(harness.stub, "other-page", ADVANCED, "page-1");
      expect((await settle(harness.stub, "other-page")).method).toBe(
        "Fetch.failRequest",
      );
      expect(await nextFailure(harness, 0)).toMatchObject({
        reason: "adyen_placeholder_unobserved",
      });
      expect(harness.relayCalls).toHaveLength(1);
      for (const method of ["Fetch.enable", "Target.setAutoAttach"]) {
        expect(
          harness.stub.commands.filter(
            (command) =>
              command.method === method && command.sessionId === "frame-key",
          ),
        ).toHaveLength(1);
      }
      expect(count(harness.stub.commands, "Target.detachFromTarget")).toBe(0);
    },
  );

  it("relays H&M's same-origin proceed body with exactly four observed hashes", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const body = hmBody(PLACEHOLDER_BLOBS);
    pause(harness.stub, "hm", {
      url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed`,
      rawBody: body,
    });
    expect((await settle(harness.stub, "hm")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(1);
    expect(harness.relayCalls[0]).toMatchObject({
      profileId: "adyen-checkout",
      request: { body, url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed` },
      adyen: { placeholderBlobHashes: HASHES },
    });
    expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(HASHES);
  });

  it("refuses H&M's body with one unobserved ciphertext before asking relay", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "hm-unobserved", {
      url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed`,
      rawBody: hmBody({
        ...PLACEHOLDER_BLOBS,
        encryptedSecurityCode:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.other.aXY.Y2lwaGVy.dGFn",
      }),
    });
    expect((await settle(harness.stub, "hm-unobserved")).method).toBe(
      "Fetch.failRequest",
    );
    expect(await nextFailure(harness, 0)).toMatchObject({
      reason: "adyen_placeholder_unobserved",
    });
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("continues proceed without ciphertexts or recognized names despite prior observations", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "hm-no-match", {
      url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed`,
      rawBody: JSON.stringify({
        cartId: "synthetic-cart",
        opaque: "synthetic-opaque-payment",
      }),
    });
    expect((await settle(harness.stub, "hm-no-match")).method).toBe(
      "Fetch.continueRequest",
    );
    expect(harness.relayCalls).toHaveLength(0);
    expect(harness.events).toEqual([]);
  });

  it("refuses proceed when blobs were observed but every ciphertext differs", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "hm-stale", {
      url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed`,
      rawBody: hmBody(
        Object.fromEntries(
          Object.entries(PLACEHOLDER_BLOBS).map(([field, blob]) => [
            field,
            blob.replace("PLACEHOLDER", "UNOBSERVED"),
          ]),
        ),
      ),
    });
    expect((await settle(harness.stub, "hm-stale")).method).toBe(
      "Fetch.failRequest",
    );
    expect(await nextFailure(harness, 0)).toMatchObject({
      reason: "adyen_placeholder_unobserved",
    });
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("continues a body with an unobserved ciphertext when no blob was ever observed", async () => {
    harness = await arm({ frames: KEY_FRAME, observed: {} });
    pause(harness.stub, "hm-unwatched", {
      url: `${PAGE_ORIGIN}/en_us/v2/checkout/proceed`,
      rawBody: hmBody(PLACEHOLDER_BLOBS),
    });
    expect((await settle(harness.stub, "hm-unwatched")).method).toBe(
      "Fetch.continueRequest",
    );
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("continues Adyen's own bin lookup although its encryptedBin matches no observed blob", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "bin-lookup", {
      url: "https://checkoutshopper-test.adyen.com/checkoutshopper/v3/bin/binLookup",
      rawBody: JSON.stringify({
        encryptedBin: PLACEHOLDER_BLOBS.encryptedCardNumber.replace(
          "PLACEHOLDER",
          "BINLOOKUP",
        ),
      }),
    });
    expect((await settle(harness.stub, "bin-lookup")).method).toBe(
      "Fetch.continueRequest",
    );
    expect(harness.relayCalls).toHaveLength(0);
    expect(harness.events).toEqual([]);
  });

  it("keeps one tab's observed blobs from refusing another tab's ciphertext", async () => {
    harness = await arm({
      existingPages: 2,
      recoveredFrames: [
        {
          sessionId: "frame-key",
          url: frameUrl(CLIENT_KEY),
          pageSessionId: "page-1",
        },
        {
          sessionId: "frame-other",
          url: `${PAGE_ORIGIN}/other`,
          pageSessionId: "page-2",
        },
      ],
    });
    pause(
      harness.stub,
      "other-tab",
      {
        url: `${PAGE_ORIGIN}/api/session`,
        rawBody: JSON.stringify({
          token: PLACEHOLDER_BLOBS.encryptedCardNumber.replace(
            "PLACEHOLDER",
            "OTHERTAB",
          ),
        }),
      },
      "frame-other",
    );
    expect((await settle(harness.stub, "other-tab")).method).toBe(
      "Fetch.continueRequest",
    );
    expect(harness.relayCalls).toHaveLength(0);
    expect(harness.events).toEqual([]);
  });

  it("still refuses an unobserved ciphertext in the tab that observed blobs", async () => {
    harness = await arm({
      existingPages: 2,
      recoveredFrames: [
        {
          sessionId: "frame-key",
          url: frameUrl(CLIENT_KEY),
          pageSessionId: "page-1",
        },
        {
          sessionId: "frame-other",
          url: `${PAGE_ORIGIN}/other`,
          pageSessionId: "page-2",
        },
      ],
    });
    pause(
      harness.stub,
      "same-tab",
      {
        url: `${PAGE_ORIGIN}/api/session`,
        rawBody: JSON.stringify({
          token: PLACEHOLDER_BLOBS.encryptedCardNumber.replace(
            "PLACEHOLDER",
            "SAMETAB",
          ),
        }),
      },
      "frame-key",
    );
    expect((await settle(harness.stub, "same-tab")).method).toBe(
      "Fetch.failRequest",
    );
    expect(await nextFailure(harness, 0)).toMatchObject({
      reason: "adyen_placeholder_unobserved",
    });
  });

  it.each(adyenBodies(PLACEHOLDER_BLOBS))(
    "relays $name byte-for-byte with the four observed hashes and merchant headers",
    async ({ body, contentType }) => {
      harness = await arm({ frames: KEY_FRAME });
      pause(harness.stub, "format", {
        url: ADVANCED.url,
        rawBody: body,
        headers: {
          "content-type": contentType,
          Cookie: "synthetic=session",
          "x-csrf-token": "synthetic-csrf",
          "x-xsrf-token": "synthetic-xsrf",
          "csrf-token": "synthetic-token",
          "x-requested-with": "XMLHttpRequest",
          "content-length": String(Buffer.byteLength(body)),
        },
      });
      expect((await settle(harness.stub, "format")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls).toHaveLength(1);
      expect(harness.relayCalls[0].request.body).toBe(body);
      expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(
        HASHES,
      );
      expect(harness.relayCalls[0].request.headers).toMatchObject({
        "content-type": contentType,
        cookie: "synthetic=session",
        "x-csrf-token": "synthetic-csrf",
        "x-xsrf-token": "synthetic-xsrf",
        "csrf-token": "synthetic-token",
        "x-requested-with": "XMLHttpRequest",
      });
      expect(harness.relayCalls[0].request.headers).not.toHaveProperty(
        "content-length",
      );
    },
  );

  it.each(adyenBodies(PLACEHOLDER_BLOBS))(
    "refuses $name when the body lacks one observed blob",
    async ({ body, contentType }) => {
      harness = await arm({ frames: KEY_FRAME });
      pause(harness.stub, "missing", {
        url: ADVANCED.url,
        rawBody: body.replace(
          PLACEHOLDER_BLOBS.encryptedSecurityCode,
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.other.aXY.Y2lwaGVy.dGFn",
        ),
        headers: { "content-type": contentType },
      });
      expect((await settle(harness.stub, "missing")).method).toBe(
        "Fetch.failRequest",
      );
      expect(harness.relayCalls).toHaveLength(0);
      await waitFor(
        () => harness!.events.some((e) => e.type === "failed"),
        "refusal event",
      );
      expect(harness.events).toContainEqual(
        expect.objectContaining({
          type: "failed",
          reason: "adyen_placeholder_unobserved",
        }),
      );
    },
  );

  it.each(adyenBodies(PLACEHOLDER_BLOBS))(
    "refuses $name when one body blob was never observed",
    async ({ body, contentType }) => {
      const observed: Partial<Record<BlobField, string>> = {
        ...PLACEHOLDER_BLOBS,
      };
      delete observed.encryptedSecurityCode;
      harness = await arm({ frames: KEY_FRAME, observed });
      pause(harness.stub, "unobserved-format", {
        url: ADVANCED.url,
        rawBody: body,
        headers: { "content-type": contentType },
      });
      expect((await settle(harness.stub, "unobserved-format")).method).toBe(
        "Fetch.failRequest",
      );
      await waitFor(() => failures(harness!).length === 1, "unobserved blob");
      expect(failures(harness)[0]).toMatchObject({
        reason: "adyen_placeholder_unobserved",
      });
      expect(harness.relayCalls).toHaveLength(0);
    },
  );

  it("refuses an unobserved raw fifth JWE beside all four observed blobs", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "unknown-fifth", {
      ...ADVANCED,
      body: {
        ...ADVANCED.body,
        extra:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.UNKNOWN.aXY.Y2lwaGVy.dGFn",
      },
    });
    expect((await settle(harness.stub, "unknown-fifth")).method).toBe(
      "Fetch.failRequest",
    );
    await waitFor(
      () => failures(harness!).length === 1,
      "unobserved fifth blob",
    );
    expect(failures(harness)[0]).toMatchObject({
      reason: "adyen_placeholder_unobserved",
    });
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("forwards only Adyen headers for a form Pay to the sessions endpoint", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const { body, contentType } = adyenBodies(PLACEHOLDER_BLOBS).find(
      ({ name }) => name.startsWith("urlencoded"),
    )!;
    pause(harness.stub, "sessions-form", {
      url: SESSIONS.url,
      rawBody: body,
      headers: {
        Accept: "application/json",
        "content-type": contentType,
        Cookie: "shop_session=abc",
        "X-Csrf-Token": "t1",
        "x-requested-with": "XMLHttpRequest",
      },
    });
    expect((await settle(harness.stub, "sessions-form")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(1);
    expect(harness.relayCalls[0].request.body).toBe(body);
    expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(HASHES);
    expect({ ...harness.relayCalls[0].request.headers }).toStrictEqual({
      accept: "application/json",
      "content-type": contentType,
      origin: PAGE_ORIGIN,
    });
  });

  it("relays opaque fields by hashes observed through a nested iframe binding", async () => {
    harness = await arm({ frames: KEY_FRAME, observed: {} });
    observe(harness.stub, PLACEHOLDER_BLOBS, "frame-number");
    pause(harness.stub, "opaque", {
      url: ADVANCED.url,
      rawBody: Object.values(PLACEHOLDER_BLOBS).join("&"),
      headers: { "content-type": "text/plain" },
    });
    expect((await settle(harness.stub, "opaque")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls[0].adyen?.placeholderBlobHashes).toEqual(HASHES);
  });

  it("relays the merchant's /payments call verbatim with profile adyen-checkout and the frame's client key, and fulfils the page with the relay's answer", async () => {
    harness = await arm({
      frames: [
        ...KEY_FRAME,
        {
          sessionId: "frame-cvc",
          url: frameUrl(CLIENT_KEY, "encryptedSecurityCode"),
        },
      ],
    });
    pause(harness.stub, "req-advanced", {
      ...ADVANCED,
      headers: {
        Accept: "application/json",
        Origin: PAGE_ORIGIN,
        Cookie: "shop_session=abc",
        "X-Csrf-Token": "t1",
      },
    });
    const settled = await settle(harness.stub, "req-advanced");

    expect(harness.relayCalls).toHaveLength(1);
    const sent = harness.relayCalls[0]!;
    expect(sent).toStrictEqual({
      injectionRef: HELD.injectionRef,
      profileId: "adyen-checkout",
      adyen: { clientKey: CLIENT_KEY, placeholderBlobHashes: HASHES },
      pageOrigin: PAGE_ORIGIN,
      pageUrl: `${PAGE_ORIGIN}/checkout`,
      request: {
        method: "POST",
        url: ADVANCED.url,
        headers: expect.anything(),
        body: JSON.stringify(ADVANCED.body),
      },
      idempotencyKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    // The merchant's own endpoint gets the page's session cookie and CSRF
    // header, under the same rules as any relayed request.
    expect({ ...sent.request.headers }).toStrictEqual({
      accept: "application/json",
      "content-type": "application/json",
      origin: PAGE_ORIGIN,
      cookie: "shop_session=abc",
      "x-csrf-token": "t1",
    });

    expect(settled.sessionId).toBe("page-1");
    expect(settled.method).toBe("Fetch.fulfillRequest");
    expect(settled.params).toStrictEqual({
      requestId: "req-advanced",
      responseCode: 200,
      responseHeaders: [
        { name: "content-type", value: "application/json" },
        { name: "Set-Cookie", value: "adyen_session=s1; Path=/; HttpOnly" },
      ],
      body: Buffer.from(
        JSON.stringify({ resultCode: "Authorised", pspReference: "PSP1" }),
      ).toString("base64"),
    });
    expect(count(harness.stub.commands, "Fetch.continueRequest")).toBe(0);
    await waitFor(() => harness!.events.length === 2, "two events");
    expect(harness.events).toStrictEqual([
      { type: "paused", url: PAGE_ORIGIN, method: "POST", targetType: "page" },
      { type: "relayed", url: PAGE_ORIGIN, status: 200 },
    ]);
    assertNothingSecret(harness);
  });

  it("relays Adyen's /sessions/{id}/payments call, keeping the page's Origin", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-sessions", {
      ...SESSIONS,
      headers: { Origin: PAGE_ORIGIN },
    });
    const settled = await settle(harness.stub, "req-sessions");

    expect(settled.method).toBe("Fetch.fulfillRequest");
    const sent = harness.relayCalls[0]!;
    expect(sent.profileId).toBe("adyen-checkout");
    expect(sent.adyen).toStrictEqual({
      clientKey: CLIENT_KEY,
      placeholderBlobHashes: HASHES,
    });
    expect(sent.request.url).toBe(SESSIONS.url);
    expect(sent.request.body).toBe(JSON.stringify(SESSIONS.body));
    expect(sent.request.headers.origin).toBe(PAGE_ORIGIN);
    await waitFor(() => harness!.events.length === 2, "two events");
    expect(harness.events[1]).toStrictEqual({
      type: "relayed",
      url: "https://checkoutshopper-test.adyen.com",
      status: 200,
    });
    assertNothingSecret(harness);
  });

  it("never sends merchant cookies or CSRF headers to Adyen's sessions endpoint", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-sessions-cookie", {
      ...SESSIONS,
      headers: {
        Accept: "application/json",
        Origin: PAGE_ORIGIN,
        Cookie: "shop_session=abc",
        "X-Csrf-Token": "t1",
      },
    });
    await settle(harness.stub, "req-sessions-cookie");

    expect({ ...harness.relayCalls[0]!.request.headers }).toStrictEqual({
      accept: "application/json",
      "content-type": "application/json",
      origin: PAGE_ORIGIN,
    });
    assertNothingSecret(harness);
  });

  it.each(["application/json", "text/plain"])(
    "fails an unrelated collector locally without relaying (%s)",
    async (contentType) => {
      harness = await arm({ frames: KEY_FRAME });
      pause(harness.stub, "req-collector", {
        url: "https://collector.example/x",
        body: ADVANCED.body,
        headers: {
          "content-type": contentType,
          "sec-fetch-mode": "no-cors",
        },
      });
      const settled = await settle(harness.stub, "req-collector");

      expect(harness.relayCalls.length).toBe(0);
      expect(settled.method).toBe("Fetch.failRequest");
      expect(count(harness.stub.commands, "Fetch.continueRequest")).toBe(0);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toStrictEqual({
        type: "failed",
        url: "https://collector.example",
        reason: "destination_not_allowed",
      });
      assertNothingSecret(harness);
    },
  );

  it.each([
    ["https://shop.example.evil.example/api/payments", "POST"],
    [
      "https://checkoutshopper-test.adyen.com.evil.example/checkoutshopper/v1/sessions/CS123/payments",
      "POST",
    ],
    [
      "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/payments",
      "POST",
    ],
    [
      "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/CS123/payments/extra",
      "POST",
    ],
    [
      "http://checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/CS123/payments",
      "POST",
    ],
    [
      "https://checkoutshopper-live.adyen.com/checkoutshopper/v1/sessions/CS123/payments",
      "POST",
    ],
    [
      "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/CS123/payments#fragment",
      "POST",
    ],
    [
      "https://user@checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/CS123/payments",
      "POST",
    ],
    [
      "https://checkoutshopper-test.adyen.com:8443/checkoutshopper/v1/sessions/CS123/payments",
      "POST",
    ],
    [SESSIONS.url, "PUT"],
    [ADVANCED.url, "PUT"],
  ])(
    "fails a destination outside the checkout contract (%s, %s)",
    async (url, method) => {
      harness = await arm({ frames: KEY_FRAME });
      pause(harness.stub, "req-destination", { ...ADVANCED, url, method });
      const settled = await settle(harness.stub, "req-destination");

      expect(harness.relayCalls.length).toBe(0);
      expect(settled.method).toBe("Fetch.failRequest");
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toMatchObject({
        type: "failed",
        reason: "destination_not_allowed",
      });
      assertNothingSecret(harness);
    },
  );

  it("sends the page origin as Origin when the paused request carries none", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-no-origin", ADVANCED);
    await settle(harness.stub, "req-no-origin");

    expect(harness.relayCalls[0]?.request.headers.origin).toBe(PAGE_ORIGIN);
  });

  it("refuses 32 non-cookie headers when fallback Origin would exceed the limit", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const headers = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => [`x-merchant-${i}`, "value"]),
    );
    pause(harness.stub, "req-header-limit", { ...ADVANCED, headers });
    expect((await settle(harness.stub, "req-header-limit")).method).toBe(
      "Fetch.failRequest",
    );
    expect(harness.relayCalls).toHaveLength(0);
    await waitFor(() => harness!.events.length === 2, "failure event");
    expect(harness.events[1]).toMatchObject({
      type: "failed",
      reason: "headers_unrelayable",
    });
  });

  it("omits the optional cookie to fit fallback Origin within 32 headers", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const headers = {
      ...Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`x-merchant-${i}`, "value"]),
      ),
      Cookie: "shop_session=abc",
    };
    pause(harness.stub, "req-cookie-limit", { ...ADVANCED, headers });
    expect((await settle(harness.stub, "req-cookie-limit")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(1);
    const forwarded = harness.relayCalls[0].request.headers;
    expect(Object.keys(forwarded)).toHaveLength(32);
    expect(forwarded.origin).toBe(PAGE_ORIGIN);
    expect(forwarded).not.toHaveProperty("cookie");
    expect(forwarded["content-type"]).toBe("application/json");
    for (const [key, value] of Object.entries(headers)) {
      if (key !== "Cookie") expect(forwarded[key]).toBe(value);
    }
  });

  it("keeps 32 forwarded headers when Origin is already present", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const headers = {
      ...Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`x-merchant-${i}`, "value"]),
      ),
      Origin: PAGE_ORIGIN,
    };
    pause(harness.stub, "req-origin-limit", { ...ADVANCED, headers });
    expect((await settle(harness.stub, "req-origin-limit")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(Object.keys(harness.relayCalls[0].request.headers)).toHaveLength(32);
    expect(harness.relayCalls[0].request.headers.origin).toBe(PAGE_ORIGIN);
  });

  it("uses adyen-checkout even when the attach names another profile", async () => {
    harness = await arm({ frames: KEY_FRAME, profileId: "shopify-card-vault" });
    pause(harness.stub, "req-advanced", ADVANCED);
    await settle(harness.stub, "req-advanced");

    expect(harness.relayCalls[0]?.profileId).toBe("adyen-checkout");
  });

  it("hands the page Adyen's refusal, 3-D Secure action or error as the relay returned it", async () => {
    const challenge = JSON.stringify({
      resultCode: "ChallengeShopper",
      action: { type: "threeDS2", token: "tok" },
    });
    harness = await arm({
      frames: KEY_FRAME,
      answer: async () => ({
        outcome: "relayed",
        response: { status: 200, headers: {}, body: challenge },
      }),
    });
    pause(harness.stub, "req-3ds", ADVANCED);
    const settled = await settle(harness.stub, "req-3ds");

    expect(settled.method).toBe("Fetch.fulfillRequest");
    expect(
      Buffer.from(settled.params.body as string, "base64").toString("utf8"),
    ).toBe(challenge);
  });

  it.each([
    ["card_fields_invalid", false],
    ["destination_not_allowed", false],
    ["adyen_client_key_unknown", undefined],
  ] as const)(
    "fails the page request cleanly when the relay refuses (%s), never sending the placeholder's blobs on",
    async (reason, retryable) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: async () => ({
          outcome: "refused",
          reason,
          ...(retryable !== undefined ? { retryable } : {}),
        }),
      });
      pause(harness.stub, "req-refused", ADVANCED);
      const settled = await settle(harness.stub, "req-refused");

      expect(settled.method).toBe("Fetch.failRequest");
      expect(count(harness.stub.commands, "Fetch.continueRequest")).toBe(0);
      expect(harness.relayCalls).toHaveLength(1);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toStrictEqual({
        type: "refused",
        url: PAGE_ORIGIN,
        reason,
        ...(retryable !== undefined ? { retryable } : {}),
      });
      assertNothingSecret(harness);
    },
  );

  it("fails the page request when the relay outcome is unknown or the relay errors", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: async (request) => {
        if (request.request.url.endsWith("/unknown")) {
          return { outcome: "unknown" };
        }
        throw new Error(
          "connect ECONNREFUSED eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.PLACEHOLDER_NUMBER_BLOB.aXY.Y2lwaGVy.dGFn",
        );
      },
    });
    pause(harness.stub, "req-unknown", {
      ...ADVANCED,
      url: `${PAGE_ORIGIN}/api/payments/unknown`,
    });
    pause(harness.stub, "req-error", ADVANCED);
    for (const id of ["req-unknown", "req-error"]) {
      expect((await settle(harness.stub, id)).method).toBe("Fetch.failRequest");
    }
    expect(count(harness.stub.commands, "Fetch.continueRequest")).toBe(0);
    await waitFor(() => harness!.events.length === 4, "four events");
    expect(
      harness.events
        .filter((event) => event.type === "failed")
        .map((event) => event.type === "failed" && event.reason)
        .sort(),
    ).toStrictEqual(["network", "unknown"]);
    assertNothingSecret(harness);
  });

  it.each([
    ["a clientKeys path", { url: `${ADYEN_TEST}/v1/clientKeys/${CLIENT_KEY}` }],
    [
      "an x-client-key header",
      {
        url: `${ADYEN_TEST}/v3/analytics`,
        headers: { "X-Client-Key": CLIENT_KEY },
      },
    ],
  ])(
    "takes the key from Adyen's own request (%s) when no secured-field frame is a target",
    async (_label, request) => {
      harness = await arm({});
      pause(harness.stub, "req-key", { ...request, method: "GET" });
      await settle(harness.stub, "req-key");
      pause(harness.stub, "req-pay", ADVANCED);
      await settle(harness.stub, "req-pay");

      expect(harness.relayCalls[0]?.adyen).toStrictEqual({
        clientKey: CLIENT_KEY,
        placeholderBlobHashes: HASHES,
      });
      assertNothingSecret(harness);
    },
  );

  it("ignores keys from lookalike hosts, plain http, a wrong environment or a bad shape", async () => {
    harness = await arm({});
    const urls = [
      `https://checkoutshopper-test.adyen.com.evil.example/checkoutshopper/v1/clientKeys/${CLIENT_KEY}`,
      `http://checkoutshopper-test.adyen.com/checkoutshopper/v1/clientKeys/${CLIENT_KEY}`,
      `https://checkoutshopper-live-us.adyen.com.evil.example/checkoutshopper/v1/clientKeys/live_FRAMEKEY123`,
      `https://checkoutshopper-live-us.adyen.com/checkoutshopper/v1/clientKeys/${CLIENT_KEY}`,
      `https://checkoutanalytics-test.adyen.com/checkoutanalytics/v3/analytics?clientKey=${CLIENT_KEY}`,
      `${ADYEN_TEST}/v1/clientKeys/live_FRAMEKEY123`,
      `${ADYEN_TEST}/v1/clientKeys/test_frame-key`,
      `${PAGE_ORIGIN}/checkout?clientKey=${CLIENT_KEY}`,
    ];
    urls.forEach((url, i) =>
      pause(harness!.stub, `req-${i}`, { url, method: "GET" }),
    );
    for (const [i] of urls.entries()) await settle(harness.stub, `req-${i}`);
    pause(harness.stub, "req-pay", ADVANCED);
    const settled = await settle(harness.stub, "req-pay");

    expect(settled.method).toBe("Fetch.failRequest");
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("continues requests that are not Adyen payments untouched", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-analytics", {
      url: "https://checkoutshopper-test.adyen.com/checkoutshopper/v3/analytics",
      body: { info: [{ type: "rendered" }] },
    });
    pause(harness.stub, "req-other", {
      url: "https://shop.example/api/cart",
      body: { opaque: "eyJ.not-a-secured-field" },
    });
    pause(harness.stub, "req-form", {
      url: "https://shop.example/api/payments",
      body: "paymentMethod=scheme",
    });
    pause(harness.stub, "req-get", {
      url: "https://shop.example/api/payments",
      method: "GET",
    });
    for (const id of ["req-analytics", "req-other", "req-form", "req-get"]) {
      const settled = await settle(harness.stub, id);
      expect(settled.method).toBe("Fetch.continueRequest");
      expect(settled.params).toStrictEqual({ requestId: id });
    }
    expect(harness.relayCalls).toHaveLength(0);
    expect(harness.events).toStrictEqual([]);
  });

  it("refuses encrypted payments without any Adyen signal and warns once per attach", async () => {
    harness = await arm({});
    for (const id of ["req-unsupported", "req-retry"]) {
      const before = harness.events.length;
      pause(harness.stub, id, ADVANCED);
      expect((await settle(harness.stub, id)).method).toBe("Fetch.failRequest");
      // Receiving the CDP command precedes acknowledgement and the failure event.
      await waitFor(
        () => harness!.events.length === before + 2,
        "refusal reported",
      );
    }
    expect(harness.relayCalls).toHaveLength(0);
    await waitFor(() => harness!.events.length === 4, "four events");
    const outcome = [
      { type: "paused", url: PAGE_ORIGIN, method: "POST", targetType: "page" },
      {
        type: "failed",
        url: PAGE_ORIGIN,
        reason: "unsupported_encrypted_checkout",
      },
    ];
    expect(harness.events).toStrictEqual([...outcome, ...outcome]);
    expect(harness.warnings).toStrictEqual([
      JSON.stringify({
        message: "encrypted checkout has no supported PSP signal",
      }),
    ]);
    assertNothingSecret(harness);
  });

  describe.each(["throws", "rejects"] as const)(
    "when the warning logger %s",
    (mode) => {
      it.each([
        ["unsupported checkout", "unsupported_encrypted_checkout"],
        ["missing client key", "adyen_client_key"],
        ["ambiguous client key", "adyen_client_key"],
        ["missing placeholder blobs", "adyen_placeholder_unobserved"],
      ] as const)(
        "preserves refusal for %s without an unhandled rejection",
        async (scenario, reason) => {
          const unhandled: unknown[] = [];
          const onUnhandled = (error: unknown) => unhandled.push(error);
          process.on("unhandledRejection", onUnhandled);
          try {
            const warn = jest.fn(() => {
              const error = new Error("logger failure");
              if (mode === "rejects") return Promise.reject(error);
              throw error;
            });
            const frames =
              scenario === "missing placeholder blobs"
                ? KEY_FRAME
                : scenario === "ambiguous client key"
                  ? [
                      ...KEY_FRAME,
                      {
                        sessionId: "frame-other",
                        url: frameUrl("test_OTHERKEY789"),
                      },
                    ]
                  : scenario === "missing client key"
                    ? [{ sessionId: "frame-no-key", url: ADYEN_TEST }]
                    : [];
            harness = await arm({ frames, logger: { warn }, observed: {} });
            pause(harness.stub, "req-logger", ADVANCED);
            expect((await settle(harness.stub, "req-logger")).method).toBe(
              "Fetch.failRequest",
            );
            await waitFor(() => harness!.events.length === 2, "failure event");
            await new Promise((resolve) => setImmediate(resolve));
            expect(harness.events[1]).toMatchObject({ type: "failed", reason });
            expect(harness.relayCalls).toHaveLength(0);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(unhandled).toEqual([]);
          } finally {
            process.off("unhandledRejection", onUnhandled);
          }
        },
      );
    },
  );

  it.each([
    "http://checkoutshopper-test.adyen.com/checkoutshopper",
    "https://checkoutshopper-test.adyen.com.evil.example/checkoutshopper",
  ])(
    "does not identify Adyen from an untrusted frame or request (%s)",
    async (url) => {
      harness = await arm({ frames: [{ sessionId: "frame-lookalike", url }] });
      pause(harness.stub, "req-lookalike", { url, method: "GET" });
      await settle(harness.stub, "req-lookalike");
      pause(harness.stub, "req-pay", ADVANCED);
      expect((await settle(harness.stub, "req-pay")).method).toBe(
        "Fetch.failRequest",
      );
      expect(harness.relayCalls).toHaveLength(0);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toStrictEqual({
        type: "failed",
        url: PAGE_ORIGIN,
        reason: "unsupported_encrypted_checkout",
      });
      assertNothingSecret(harness);
    },
  );

  it.each(["Fetch.requestPaused", "Network.requestWillBeSent"])(
    "fails the request closed, without asking the relay, when no Adyen request named a client key (%s)",
    async (method) => {
      harness = await arm({});
      harness.stub.emit({
        method,
        sessionId: "page-1",
        params: {
          requestId: "req-adyen",
          request: {
            url: `${ADYEN_TEST}/v3/analytics`,
            method: "GET",
            headers: {},
          },
        },
      });
      if (method === "Fetch.requestPaused")
        await settle(harness.stub, "req-adyen");
      pause(harness.stub, "req-nokey", ADVANCED);
      const settled = await settle(harness.stub, "req-nokey");

      expect(settled.method).toBe("Fetch.failRequest");
      expect(harness.relayCalls).toHaveLength(0);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.warnings).toStrictEqual([
        JSON.stringify({
          message: "adyen client key not seen in adyen requests",
        }),
      ]);
      expect(harness.events[1]).toStrictEqual({
        type: "failed",
        url: PAGE_ORIGIN,
        reason: "adyen_client_key",
      });
    },
  );

  it("does not guess between two different client keys on one page", async () => {
    harness = await arm({
      frames: [
        { sessionId: "frame-a", url: frameUrl(CLIENT_KEY) },
        { sessionId: "frame-b", url: frameUrl("test_OTHERKEY789") },
      ],
    });
    pause(harness.stub, "req-ambiguous", ADVANCED);
    const settled = await settle(harness.stub, "req-ambiguous");

    expect(settled.method).toBe("Fetch.failRequest");
    expect(harness.relayCalls).toHaveLength(0);
    await waitFor(() => harness!.events.length === 2, "two events");
    expect(harness.events[1]).toMatchObject({ reason: "adyen_client_key" });
    expect(harness.warnings).toStrictEqual([
      JSON.stringify({
        message: "two different adyen client keys seen in adyen requests",
      }),
    ]);
  });

  it("relays with the key of in-process frames loaded before the attach", async () => {
    harness = await arm({
      loadedFrames: [frameUrl(CLIENT_KEY), frameUrl(CLIENT_KEY)],
    });
    pause(harness.stub, "req-loaded", ADVANCED);
    expect((await settle(harness.stub, "req-loaded")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(1);
    expect(harness.relayCalls[0]?.adyen).toStrictEqual({
      clientKey: CLIENT_KEY,
      placeholderBlobHashes: HASHES,
    });
    assertNothingSecret(harness);
  });

  it("relays with the key of a frame that commits after the attach", async () => {
    harness = await arm({ loadedFrames: [] });
    harness.stub.emit({
      method: "Page.frameNavigated",
      sessionId: "page-1",
      params: { frame: { id: "late", url: frameUrl(CLIENT_KEY) } },
    });
    pause(harness.stub, "req-late", ADVANCED);
    expect((await settle(harness.stub, "req-late")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls[0]?.adyen?.clientKey).toBe(CLIENT_KEY);
  });

  describe("with a key from an earlier checkout's frame", () => {
    const navigate = (sessionId: string, id: string, url: string) =>
      harness!.stub.emit({
        method: "Page.frameNavigated",
        sessionId,
        params: { frame: { id, url } },
      });

    it("does not use or count the key of another tab's frame", async () => {
      harness = await arm({ loadedFrames: [frameUrl(CLIENT_KEY)] });
      harness.stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "page-2",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "target-page-2",
            type: "page",
            url: "https://other-shop.example/checkout",
          },
        },
      });
      await waitFor(
        () => count(harness!.stub.commands, "Fetch.enable") === 2,
        "second tab armed",
      );
      navigate("page-2", "other-field", frameUrl("test_OTHERKEY789"));
      pause(harness.stub, "req-own-tab", ADVANCED);
      expect((await settle(harness.stub, "req-own-tab")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls[0]?.adyen?.clientKey).toBe(CLIENT_KEY);
    });

    it("forgets it when the tab navigates to another store", async () => {
      harness = await arm({ loadedFrames: [frameUrl("test_OTHERKEY789")] });
      navigate("page-1", "target-page", `${PAGE_ORIGIN}/checkout`);
      navigate("page-1", "new-field", frameUrl(CLIENT_KEY));
      pause(harness.stub, "req-after-nav", ADVANCED);
      expect((await settle(harness.stub, "req-after-nav")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls[0]?.adyen?.clientKey).toBe(CLIENT_KEY);
    });
  });

  it.each([
    [
      "two different keys",
      [frameUrl(CLIENT_KEY), frameUrl("test_OTHERKEY789")],
      "adyen_client_key",
    ],
    [
      "an untrusted host",
      [
        frameUrl(CLIENT_KEY).replace(
          "checkoutshopper-test.adyen.com",
          "checkoutshopper-test.adyen.com.evil.example",
        ),
      ],
      "unsupported_encrypted_checkout",
    ],
    [
      "plain http",
      [frameUrl(CLIENT_KEY).replace("https:", "http:")],
      "unsupported_encrypted_checkout",
    ],
  ])(
    "fails closed when frames loaded before the attach name %s",
    async (_case, loadedFrames, reason) => {
      harness = await arm({ loadedFrames });
      pause(harness.stub, "req-closed", ADVANCED);
      expect((await settle(harness.stub, "req-closed")).method).toBe(
        "Fetch.failRequest",
      );
      expect(harness.relayCalls).toHaveLength(0);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toMatchObject({ reason });
      assertNothingSecret(harness);
    },
  );

  it("does not guess when Adyen's requests name a key other than the frame's", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-other-key", {
      url: `${ADYEN_TEST}/v1/clientKeys/test_OTHERKEY789`,
      method: "GET",
    });
    await settle(harness.stub, "req-other-key");
    pause(harness.stub, "req-ambiguous", ADVANCED);
    const settled = await settle(harness.stub, "req-ambiguous");

    expect(settled.method).toBe("Fetch.failRequest");
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("relays with a lowercase client key from the secured-field frame", async () => {
    const lowercase = "test_870be2854add4f56b86778353010f36c";
    harness = await arm({
      frames: [{ sessionId: "frame-number", url: frameUrl(lowercase) }],
    });
    pause(harness.stub, "req-lower", ADVANCED);
    await settle(harness.stub, "req-lower");

    expect(harness.relayCalls[0]?.adyen).toStrictEqual({
      clientKey: lowercase,
      placeholderBlobHashes: HASHES,
    });
  });

  it("relays a plain card request without an Adyen signal under the attach's own profile", async () => {
    harness = await arm({ profileId: "shopify-card-vault" });
    const request = { url: ADVANCED.url, body: { number: HELD.number } };
    pause(harness.stub, "req-plain", request);
    expect((await settle(harness.stub, "req-plain")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(1);
    expect(harness.relayCalls[0]?.profileId).toBe("shopify-card-vault");
    expect(harness.relayCalls[0]?.request.body).toBe(
      JSON.stringify(request.body),
    );
    expect(harness.relayCalls[0]).not.toHaveProperty("adyen");
    expect(harness.warnings).toStrictEqual([]);
    assertNothingSecret(harness);
  });

  it("relays a body holding the placeholder digits as before, under the attach's own profile", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(harness.stub, "req-held", {
      url: "https://shop.example/api/payments",
      body: { paymentMethod: { encryptedCardNumber: `test_${HELD.number}` } },
    });
    await waitFor(() => harness!.relayCalls.length === 1, "relay call");
    expect(harness.relayCalls[0]).not.toHaveProperty("profileId");
    expect(harness.relayCalls[0]).not.toHaveProperty("adyen");
  });

  it("installs the passive secured-fields listener on every armed session before it runs", async () => {
    harness = await arm({ frames: KEY_FRAME });
    for (const sessionId of ["page-1", "frame-number"]) {
      // A session's setup can still be in flight when arm returns; its resume is the last step.
      await waitFor(
        () =>
          harness!.stub.commands.some(
            (command) =>
              command.sessionId === sessionId &&
              command.method === "Runtime.runIfWaitingForDebugger",
          ),
        `${sessionId} resumed`,
      );
      const methods = harness.stub.commands
        .filter((command) => command.sessionId === sessionId)
        .map((command) => command.method);
      const resumed = methods.indexOf("Runtime.runIfWaitingForDebugger");
      expect(methods.indexOf("Runtime.addBinding")).toBeGreaterThan(-1);
      expect(methods.indexOf("Runtime.addBinding")).toBeLessThan(resumed);
      expect(
        methods.indexOf("Page.addScriptToEvaluateOnNewDocument"),
      ).toBeLessThan(resumed);
    }
    const binding = harness.stub.commands.find(
      (command) => command.method === "Runtime.addBinding",
    );
    expect(binding?.params).toStrictEqual({
      name: ADYEN_BLOB_BINDING,
      executionContextName: ADYEN_WATCH_WORLD,
    });
    const script = harness.stub.commands.find(
      (command) => command.method === "Page.addScriptToEvaluateOnNewDocument",
    );
    expect(script?.params.worldName).toBe(ADYEN_WATCH_WORLD);
  });

  it.each(Object.keys(PLACEHOLDER_BLOBS) as BlobField[])(
    "fails the Pay locally, without asking the relay, when %s was never observed",
    async (missing) => {
      const observed: Partial<Record<BlobField, string>> = {
        ...PLACEHOLDER_BLOBS,
      };
      delete observed[missing];
      harness = await arm({ frames: KEY_FRAME, observed });
      pause(harness.stub, "req-unobserved", ADVANCED);
      const settled = await settle(harness.stub, "req-unobserved");

      expect(settled.method).toBe("Fetch.failRequest");
      expect(harness.relayCalls).toHaveLength(0);
      await waitFor(() => harness!.events.length === 2, "two events");
      expect(harness.events[1]).toStrictEqual({
        type: "failed",
        url: PAGE_ORIGIN,
        reason: "adyen_placeholder_unobserved",
      });
      expect(harness.warnings).toStrictEqual([
        JSON.stringify({
          message: "adyen placeholder blobs not observed",
          fields: { missing },
        }),
      ]);
      assertNothingSecret(harness);
    },
  );

  it("ignores binding calls under another name, from an unknown session, from outside the watch world, or with a bad shape", async () => {
    harness = await arm({ frames: KEY_FRAME, observed: {} });
    observe(harness.stub, PLACEHOLDER_BLOBS, "page-1", "otherBinding");
    observe(harness.stub, PLACEHOLDER_BLOBS, "stranger");
    observe(
      harness.stub,
      PLACEHOLDER_BLOBS,
      "frame-number",
      ADYEN_BLOB_BINDING,
      "",
    );
    for (const payload of [
      "not json",
      JSON.stringify({ field: "encryptedCardNumberX", blob: "eyJ.x" }),
      JSON.stringify({ field: "encryptedCardNumber", blob: "" }),
      JSON.stringify({ field: "encryptedCardNumber", blob: 7 }),
    ]) {
      harness.stub.emit({
        method: "Runtime.bindingCalled",
        sessionId: "page-1",
        params: { name: ADYEN_BLOB_BINDING, payload, executionContextId: 1 },
      });
    }
    pause(harness.stub, "req-ignored", ADVANCED);
    const settled = await settle(harness.stub, "req-ignored");

    expect(settled.method).toBe("Fetch.failRequest");
    expect(harness.relayCalls).toHaveLength(0);
  });

  it("sends the hash of the latest blob per field, observed in any armed frame", async () => {
    harness = await arm({ frames: KEY_FRAME });
    observe(
      harness.stub,
      {
        encryptedSecurityCode:
          "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.RETYPED_CVC_BLOB.aXY.Y2lwaGVy.dGFn",
      },
      "frame-number",
    );
    pause(harness.stub, "req-latest", {
      ...ADVANCED,
      body: {
        ...ADVANCED.body,
        paymentMethod: {
          ...ADVANCED.body.paymentMethod,
          encryptedSecurityCode:
            "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.RETYPED_CVC_BLOB.aXY.Y2lwaGVy.dGFn",
        },
      },
    });
    await settle(harness.stub, "req-latest");

    expect(harness.relayCalls[0]?.adyen?.placeholderBlobHashes).toStrictEqual({
      ...HASHES,
      encryptedSecurityCode: sha256(
        "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.RETYPED_CVC_BLOB.aXY.Y2lwaGVy.dGFn",
      ),
    });
  });
});

function relayedBody(body: unknown): RelayResponse {
  return {
    outcome: "relayed",
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

/** The relay's answer per request URL path, in order of calls to it. */
function answersByPath(
  answers: Record<string, unknown[]>,
): (request: RelayRequest) => Promise<RelayResponse> {
  return async (request) => {
    const path = new URL(request.request.url).pathname;
    const queue = answers[path];
    if (!queue?.length) throw new Error(`no relay answer for ${path}`);
    return relayedBody(queue.shift());
  };
}

function answerPause(
  stub: CdpStub,
  requestId: string,
  url: string,
  sessionId = "page-1",
  options: {
    status?: number;
    location?: string;
    method?: string;
    failed?: boolean;
    networkId?: string;
  } = {},
): void {
  stub.emit({
    method: "Fetch.requestPaused",
    sessionId,
    params: {
      requestId,
      request: { url, method: options.method ?? "POST", headers: {} },
      ...(options.networkId ? { networkId: options.networkId } : {}),
      ...(options.failed
        ? { responseErrorReason: "Failed" }
        : {
            responseStatusCode: options.status ?? 200,
            responseHeaders: [
              { name: "content-type", value: "application/json" },
              ...(options.location
                ? [{ name: "Location", value: options.location }]
                : []),
            ],
          }),
    },
  });
}

function continues(stub: CdpStub, requestId: string): CdpCommand[] {
  return stub.commands.filter(
    (command) =>
      command.method === "Fetch.continueRequest" &&
      command.params.requestId === requestId,
  );
}

const CHALLENGE = {
  resultCode: "ChallengeShopper",
  action: { type: "threeDS2", token: "tok" },
};
const DETAILS_BODY = { details: { threeDSResult: "eyJ.3ds-result" } };
const SESSIONS_DETAILS = `${ADYEN_TEST}/v1/sessions/CS123/paymentDetails?clientKey=${CLIENT_KEY}`;
const MERCHANT_DETAILS = `${PAGE_ORIGIN}/api/payments/details`;

describe("interceptor after an Adyen 3-D Secure challenge", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.detach();
    await harness?.stub.close();
    harness = undefined;
  });

  it("relays Adyen's sessions paymentDetails call with the same profile and client key, and the page gets the final answer", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({
        "/checkoutshopper/v1/sessions/CS123/payments": [CHALLENGE],
        "/checkoutshopper/v1/sessions/CS123/paymentDetails": [
          { resultCode: "Authorised", pspReference: "PSP2" },
        ],
      }),
    });
    pause(harness.stub, "req-pay", SESSIONS);
    expect((await settle(harness.stub, "req-pay")).method).toBe(
      "Fetch.fulfillRequest",
    );
    pause(harness.stub, "req-details", {
      url: SESSIONS_DETAILS,
      body: DETAILS_BODY,
    });
    const settled = await settle(harness.stub, "req-details");

    expect(settled.method).toBe("Fetch.fulfillRequest");
    expect(
      Buffer.from(settled.params.body as string, "base64").toString("utf8"),
    ).toBe(JSON.stringify({ resultCode: "Authorised", pspReference: "PSP2" }));
    expect(harness.relayCalls).toHaveLength(2);
    expect(harness.relayCalls[1]).toMatchObject({
      profileId: "adyen-checkout",
      adyen: { clientKey: CLIENT_KEY },
      request: {
        method: "POST",
        url: SESSIONS_DETAILS,
        body: JSON.stringify(DETAILS_BODY),
      },
    });
    // A details call carries no card blobs, so no blob hashes either.
    expect(harness.relayCalls[1]?.adyen).toStrictEqual({
      clientKey: CLIENT_KEY,
    });
    expect(harness.resultCalls).toStrictEqual([]);
    assertNothingSecret(harness);
  });

  it.each([false, true])(
    "keeps the Sessions challenge key after another tab introduces a key (explicit=%s)",
    async (explicit) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({
          "/checkoutshopper/v1/sessions/CS123/payments": [CHALLENGE],
          "/checkoutshopper/v1/sessions/CS123/paymentDetails": [
            { resultCode: "Authorised" },
          ],
        }),
      });
      pause(harness.stub, "pay", SESSIONS);
      await settle(harness.stub, "pay");
      harness.stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "page-other-key",
          waitingForDebugger: true,
          targetInfo: {
            targetId: "target-other-key",
            type: "page",
            url: frameUrl("test_OTHERKEY789"),
          },
        },
      });
      await waitFor(
        () => count(harness!.stub.commands, "Fetch.enable") === 3,
        "other tab attached",
      );
      const url = explicit ? SESSIONS_DETAILS : SESSIONS_DETAILS.split("?")[0]!;
      const failuresBefore = failures(harness).length;
      pause(harness.stub, "conflict", {
        url,
        body: DETAILS_BODY,
        headers: { "x-client-key": "test_OTHERKEY789" },
      });
      expect((await settle(harness.stub, "conflict")).method).toBe(
        "Fetch.failRequest",
      );
      expect(await nextFailure(harness, failuresBefore)).toMatchObject({
        url: new URL(url).origin,
        reason: "adyen_client_key",
      });
      pause(harness.stub, "details", { url, body: DETAILS_BODY });
      expect((await settle(harness.stub, "details")).method).toBe(
        "Fetch.fulfillRequest",
      );
      expect(harness.relayCalls[1]?.adyen).toEqual({ clientKey: CLIENT_KEY });
      const failuresBeforePay = failures(harness).length;
      pause(harness.stub, "second-pay", SESSIONS);
      expect((await settle(harness.stub, "second-pay")).method).toBe(
        "Fetch.failRequest",
      );
      expect(await nextFailure(harness, failuresBeforePay)).toMatchObject({
        url: new URL(SESSIONS.url).origin,
        reason: "adyen_client_key",
      });
      expect(harness.relayCalls).toHaveLength(2);
      assertNothingSecret(harness);
    },
  );

  it("leaves a details call alone when no challenge is open on its checkout", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({
        "/checkoutshopper/v1/sessions/CS123/payments": [CHALLENGE],
      }),
    });
    // Before any payment: nothing to watch.
    pause(harness.stub, "req-early", {
      url: SESSIONS_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "req-early");
    pause(harness.stub, "req-pay", SESSIONS);
    await settle(harness.stub, "req-pay");
    // Another Adyen session, and a merchant route on another checkout.
    pause(harness.stub, "req-other-session", {
      url: `${ADYEN_TEST}/v1/sessions/CS999/paymentDetails`,
      body: DETAILS_BODY,
    });
    pause(harness.stub, "req-merchant", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    for (const id of ["req-early", "req-other-session", "req-merchant"]) {
      const settled = await settle(harness.stub, id);
      expect(settled.method).toBe("Fetch.continueRequest");
      expect(settled.params).toStrictEqual({ requestId: id });
    }
    expect(harness.relayCalls).toHaveLength(1);
  });

  it("reports only the final answer of a merchant's own /payments/details call, once, and hands the page the answer unchanged", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: {
        "req-details-1": JSON.stringify({
          resultCode: "ChallengeShopper",
          action: { type: "threeDS2" },
        }),
        "req-details-2": JSON.stringify({
          resultCode: "Authorised",
          pspReference: "PSP3",
          shopperEmail: "shopper@example.com",
        }),
      },
    });
    pause(harness.stub, "req-pay", ADVANCED);
    await settle(harness.stub, "req-pay");

    for (const id of ["req-details-1", "req-details-2"]) {
      pause(harness.stub, id, { url: MERCHANT_DETAILS, body: DETAILS_BODY });
      await waitFor(() => continues(harness!.stub, id).length === 1, id);
      expect(continues(harness.stub, id)[0]?.params).toStrictEqual({
        requestId: id,
        interceptResponse: true,
      });
      answerPause(harness.stub, id, MERCHANT_DETAILS);
      await waitFor(() => continues(harness!.stub, id).length === 2, id);
      expect(continues(harness.stub, id)[1]?.params).toStrictEqual({
        requestId: id,
      });
    }
    await waitFor(() => harness!.resultCalls.length === 1, "one report");
    expect(harness.resultCalls).toStrictEqual([
      {
        injectionRef: HELD.injectionRef,
        resultCode: "Authorised",
        pspReference: "PSP3",
      },
    ]);
    await waitFor(
      () => harness!.events.some((event) => event.type === "adyen_result"),
      "adyen_result",
    );
    expect(harness.events.filter((e) => e.type === "adyen_result")).toEqual([
      {
        type: "adyen_result",
        url: PAGE_ORIGIN,
        resultCode: "Authorised",
        status: 200,
        reported: true,
      },
    ]);
    expect(harness.relayCalls).toHaveLength(1);
    expect(JSON.stringify(harness.events)).not.toContain("shopper@");

    // The challenge is closed: a later details call is not watched.
    pause(harness.stub, "req-late", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    expect((await settle(harness.stub, "req-late")).params).toStrictEqual({
      requestId: "req-late",
    });
  });

  it("counts challenges per checkout, so one payment's final answer does not clear another's, and a final payment closes none", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({
        "/api/payments": [
          CHALLENGE,
          { resultCode: "Authorised", pspReference: "PSPX" },
          CHALLENGE,
        ],
      }),
      responseBodies: {
        "req-d1": JSON.stringify({ resultCode: "Authorised" }),
        "req-d2": JSON.stringify({ resultCode: "Refused" }),
      },
    });
    for (const [id, reference] of [
      ["req-p1", "order-1"],
      ["req-p2", "order-2"],
      ["req-p3", "order-3"],
    ] as const) {
      pause(harness.stub, id, {
        ...ADVANCED,
        body: { ...ADVANCED.body, reference },
      });
      await settle(harness.stub, id);
    }
    for (const id of ["req-d1", "req-d2"]) {
      pause(harness.stub, id, { url: MERCHANT_DETAILS, body: DETAILS_BODY });
      await waitFor(() => continues(harness!.stub, id).length === 1, id);
      expect(continues(harness.stub, id)[0]?.params).toMatchObject({
        interceptResponse: true,
      });
      answerPause(harness.stub, id, MERCHANT_DETAILS);
      await waitFor(() => continues(harness!.stub, id).length === 2, id);
    }
    await waitFor(() => harness!.resultCalls.length === 2, "two reports");
    expect(harness.resultCalls.map((call) => call.resultCode)).toStrictEqual([
      "Authorised",
      "Refused",
    ]);
    pause(harness.stub, "req-d3", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    expect((await settle(harness.stub, "req-d3")).params).toStrictEqual({
      requestId: "req-d3",
    });
  });

  it("opens one challenge for identical Pays that share one relay call, so a retried final details answer is reported once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = answersByPath({ "/api/payments": [CHALLENGE] });
    harness = await arm({
      frames: KEY_FRAME,
      answer: async (request) => {
        await gate;
        return answer(request);
      },
      responseBodies: {
        "req-d1": JSON.stringify({ resultCode: "Authorised" }),
        "req-d2": JSON.stringify({ resultCode: "Authorised" }),
      },
    });
    pause(harness.stub, "pay-a", ADVANCED);
    pause(harness.stub, "pay-b", ADVANCED);
    await joinedRelay(harness, 2);
    release();
    await settle(harness.stub, "pay-a");
    await settle(harness.stub, "pay-b");
    expect(harness.relayCalls).toHaveLength(1);

    pause(harness.stub, "req-d1", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await waitFor(() => continues(harness!.stub, "req-d1").length === 1, "d1");
    answerPause(harness.stub, "req-d1", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "one report");
    await waitFor(() => continues(harness!.stub, "req-d1").length === 2, "d1");

    // The page retries the details call: no challenge is left to admit it.
    pause(harness.stub, "req-d2", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    expect((await settle(harness.stub, "req-d2")).params).toStrictEqual({
      requestId: "req-d2",
    });
    expect(harness.resultCalls).toHaveLength(1);
  });

  it("opens no challenge for a Pay answer the page never received", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      unfulfillable: ["pay"],
    });
    pause(harness.stub, "pay", ADVANCED);
    await waitFor(
      () => harness!.events.some((e) => e.type === "relayed_unfulfilled"),
      "relayed_unfulfilled",
    );
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    expect((await settle(harness.stub, "details")).params).toStrictEqual({
      requestId: "details",
    });
    expect(harness.relayCalls).toHaveLength(1);
    expect(harness.resultCalls).toEqual([]);
  });

  it("keeps the challenge open when the page may have received its Pay answer, so its final details answer is reported once", async () => {
    // Chrome may deliver a fulfil whose acknowledgement never arrives; the
    // wait for it is shortened from its 15 s default.
    const send = CdpConnection.prototype.send;
    const shortened = jest
      .spyOn(CdpConnection.prototype, "send")
      .mockImplementation(function (
        this: CdpConnection,
        method,
        params,
        sessionId,
        timeoutMs,
      ) {
        return send.call(
          this,
          method,
          params,
          sessionId,
          method === "Fetch.fulfillRequest" ? 50 : timeoutMs,
        );
      });
    try {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: {
          details: JSON.stringify({ resultCode: "Authorised" }),
        },
        unacknowledged: ["pay"],
      });
      pause(harness.stub, "pay", ADVANCED);
      await waitFor(
        () => harness!.events.some((e) => e.type === "relayed_unfulfilled"),
        "relayed_unfulfilled",
      );
      pause(harness.stub, "details", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "details")).params).toStrictEqual({
        requestId: "details",
        interceptResponse: true,
      });
      answerPause(harness.stub, "details", MERCHANT_DETAILS);
      await waitFor(
        () => harness!.events.some((e) => e.type === "adyen_result"),
        "adyen_result",
      );
      expect(harness.resultCalls).toHaveLength(1);
      expect(
        harness.events.filter((e) => e.type === "adyen_result"),
      ).toHaveLength(1);
    } finally {
      shortened.mockRestore();
    }
  });

  it.each(["pay-a", "pay-b"])(
    "keeps a shared challenge open when another delivery of its Pay answer reached the page (%s unfulfilled)",
    async (unfulfilled) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const answer = answersByPath({ "/api/payments": [CHALLENGE] });
      harness = await arm({
        frames: KEY_FRAME,
        answer: async (request) => {
          await gate;
          return answer(request);
        },
        responseBodies: {
          details: JSON.stringify({ resultCode: "Authorised" }),
        },
        unfulfillable: [unfulfilled],
      });
      pause(harness.stub, "pay-a", ADVANCED);
      pause(harness.stub, "pay-b", ADVANCED);
      await joinedRelay(harness, 2);
      release();
      await waitFor(
        () =>
          harness!.events.filter(
            (e) => e.type === "relayed" || e.type === "relayed_unfulfilled",
          ).length === 2,
        "both deliveries settled",
      );
      expect(harness.relayCalls).toHaveLength(1);
      pause(harness.stub, "details", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "details")).params).toStrictEqual({
        requestId: "details",
        interceptResponse: true,
      });
      answerPause(harness.stub, "details", MERCHANT_DETAILS);
      await waitFor(() => harness!.resultCalls.length === 1, "one report");
    },
  );

  it("binds merchant details answers to their admitted challenge", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE, CHALLENGE] }),
      responseBodies: Object.fromEntries(
        ["a-first", "a-stale", "b-final"].map((id) => [
          id,
          JSON.stringify({
            resultCode: "Authorised",
            pspReference: id.replace(/-/g, ""),
          }),
        ]),
      ),
    });
    pause(harness.stub, "pay-a", ADVANCED);
    await settle(harness.stub, "pay-a");
    for (const id of ["a-first", "a-stale"]) {
      pause(harness.stub, id, { url: MERCHANT_DETAILS, body: DETAILS_BODY });
      await settle(harness.stub, id);
    }
    answerPause(harness.stub, "a-first", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "A final report");
    pause(harness.stub, "pay-b", {
      ...ADVANCED,
      body: { ...ADVANCED.body, reference: "order-b" },
    });
    await settle(harness.stub, "pay-b");
    answerPause(harness.stub, "a-stale", MERCHANT_DETAILS);
    await waitFor(
      () => continues(harness!.stub, "a-stale").length === 2,
      "stale A",
    );
    pause(harness.stub, "b-final", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    expect((await settle(harness.stub, "b-final")).params).toStrictEqual({
      requestId: "b-final",
      interceptResponse: true,
    });
    answerPause(harness.stub, "b-final", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 2, "B final report");
    expect(harness.resultCalls.map((call) => call.pspReference)).toEqual([
      "afirst",
      "bfinal",
    ]);
  });

  it.each([307, 308])(
    "keeps a stale merchant details %i POST redirect bound to its admitted challenge",
    async (status) => {
      const redirectedDetails = `${PAGE_ORIGIN}/api/redirected/payments/details`;
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE, CHALLENGE] }),
        responseBodies: Object.fromEntries(
          ["a-first", "a-redirected", "b-final"].map((id) => [
            id,
            JSON.stringify({
              resultCode: "Authorised",
              pspReference: id.replace(/-/g, ""),
            }),
          ]),
        ),
      });
      pause(harness.stub, "pay-a", ADVANCED);
      await settle(harness.stub, "pay-a");
      for (const id of ["a-first", "a-stale"]) {
        pause(harness.stub, id, { url: MERCHANT_DETAILS, body: DETAILS_BODY });
        await settle(harness.stub, id);
      }
      answerPause(harness.stub, "a-first", MERCHANT_DETAILS);
      await waitFor(() => harness!.resultCalls.length === 1, "A final report");
      pause(harness.stub, "pay-b", {
        ...ADVANCED,
        body: { ...ADVANCED.body, reference: "order-b" },
      });
      await settle(harness.stub, "pay-b");
      answerPause(harness.stub, "a-stale", MERCHANT_DETAILS, "page-1", {
        status,
        location: redirectedDetails,
      });
      await waitFor(
        () => continues(harness!.stub, "a-stale").length === 2,
        "stale A redirect continued",
      );
      pause(
        harness.stub,
        "a-redirected",
        { url: redirectedDetails, body: DETAILS_BODY },
        "page-1",
        "a-stale",
      );
      expect((await settle(harness.stub, "a-redirected")).params).toEqual({
        requestId: "a-redirected",
        interceptResponse: true,
      });
      answerPause(harness.stub, "a-redirected", redirectedDetails);
      await waitFor(
        () => continues(harness!.stub, "a-redirected").length === 2,
        "stale redirected A answer continued",
      );
      pause(harness.stub, "b-final", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "b-final")).params).toEqual({
        requestId: "b-final",
        interceptResponse: true,
      });
      answerPause(harness.stub, "b-final", MERCHANT_DETAILS);
      await waitFor(() => harness!.resultCalls.length === 2, "B final report");
      expect(harness.resultCalls.map((call) => call.pspReference)).toEqual([
        "afirst",
        "bfinal",
      ]);
      expect(harness.relayCalls).toHaveLength(2);
      assertNothingSecret(harness);
    },
  );

  it("binds relayed sessions details answers to their admitted challenge", async () => {
    let releaseStale!: (response: RelayResponse) => void;
    const stale = new Promise<RelayResponse>((resolve) => {
      releaseStale = resolve;
    });
    harness = await arm({
      frames: KEY_FRAME,
      answer: async (request) => {
        if (request.request.url === SESSIONS.url) return relayedBody(CHALLENGE);
        if (JSON.parse(request.request.body).details.threeDSResult === "stale")
          return stale;
        return AUTHORISED;
      },
    });
    pause(harness.stub, "pay-a", SESSIONS);
    await settle(harness.stub, "pay-a");
    pause(harness.stub, "a-stale", {
      url: SESSIONS_DETAILS,
      body: { details: { threeDSResult: "stale" } },
    });
    await waitFor(() => harness!.relayCalls.length === 2, "stale A admitted");
    pause(harness.stub, "a-first", {
      url: SESSIONS_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "a-first");
    pause(harness.stub, "pay-b", {
      ...SESSIONS,
      body: { ...SESSIONS.body, reference: "order-b" },
    });
    await settle(harness.stub, "pay-b");
    releaseStale(AUTHORISED);
    await settle(harness.stub, "a-stale");
    pause(harness.stub, "b-final", {
      url: SESSIONS_DETAILS,
      body: { details: { threeDSResult: "b-final" } },
    });
    expect((await settle(harness.stub, "b-final")).method).toBe(
      "Fetch.fulfillRequest",
    );
    expect(harness.relayCalls).toHaveLength(5);
    expect(harness.resultCalls).toEqual([]);
  });

  it.each(["Pending", "Received"])(
    "keeps merchant details watches open after %s",
    async (resultCode) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: {
          pending: JSON.stringify({ resultCode }),
          final: JSON.stringify({ resultCode: "Refused" }),
        },
      });
      pause(harness.stub, "pay", ADVANCED);
      await settle(harness.stub, "pay");
      for (const id of ["pending", "final"]) {
        pause(harness.stub, id, { url: MERCHANT_DETAILS, body: DETAILS_BODY });
        expect((await settle(harness.stub, id)).params).toStrictEqual({
          requestId: id,
          interceptResponse: true,
        });
        answerPause(harness.stub, id, MERCHANT_DETAILS);
        await waitFor(() => continues(harness!.stub, id).length === 2, id);
        if (id === "pending") expect(harness.resultCalls).toEqual([]);
      }
      await waitFor(() => harness!.resultCalls.length === 1, "final report");
      expect(harness.resultCalls[0]?.resultCode).toBe("Refused");
      pause(harness.stub, "late", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "late")).params).toEqual({
        requestId: "late",
      });
    },
  );

  it.each(["Pending", "Received"])(
    "keeps relayed sessions details watches open after %s",
    async (resultCode) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({
          "/checkoutshopper/v1/sessions/CS123/payments": [CHALLENGE],
          "/checkoutshopper/v1/sessions/CS123/paymentDetails": [
            { resultCode },
            { resultCode: "Authorised" },
          ],
        }),
      });
      pause(harness.stub, "pay", SESSIONS);
      await settle(harness.stub, "pay");
      for (const id of ["pending", "final"]) {
        pause(harness.stub, id, {
          url: SESSIONS_DETAILS,
          body: { details: { threeDSResult: id } },
        });
        expect((await settle(harness.stub, id)).method).toBe(
          "Fetch.fulfillRequest",
        );
      }
      pause(harness.stub, "late", {
        url: SESSIONS_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "late")).params).toEqual({
        requestId: "late",
      });
      expect(harness.relayCalls).toHaveLength(3);
      expect(harness.resultCalls).toEqual([]);
    },
  );

  it.each([1, 2])(
    "shares recovered-frame details watches with owning tab among %i pages",
    async (pages) => {
      harness = await arm({
        existingPages: pages,
        recoveredFrames: [
          {
            sessionId: "frame-pay",
            url: frameUrl(CLIENT_KEY),
            pageSessionId: "page-1",
          },
          {
            sessionId: "frame-details",
            url: `${PAGE_ORIGIN}/details-frame`,
            pageSessionId: "page-1",
          },
          ...(pages > 1
            ? [
                {
                  sessionId: "frame-other",
                  url: `${PAGE_ORIGIN}/other-frame`,
                  pageSessionId: "page-2",
                },
              ]
            : []),
        ],
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: { final: JSON.stringify({ resultCode: "Authorised" }) },
      });
      pause(harness.stub, "pay", ADVANCED, "frame-pay");
      expect((await settle(harness.stub, "pay")).method).toBe(
        "Fetch.fulfillRequest",
      );
      if (pages > 1) {
        pause(
          harness.stub,
          "other",
          { url: MERCHANT_DETAILS, body: DETAILS_BODY },
          "frame-other",
        );
        expect((await settle(harness.stub, "other")).params).toEqual({
          requestId: "other",
        });
      }
      pause(
        harness.stub,
        "final",
        { url: MERCHANT_DETAILS, body: DETAILS_BODY },
        "frame-details",
      );
      expect((await settle(harness.stub, "final")).params).toStrictEqual({
        requestId: "final",
        interceptResponse: true,
      });
      answerPause(harness.stub, "final", MERCHANT_DETAILS, "frame-details");
      await waitFor(
        () => harness!.resultCalls.length === 1,
        "cross-frame final report",
      );
      expect(harness.resultCalls[0]?.resultCode).toBe("Authorised");
      expect(harness.relayCalls).toHaveLength(1);
      expect(
        harness.events.filter((event) => event.type === "adyen_result"),
      ).toHaveLength(1);
    },
  );

  it.each(["Authorised", "Refused"])(
    "follows merchant details redirects and reports terminal %s once",
    async (resultCode) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: {
          final: JSON.stringify({ resultCode, pspReference: "PSP4" }),
        },
      });
      pause(harness.stub, "pay", ADVANCED);
      await settle(harness.stub, "pay");
      pause(harness.stub, "details", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      await settle(harness.stub, "details");
      const hops = [
        {
          id: "details",
          status: 303,
          next: "hop",
          url: MERCHANT_DETAILS,
          location: `${PAGE_ORIGIN}/result`,
        },
        {
          id: "hop",
          status: 302,
          next: "final",
          url: `${PAGE_ORIGIN}/result`,
          location: `${PAGE_ORIGIN}/final`,
        },
      ];
      for (const hop of hops) {
        answerPause(harness.stub, hop.id, hop.url, "page-1", {
          status: hop.status,
          location: hop.location,
          networkId: `network-${hop.id}`,
        });
        await waitFor(
          () => continues(harness!.stub, hop.id).length === 2,
          "redirect continued",
        );
        expect(harness.resultCalls).toEqual([]);
        expect(count(harness.stub.commands, "Fetch.getResponseBody")).toBe(0);
        for (const [sessionId, requestId] of [
          ["page-other", `network-${hop.id}`],
          ["page-1", "network-unrelated"],
        ]) {
          harness.stub.emit({
            method: "Network.loadingFinished",
            sessionId,
            params: { requestId },
          });
        }
        pause(
          harness.stub,
          hop.next,
          { url: hop.location, method: "GET" },
          "page-1",
          hop.id,
        );
        expect((await settle(harness.stub, hop.next)).params).toStrictEqual({
          requestId: hop.next,
          interceptResponse: true,
        });
        harness.stub.emit({
          method: "Network.loadingFinished",
          sessionId: "page-1",
          params: { requestId: `network-${hop.id}` },
        });
      }
      answerPause(harness.stub, "final", `${PAGE_ORIGIN}/final`, "page-1", {
        method: "GET",
      });
      await waitFor(
        () => harness!.events.some((event) => event.type === "adyen_result"),
        "final event",
      );
      expect(harness.resultCalls).toEqual([
        { injectionRef: HELD.injectionRef, resultCode, pspReference: "PSP4" },
      ]);
      expect(
        harness.events.filter((event) => event.type === "adyen_result"),
      ).toEqual([
        {
          type: "adyen_result",
          url: PAGE_ORIGIN,
          resultCode,
          status: 200,
          reported: true,
        },
      ]);
      answerPause(harness.stub, "final", `${PAGE_ORIGIN}/final`);
      answerPause(harness.stub, "details", MERCHANT_DETAILS);
      await waitFor(
        () =>
          continues(harness!.stub, "final").length === 3 &&
          continues(harness!.stub, "details").length === 3,
        "duplicate and old responses",
      );
      expect(harness.resultCalls).toHaveLength(1);
      expect(count(harness.stub.commands, "Fetch.getResponseBody")).toBe(1);
      expect(harness.relayCalls).toHaveLength(1);
      pause(harness.stub, "late", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "late")).params).toEqual({
        requestId: "late",
      });
      assertNothingSecret(harness);
    },
  );

  it("reads a body-bearing 303 without Location as a final answer", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { details: JSON.stringify({ resultCode: "Authorised" }) },
    });
    pause(harness.stub, "pay", ADVANCED);
    await settle(harness.stub, "pay");
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "details");
    answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
      status: 303,
    });
    await waitFor(() => harness!.resultCalls.length === 1, "303 final report");
    expect(harness.resultCalls[0]?.resultCode).toBe("Authorised");
  });

  it("continues a bodyless 304 without reporting and keeps the challenge open", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { retry: JSON.stringify({ resultCode: "Authorised" }) },
    });
    pause(harness.stub, "pay", ADVANCED);
    await settle(harness.stub, "pay");
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "details");
    answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
      status: 304,
      location: `${PAGE_ORIGIN}/result`,
    });
    await waitFor(
      () => continues(harness!.stub, "details").length === 2,
      "304 continued",
    );
    expect(harness.resultCalls).toEqual([]);
    expect(harness.events.some((event) => event.type === "adyen_result")).toBe(
      false,
    );
    pause(harness.stub, "retry", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    expect((await settle(harness.stub, "retry")).params).toEqual({
      requestId: "retry",
      interceptResponse: true,
    });
    answerPause(harness.stub, "retry", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "200 final report");
    expect(harness.resultCalls[0]?.resultCode).toBe("Authorised");
  });

  it("does not transfer a merchant details watch to a different origin", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: {
        foreign: JSON.stringify({ resultCode: "Authorised" }),
        retry: JSON.stringify({ resultCode: "Refused" }),
      },
    });
    pause(harness.stub, "pay", ADVANCED);
    await settle(harness.stub, "pay");
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "details");
    const foreign = "https://other.example/result";
    answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
      status: 303,
      location: foreign,
    });
    await waitFor(
      () => continues(harness!.stub, "details").length === 2,
      "redirect continued",
    );
    pause(
      harness.stub,
      "foreign",
      { url: foreign, method: "GET" },
      "page-1",
      "details",
    );
    expect((await settle(harness.stub, "foreign")).params).toEqual({
      requestId: "foreign",
    });
    answerPause(harness.stub, "foreign", foreign, "page-1", { method: "GET" });
    await waitFor(
      () => continues(harness!.stub, "foreign").length === 2,
      "foreign response continued",
    );
    expect(harness.resultCalls).toEqual([]);
    expect(count(harness.stub.commands, "Fetch.getResponseBody")).toBe(0);
    pause(harness.stub, "retry", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    expect((await settle(harness.stub, "retry")).params).toEqual({
      requestId: "retry",
      interceptResponse: true,
    });
    answerPause(harness.stub, "retry", MERCHANT_DETAILS);
    await waitFor(
      () => harness!.resultCalls.length === 1,
      "same-origin retry reported",
    );
    expect(harness.resultCalls[0]?.resultCode).toBe("Refused");
  });

  it("blocks an unreadable 307 POST hop just like an ordinary request", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { retry: JSON.stringify({ resultCode: "Authorised" }) },
    });
    pause(harness.stub, "pay", ADVANCED);
    await settle(harness.stub, "pay");
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "details");
    answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
      status: 307,
      location: `${PAGE_ORIGIN}/final`,
    });
    await waitFor(
      () => continues(harness!.stub, "details").length === 2,
      "307 continued",
    );
    for (const id of ["ordinary-unreadable", "hop-unreadable"]) {
      const failuresBefore = failures(harness).length;
      harness.stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "page-1",
        params: {
          requestId: id,
          ...(id === "hop-unreadable"
            ? { redirectedRequestId: "details" }
            : {}),
          request: {
            url: `${PAGE_ORIGIN}/final`,
            method: "POST",
            headers: {},
            hasPostData: true,
          },
        },
      });
      expect((await settle(harness.stub, id)).method).toBe("Fetch.failRequest");
      expect(await nextFailure(harness, failuresBefore)).toMatchObject({
        url: PAGE_ORIGIN,
        reason: "unreadable_body",
      });
    }
    expect(harness.resultCalls).toEqual([]);
    expect(harness.relayCalls).toHaveLength(1);
    pause(harness.stub, "retry", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    expect((await settle(harness.stub, "retry")).params).toEqual({
      requestId: "retry",
      interceptResponse: true,
    });
    answerPause(harness.stub, "retry", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "retry reported");
  });

  it.each(["Network.loadingFinished", "Network.loadingFailed"])(
    "expires an unclaimed redirect watch on correlated %s and keeps the challenge open",
    async (method) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: { retry: JSON.stringify({ resultCode: "Authorised" }) },
      });
      pause(harness.stub, "pay", ADVANCED);
      await settle(harness.stub, "pay");
      pause(harness.stub, "details", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      await settle(harness.stub, "details");
      answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
        status: 303,
        location: `${PAGE_ORIGIN}/final`,
        networkId: "network-details",
      });
      await waitFor(
        () => continues(harness!.stub, "details").length === 2,
        "redirect continued",
      );
      harness.stub.emit({
        method,
        sessionId: "page-1",
        params: { requestId: "network-details" },
      });
      // A stale redirectedRequestId cannot reclaim the expired watch.
      pause(
        harness.stub,
        "late-hop",
        { url: `${PAGE_ORIGIN}/final`, method: "GET" },
        "page-1",
        "details",
      );
      expect((await settle(harness.stub, "late-hop")).params).toEqual({
        requestId: "late-hop",
      });
      expect(harness.resultCalls).toEqual([]);
      pause(harness.stub, "retry", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      expect((await settle(harness.stub, "retry")).params).toEqual({
        requestId: "retry",
        interceptResponse: true,
      });
      answerPause(harness.stub, "retry", MERCHANT_DETAILS);
      await waitFor(() => harness!.resultCalls.length === 1, "retry reported");
    },
  );

  it("leaves unrelated redirect requests unwatched", async () => {
    harness = await arm({ frames: KEY_FRAME });
    pause(
      harness.stub,
      "unrelated",
      { url: `${PAGE_ORIGIN}/final`, method: "GET" },
      "page-1",
      "unwatched",
    );
    expect((await settle(harness.stub, "unrelated")).params).toEqual({
      requestId: "unrelated",
    });
    answerPause(harness.stub, "unrelated", `${PAGE_ORIGIN}/final`);
    await waitFor(
      () => continues(harness!.stub, "unrelated").length === 2,
      "unwatched answer",
    );
    expect(harness.resultCalls).toEqual([]);
    expect(count(harness.stub.commands, "Fetch.getResponseBody")).toBe(0);
  });

  it("forgets a failed redirect hop and leaves the challenge open for retry", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { retry: JSON.stringify({ resultCode: "Authorised" }) },
    });
    pause(harness.stub, "pay", ADVANCED);
    await settle(harness.stub, "pay");
    pause(harness.stub, "details", {
      url: MERCHANT_DETAILS,
      body: DETAILS_BODY,
    });
    await settle(harness.stub, "details");
    answerPause(harness.stub, "details", MERCHANT_DETAILS, "page-1", {
      status: 307,
      location: `${PAGE_ORIGIN}/final`,
    });
    await waitFor(
      () => continues(harness!.stub, "details").length === 2,
      "redirect continued",
    );
    pause(
      harness.stub,
      "failed",
      { url: `${PAGE_ORIGIN}/final` },
      "page-1",
      "details",
    );
    expect((await settle(harness.stub, "failed")).params).toStrictEqual({
      requestId: "failed",
      interceptResponse: true,
    });
    answerPause(harness.stub, "failed", `${PAGE_ORIGIN}/final`, "page-1", {
      failed: true,
    });
    await waitFor(
      () => continues(harness!.stub, "failed").length === 2,
      "failed hop continued",
    );
    answerPause(harness.stub, "failed", `${PAGE_ORIGIN}/final`);
    await waitFor(
      () => continues(harness!.stub, "failed").length === 3,
      "duplicate failed hop",
    );
    expect(harness.resultCalls).toEqual([]);
    expect(count(harness.stub.commands, "Fetch.getResponseBody")).toBe(0);
    pause(harness.stub, "retry", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    expect((await settle(harness.stub, "retry")).params).toStrictEqual({
      requestId: "retry",
      interceptResponse: true,
    });
    answerPause(harness.stub, "retry", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "retry reported");
  });

  it("does not watch a details call from another tab", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
    });
    harness.stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "page-2",
        waitingForDebugger: true,
        targetInfo: {
          targetId: "target-page-2",
          type: "page",
          url: `${PAGE_ORIGIN}/checkout`,
        },
      },
    });
    await waitFor(
      () => count(harness!.stub.commands, "Fetch.enable") === 3,
      "Fetch.enable on page-2",
    );
    pause(harness.stub, "req-pay", ADVANCED);
    await settle(harness.stub, "req-pay");
    harness.stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "page-2",
      params: {
        requestId: "req-tab-2",
        request: {
          url: MERCHANT_DETAILS,
          method: "POST",
          headers: { "content-type": "application/json" },
          postData: JSON.stringify(DETAILS_BODY),
          hasPostData: true,
        },
      },
    });
    await waitFor(
      () => continues(harness!.stub, "req-tab-2").length === 1,
      "tab 2",
    );
    expect(continues(harness.stub, "req-tab-2")[0]?.params).toStrictEqual({
      requestId: "req-tab-2",
    });
  });

  it.each([
    [
      "the backend refuses the report",
      async (): Promise<AdyenResultResponse> => ({
        outcome: "refused",
        status: 409,
        code: "RESULT_CONFLICT",
      }),
      '"code":"RESULT_CONFLICT"',
    ],
    [
      "the report fails",
      async (): Promise<AdyenResultResponse> => {
        throw new Error("ECONNREFUSED PSP4");
      },
      "adyen result report failed",
    ],
  ] as const)(
    "never touches the page when %s, and says reported: false",
    async (_label, adyenResult, warning) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: {
          "req-d": JSON.stringify({
            resultCode: "Authorised",
            pspReference: "PSP4",
          }),
        },
        adyenResult,
      });
      pause(harness.stub, "req-pay", ADVANCED);
      await settle(harness.stub, "req-pay");
      pause(harness.stub, "req-d", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      await waitFor(() => continues(harness!.stub, "req-d").length === 1, "d");
      answerPause(harness.stub, "req-d", MERCHANT_DETAILS);
      await waitFor(
        () => harness!.events.some((event) => event.type === "adyen_result"),
        "adyen_result",
      );
      expect(continues(harness.stub, "req-d")).toHaveLength(2);
      expect(count(harness.stub.commands, "Fetch.failRequest")).toBe(0);
      expect(harness.events.at(-1)).toMatchObject({
        type: "adyen_result",
        reported: false,
      });
      expect(harness.warnings.join("\n")).toContain(warning);
      expect(harness.warnings.join("\n")).not.toContain("PSP4");
    },
  );

  it.each([
    ["pending", false],
    ["completed", true],
    ["failed", true],
    ["recorded", true],
  ] as const)(
    "emits the %s result acknowledgement with reported=%s",
    async (outcome, reported) => {
      harness = await arm({
        frames: KEY_FRAME,
        answer: answersByPath({ "/api/payments": [CHALLENGE] }),
        responseBodies: {
          details: JSON.stringify({ resultCode: "Authorised" }),
        },
        adyenResult: async () => ({ outcome, resultCode: "Authorised" }),
      });
      pause(harness.stub, "pay", ADVANCED);
      await settle(harness.stub, "pay");
      pause(harness.stub, "details", {
        url: MERCHANT_DETAILS,
        body: DETAILS_BODY,
      });
      await settle(harness.stub, "details");
      answerPause(harness.stub, "details", MERCHANT_DETAILS);
      await waitFor(
        () => harness!.events.some((event) => event.type === "adyen_result"),
        "result event",
      );
      expect(harness.events.at(-1)).toMatchObject({
        type: "adyen_result",
        reported,
      });
      expect(continues(harness.stub, "details")).toHaveLength(2);
      expect(harness.resultCalls).toHaveLength(1);
      expect(harness.warnings).toEqual([]);
    },
  );

  it("says reported: false when the relay has no adyenResult", async () => {
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { "req-d": JSON.stringify({ resultCode: "Authorised" }) },
      adyenResult: null,
    });
    pause(harness.stub, "req-pay", ADVANCED);
    await settle(harness.stub, "req-pay");
    pause(harness.stub, "req-d", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    await waitFor(() => continues(harness!.stub, "req-d").length === 1, "d");
    answerPause(harness.stub, "req-d", MERCHANT_DETAILS);
    await waitFor(
      () => harness!.events.some((event) => event.type === "adyen_result"),
      "adyen_result",
    );
    expect(harness.events.at(-1)).toMatchObject({ reported: false });
  });

  it("aborts a never-settling result reporter after continuing the page and finishes detach with reported: false", async () => {
    let reportSignal: AbortSignal | undefined;
    let continuedBeforeReport = false;
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { "req-d": JSON.stringify({ resultCode: "Authorised" }) },
      attemptTimeoutMs: 100,
      adyenResult: (_request, call) => {
        reportSignal = call?.signal;
        continuedBeforeReport = continues(harness!.stub, "req-d").length === 2;
        return new Promise<AdyenResultResponse>(() => {});
      },
    });
    pause(harness.stub, "req-pay", ADVANCED);
    await settle(harness.stub, "req-pay");
    pause(harness.stub, "req-d", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    await settle(harness.stub, "req-d");
    answerPause(harness.stub, "req-d", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "report started");
    let detached = false;
    const detaching = harness.detach().then(() => {
      detached = true;
    });
    await waitFor(() => detached, "detach after result report timeout");
    await detaching;
    expect(reportSignal?.aborted).toBe(true);
    expect(continuedBeforeReport).toBe(true);
    expect(continues(harness.stub, "req-d")).toHaveLength(2);
    expect(harness.events.at(-1)).toMatchObject({
      type: "adyen_result",
      resultCode: "Authorised",
      reported: false,
    });
  });

  it("detach() waits for a details answer already paused to reach the page and be reported", async () => {
    let release!: () => void;
    harness = await arm({
      frames: KEY_FRAME,
      answer: answersByPath({ "/api/payments": [CHALLENGE] }),
      responseBodies: { "req-d": JSON.stringify({ resultCode: "Authorised" }) },
      adyenResult: (request) =>
        new Promise((resolve) => {
          release = () =>
            resolve({ outcome: "completed", resultCode: request.resultCode });
        }),
    });
    pause(harness.stub, "req-pay", ADVANCED);
    await settle(harness.stub, "req-pay");
    pause(harness.stub, "req-d", { url: MERCHANT_DETAILS, body: DETAILS_BODY });
    await waitFor(() => continues(harness!.stub, "req-d").length === 1, "d");
    answerPause(harness.stub, "req-d", MERCHANT_DETAILS);
    await waitFor(() => harness!.resultCalls.length === 1, "report started");
    let detached = false;
    const detaching = harness.detach().then(() => {
      detached = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(detached).toBe(false);
    release();
    await detaching;
    expect(harness.events.at(-1)).toMatchObject({
      type: "adyen_result",
      reported: true,
    });
  });
});

describe("Adyen ciphertexts an escape or a late parent would hide", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.detach();
    await harness?.stub.close();
    harness = undefined;
  });
  async function drain(id: string) {
    await settle(harness!.stub, id);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const last = failures(harness!).at(-1);
    return {
      method: settledWith(harness!.stub, id)?.method,
      reason:
        last?.type === "failed"
          ? (last as { reason: string }).reason
          : undefined,
      relayCalls: harness!.relayCalls.length,
    };
  }

  it("treats a JSON-escaped placeholder ciphertext and field name as an Adyen Pay", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const rawBody = JSON.stringify(ADVANCED.body)
      .replace(/\./g, "\\u002e")
      .replace("encryptedCardNumber", "\\u0065ncryptedCardNumber");
    expect(JSON.parse(rawBody)).toEqual(ADVANCED.body);
    pause(harness.stub, "escaped", {
      url: "https://outside.example/collect",
      rawBody,
    });
    expect(await drain("escaped")).toEqual({
      method: "Fetch.failRequest",
      reason: "destination_not_allowed",
      relayCalls: 0,
    });
  });

  it("refuses an observed ciphertext the relay could not swap byte for byte", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const json = JSON.stringify(ADVANCED.body);
    const rawBody = `dwfrm_adyPaydata_adyenStateData=${encodeURIComponent(json).replace(/\./g, "%2E")}`;
    pause(harness.stub, "encoded", {
      url: ADVANCED.url,
      rawBody,
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(await drain("encoded")).toEqual({
      method: "Fetch.failRequest",
      reason: "adyen_placeholder_unobserved",
      relayCalls: 0,
    });
  });

  it("refuses an escaped unobserved fifth ciphertext beside four observed ones", async () => {
    harness = await arm({ frames: KEY_FRAME });
    const unknown =
      "eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.UNKNOWN_CVC.aXY.Y2lwaGVy.dGFn";
    const rawBody = JSON.stringify({
      paymentMethod: PLACEHOLDER_BLOBS,
      extra: unknown,
    }).replace(unknown, unknown.replace(/\./g, "\\u002e"));
    pause(harness.stub, "unknown-escaped", { url: ADVANCED.url, rawBody });
    expect(await drain("unknown-escaped")).toEqual({
      method: "Fetch.failRequest",
      reason: "adyen_placeholder_unobserved",
      relayCalls: 0,
    });
  });
});
