import { eventUrl, inflightKey } from "./request-identity.js";
import { ChallengeFlow, type ChallengeRequest } from "./challenge-flow.js";
import {
  MAX_FORWARDED_HEADERS,
  profileHeader,
  pageHeader,
  adyenHeader,
  genericHeader,
  forwardedHeaders,
  invalidRuleHeader,
} from "./relay-headers.js";
import {
  type Session,
  isPageOrigin,
  type PausedRequest,
  type BodyReadFailure,
  postDataPlan,
  readBody,
  readPageOrigin,
  readPageUrl,
  frameTreeContains,
  frameTreeUrls,
  frameOrigin,
  topPageSession,
  parseAttachedTarget,
  parsePaused,
  parseTargetInfoChange,
  readStringField,
  headerValue,
  armFetch,
  continueRequest,
  readResponseBody,
  responseStage,
  failRequest,
  fulfillRequest,
  parseTargetInfos,
  readAttachedSessionId,
} from "./paused-request.js";
import { RelayTransfers, failAfter } from "./relay-transfers.js";
import { targets } from "./capture/request.js";
import { isCaptureOrigin } from "./capture/match.js";
import { CaptureRulesError } from "./capture/response.js";
import { loadRules, type EnrolledRules } from "./capture/attach.js";
import { heldRule, type CheckoutCapture } from "./capture/held.js";
import type {
  ProcessorProfileSelection,
  ProcessorEnvironment,
} from "./psp-handler.js";
import {
  ADYEN_BLOB_BINDING,
  ADYEN_WATCH_WORLD,
  adyenBlobWatchScript,
  hashObservedBlob,
  type AdyenEncryptedField,
} from "./adyen-blobs.js";
import { adyenHandler } from "./adyen-handler.js";
import { CdpCommandError, CdpConnection, type CdpEvent } from "./cdp.js";
import {
  isAdyenActionResult,
  paymentIdempotencyKey,
  type AdyenResultCode,
  type AdyenResultResponse,
  type RelayedHttpResponse,
  type RelayRequest,
  type RelayResponse,
} from "./contract.js";
import {
  ADYEN_CHECKOUT_ORIGINS,
  adyenCheckout,
  adyenClientKeysInRequest,
  adyenDetailsCall,
  adyenPaymentResult,
  isAdyenCheckoutUrl,
  textHoldsPlaceholderNumber,
  type HeldPlaceholder,
} from "./detect.js";
import { isTokenizerPost, recognisePsp } from "./handler-registry.js";
import { WIX_TOKENIZE_URL } from "./wix-handler.js";
import type { HandlerPorts } from "./psp-handler.js";
import { isRecord } from "./guards.js";
import { HandoverEvidence } from "./handover-report.js";
import { silentLogger, type PayLogger } from "./logger.js";
import {
  isRelayTimeout,
  RelayHttpError,
  RelayTimeoutError,
  type PaymentRelay,
} from "./relay.js";
import {
  TYPED_BINDING,
  typedWatchScript,
  placeholderHeldOrigin,
} from "./typed-watch.js";

export interface AttachOptions {
  /** Restrict held requests to one server-bound, same-origin test checkout. */
  capture?: CheckoutCapture;
  /**
   * Enroll this purchase in v2 recognition with the bound store origin and purchase mode.
   * If supplied, processorProfiles must include a tokenizer and environment in the returned plan.
   * For a Wix-only, Adyen-only or Shopify-only selection, omit rules rather than expanding the list.
   * Each attach fetches the request method, URL pattern, body format, browser source and field checks.
   * New layouts using supported checks need no SDK upgrade. A new browser action still requires SDK support.
   * GET rules can also match script loads. Navigating form submissions are not matched.
   * Every explicitly named tokenizer header is required. Page rules forward eligible
   * headers present on the request, including cookies, plus the verified origin.
   * A successful save can route a subsequent top-page request to the same processor.
   * Before a confirmed save, matching orders fail with retryable `save_pending` during
   * dispatch. Only a pre-send refusal or processor 4xx rules out that save. Uncertain
   * attempts keep orders blocked with `save_unknown` until a confirmed save.
   * Only the backend decides whether to send a relayed order.
   * An unknown check blocks that destination without disabling supported siblings.
   * Attach shortly before card entry: rules last at most five minutes and expired token requests fail with `destination_not_allowed`.
   * Wait for attach to resolve before entering the card. Relay attempts during enrollment fail closed.
   * Stop checkout if attach fails. For a retryable CaptureRulesError, call attachInterceptor again before card entry.
   * The SDK never retries the rules lookup automatically.
   */
  rules?: { pageOrigin: string; mode: ProcessorEnvironment };
  /** Restrict processor/environment pairs. Omission enables only backend-selected rules on enrolled purchases. An empty list permits none. */
  processorProfiles?: readonly ProcessorProfileSelection[];
  /** Add SDK-local request ordinals to events and relay options; never sent in the backend DTO. */
  requestCorrelation?: boolean;
  relay: PaymentRelay;
  /** The one placeholder the agent was given for this checkout. */
  placeholder: HeldPlaceholder;
  /**
   * Relay profile, for example `shopify-card-vault`. Omit it for any other
   * checkout: the relay sends the paused request to its own URL when that is
   * https to a public host, and finds the card fields by the placeholder's
   * values. Without a profile headers including `cookie` are forwarded, except
   * the connection's, `host`, `content-length`, and the browser's `sec-fetch-*`
   * and `sec-ch-*` hints. Oversized cookies lose known analytics pairs first;
   * cookies still exceeding the relay's value or header-count limit are omitted.
   */
  profileId?: string;
  /**
   * How long to wait for a terminal relay outcome before failing the paused
   * request. Defaults to 55 seconds. Identical pauses share one poll, including
   * the backoff. Enrolled requests must also match tab, page URL and forwarded headers.
   * `relay_in_progress`, a per-attempt timeout, a transport error, and HTTP
   * 502, 503, and 504 are posted again with the
   * same idempotency key until this deadline. Any other refusal fails the
   * request. `outcome: "unknown"` is not sent again. A relay that ignores
   * the abort signal still fails here. One waiter's timeout does not abort
   * a shared flight that another waiter still holds.
   */
  timeoutMs?: number;
  /**
   * How long to wait before asking one relay POST to abort. A custom
   * relay must honor the abort before another attempt can begin.
   * Defaults to 25 seconds, under the 30 second router limit. The total
   * wait is `timeoutMs`.
   */
  attemptTimeoutMs?: number;
  /**
   * How long to wait for a 3-D Secure response after a challenge starts.
   * Defaults to 600,000 milliseconds (10 minutes).
   */
  challengeTimeoutMs?: number;
  /** Defaults to a logger that discards every line. */
  logger?: PayLogger;
}

export type FailureReason =
  | "intercept_unavailable"
  | "unknown_session"
  | "handler_conflict"
  | "unreadable_body"
  | "detached"
  | "page_origin"
  | "unknown"
  | "timeout"
  | "network"
  | "save_pending"
  | "save_unknown"
  | "response_credential"
  | "headers_unrelayable"
  | "destination_not_allowed"
  | "unsupported_encrypted_checkout"
  | "adyen_client_key"
  | "adyen_placeholder_unobserved";

/**
 * Event `url` is the request origin (`scheme://host[:port]`) with any held
 * placeholder masked, `""` when unparseable, or the scheme (for example,
 * `about:`) for opaque origins. Path, query, fragment, and userinfo are never
 * included. Challenge `pageId` is the owning top-level CDP target ID,
 * captured at request receipt; absent when the owning page is unknown.
 */
export type InterceptorEvent = {
  requestOrdinal?: number;
  relayRequestOrdinal?: number;
} & (
  | { type: "challenge"; origin: string; pageId?: string }
  | {
      type: "challenge_prompt";
      kind: "app" | "code";
      attempt: 1 | 2;
      origin: string;
      pageId?: string;
    }
  | { type: "challenge_denied"; origin: string; pageId?: string }
  | { type: "challenge_ended"; origin: string; pageId?: string }
  | { type: "challenge_timeout"; origin: string; pageId?: string }
  | { type: "paused"; url: string; method: string; targetType: string }
  | { type: "relayed"; url: string; status: number }
  | { type: "relayed_unfulfilled"; url: string; status: number }
  /**
   * Adyen's final answer after 3-D Secure on a merchant's own
   * `/payments/details`, which the relay cannot see. `status` is the page's
   * HTTP status; `reported` is false when the backend did not take it.
   */
  | {
      type: "adyen_result";
      url: string;
      resultCode: AdyenResultCode;
      status: number;
      reported: boolean;
    }
  | {
      type: "refused";
      url: string;
      /** The relay's reason, or `unrecognized` when it cannot be shown safely. */
      reason: string;
      /** Missing when the relay did not send a boolean. The SDK does not invent one. */
      retryable?: boolean;
      /** Present only when the id passes the redaction checks. Not logged. */
      requestId?: string;
      /**
       * The relay's next step for the agent, for example to cancel and start a
       * new purchase. Missing when the relay sent none, or when it holds the
       * placeholder or a run of 13 or more digits. Not logged.
       */
      message?: string;
    }
  | {
      type: "failed";
      url: string;
      reason: FailureReason;
      /** Only for a stopped order while its matching save is pending. */
      retryable?: true;
      /** For an unrelayable required tokenizer header, its name only, never its value. */
      headerName?: string;
    }
  /**
   * Emitted by `detach()` when the placeholder number was typed into a field
   * and no request was held during the attach, as when a processor's script
   * encrypts the card in the page. `url` is the origin of the frame it was
   * typed in; `reported` is true when the backend answered the report, also
   * when it already had one for this placeholder.
   */
  | { type: "not_sent"; url: string; reported: boolean }
);

type PublicRefusal = Omit<
  Extract<InterceptorEvent, { type: "refused" }>,
  "type" | "url"
>;

export interface InterceptorHandle {
  detach(): Promise<void>;
  /** Supply only a checkout 3DS code received from the user. False means refused. */
  submitChallengeCode(pageId: string, code: string): Promise<boolean>;
  /** Subscribe to outcomes. Returns an unsubscribe function. */
  on(listener: (event: InterceptorEvent) => void): () => void;
}

/**
 * A browser CDP WebSocket URL (`ws://` or `wss://`) or DevTools discovery URL
 * (`http://` or `https://`), the same URLs Playwright's `connectOverCDP`
 * takes, or a Puppeteer browser or page that can provide one through
 * `wsEndpoint()`. Playwright's `Browser` and `Page` have no `wsEndpoint()`
 * (only its `BrowserServer` does, and that URL speaks Playwright's own
 * protocol, not CDP), so with Playwright pass the CDP URL instead. A URL with
 * any other scheme is refused before a connection opens. Browser Pay
 * always opens its own connection.
 */
export type InterceptorTarget =
  | string
  | { wsEndpoint(): string }
  | { browser(): { wsEndpoint(): string } | null }
  // Neither Puppeteer nor Playwright fits this shape today; it stays so
  // existing callers still compile.
  | { context(): { browser(): { wsEndpoint(): string } | null } | null };

const DEFAULT_ATTEMPT_TIMEOUT_MS = 25_000;
const DEFAULT_TIMEOUT_MS = 55_000;
const TARGET_FILTER = [{ type: "page" }, { type: "iframe" }];
const CHILD_FILTER = [{ type: "iframe" }];

const REASON_SHAPE = /^[a-z]+(_[a-z]+)*$/;
const REASON_MAX_LENGTH = 48;
const REQUEST_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
const SEPARATED_PAN = /^\d{13,19}$/;
const RAW_PAN_RUN = /\d{13,}/;

function publicReason(reason: string): string {
  return reason.length <= REASON_MAX_LENGTH && REASON_SHAPE.test(reason)
    ? reason
    : "unrecognized";
}

function publicRequestId(id: unknown, heldNumber: string): string | undefined {
  if (typeof id !== "string") return undefined;
  if (!REQUEST_ID_SHAPE.test(id)) return undefined;
  const collapsed = id.replace(/[_-]/g, "");
  const held = heldNumber.replace(/[^A-Za-z0-9]/g, "");
  if (held.length > 0 && collapsed.includes(held)) return undefined;
  if (SEPARATED_PAN.test(collapsed) || RAW_PAN_RUN.test(id)) return undefined;
  return id;
}

function publicMessage(
  message: unknown,
  heldNumber: string,
): string | undefined {
  if (typeof message !== "string" || message.length === 0) return undefined;
  if (textHoldsPlaceholderNumber(message, heldNumber)) return undefined;
  if (RAW_PAN_RUN.test(message)) return undefined;
  return message;
}

function publicRefusal(
  refusal: Extract<RelayResponse, { outcome: "refused" }>,
  heldNumber: string,
): PublicRefusal {
  const reason = refusal.reason;
  const retryable = refusal.retryable;
  const requestId = publicRequestId(refusal.requestId, heldNumber);
  const message = publicMessage(refusal.message, heldNumber);
  return {
    reason: publicReason(typeof reason === "string" ? reason : ""),
    ...(typeof retryable === "boolean" ? { retryable } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/** GET/HEAD with no body and no held number in the URL. Safe to continue immediately. */
function canContinueWithoutReading(
  method: string,
  url: string,
  hasBody: boolean,
  placeholderNumber: string,
): boolean {
  const verb = method.toUpperCase();
  if (verb !== "GET" && verb !== "HEAD") return false;
  if (hasBody) return false;
  return !textHoldsPlaceholderNumber(url, placeholderNumber);
}

/**
 * Captcha widgets and the session solver. Holding them on Fetch or the
 * debugger stalls the solver past its own timeout.
 */
function isSolverTraffic(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "hcaptcha.com" ||
    host.endsWith(".hcaptcha.com") ||
    host === "recaptcha.net" ||
    host.endsWith(".recaptcha.net") ||
    host === "challenges.cloudflare.com" ||
    host === "anchorbrowser.io" ||
    host.endsWith(".anchorbrowser.io")
  ) {
    return true;
  }
  return parsed.pathname.toLowerCase().includes("/recaptcha/");
}

// Blank frames stay armed. Disarming about:blank and arming again on the
// next URL drops the navigation that leaves the blank document.
function shouldArm(session: Session): boolean {
  return !isHandsOffTarget(session);
}

function isHandsOffTarget(session: Session): boolean {
  if (
    session.type === "worker" ||
    session.type === "shared_worker" ||
    session.type === "service_worker"
  ) {
    return true;
  }
  if (session.url.startsWith("chrome-extension:")) return true;
  return isSolverTraffic(session.url);
}

type InflightPhase =
  | { status: "open" }
  | { status: "continuing"; done: Promise<void> }
  | { status: "done" };

interface Inflight {
  requestOrdinal: number;
  relayRequestOrdinal?: number;
  key: string;
  sessionId: string;
  requestId: string;
  phase: InflightPhase;
  challenge?: ChallengeRequest;
}

/** `exact`: the text is the body's bytes, not a lossy decoding of them. */
type HeldRead =
  | { kind: "unreadable" }
  | { kind: "miss"; body: string; exact: boolean }
  | { kind: "held"; body: string; exact: boolean };

interface AdyenChallenge {
  readonly clientKey: string;
  /** The idempotency key of the Pay whose answer opened it. */
  readonly payKey: string;
  /** Deliveries of the opening Pay answer to the page still in progress. */
  fulfilling: number;
  /** Whether one delivery of the opening Pay answer reached the page. */
  delivered: boolean;
}

/** A challenge a relayed Pay answer opened, before the page has it. */
interface OpeningChallenge {
  page: string;
  checkout: string;
  challenge: AdyenChallenge;
}

type Decision =
  | { action: "continue" }
  | { action: "awaitAdyenResult"; challenge: AdyenChallenge }
  | { action: "fail"; reason: FailureReason; headerName?: string }
  | { action: "refused"; refusal: PublicRefusal }
  | {
      action: "relayed";
      response: RelayedHttpResponse;
      opening?: OpeningChallenge;
    };

type SettleAction = "continue" | "continueForAnswer" | "fail";

/**
 * How a relayed answer's hand-off to the page ended: Chrome took it, refused
 * it with a CDP error, or never confirmed either way (it may have it).
 */
type Fulfilment = "fulfilled" | "refused" | "unconfirmed";

interface AdyenDetailsWatch {
  url: string;
  sessionId: string;
  challenge: AdyenChallenge;
  redirectNetworkId?: string;
}

type Listener = (event: InterceptorEvent) => void;

export async function attachInterceptor(
  target: InterceptorTarget,
  options: AttachOptions,
): Promise<InterceptorHandle> {
  assertAttachOptions(options);
  let enrolled: EnrolledRules | undefined;
  if (options.rules !== undefined) {
    options = {
      ...options,
      placeholder: { ...options.placeholder },
      rules: { ...options.rules },
      processorProfiles: options.processorProfiles?.map((pair) => ({
        ...pair,
      })),
    };
    enrolled = await loadRules(options);
  }
  if (options.capture !== undefined) {
    // Identical pauses share one flight, so the checkout, placeholder and
    // rule must remain identical even if the caller mutates its options.
    options = {
      ...options,
      placeholder: { ...options.placeholder },
      capture: structuredClone(options.capture),
    };
  }
  const connection = await CdpConnection.connect(resolveCdpUrl(target));
  try {
    return await new PaymentInterceptor(connection, options, enrolled).start();
  } catch (error) {
    connection.close();
    throw error;
  }
}

class PaymentInterceptor {
  private readonly sessions = new Map<string, Session>();
  private capturePage: Session | null | undefined;
  private readonly byTarget = new Map<string, Session>();
  private readonly enabledSessions = new Set<string>();
  private readonly transfers: RelayTransfers;
  private readonly listeners = new Set<Listener>();
  private requestSequence = 0;
  private readonly inflight = new Map<string, Inflight>();
  private readonly watchFrames = new Map<string, Map<number, string>>();
  private readonly handlerUnknownKeys = new Map<string, Set<string>>();
  // Closing a tab removes its right to relay, not the purchase-wide block on direct orders.
  private readonly saves = new Map<
    string,
    { pending: number; unknown: boolean; succeeded: boolean }
  >();
  private readonly successfulSaves = new Map<string, Set<string>>();
  private readonly loggedRefusals = new Set<string>();
  private readonly pendingArms = new Set<Promise<void>>();
  /** Every client key Adyen's own requests named: frame URLs and paused requests. */
  private readonly adyenClientKeys = new Set<string>();
  /** Per session, the client keys its own frames' URLs named. Used only for a Pay in the same tab. */
  private readonly adyenFrameKeys = new Map<string, Set<string>>();
  /**
   * Open 3-D Secure challenges, by page session, checkout and Pay
   * idempotency key: each relayed payment answering a 3-D Secure code adds
   * one, identical Pays sharing one relay answer share it, and a details
   * call's final code closes its admitted challenge. Merchant routes on one
   * origin share a checkout key; a stale answer must not close a newer
   * challenge.
   */
  private readonly adyenAwaiting3ds = new Map<
    string,
    Map<string, Map<string, AdyenChallenge>>
  >();
  /** Merchant `/payments/details` calls whose answer is still to come, by inflight key. */
  private readonly adyenDetailsWatches = new Map<string, AdyenDetailsWatch>();
  /** Answers being read, handed to the page and reported; detach() waits for them. */
  private readonly answers = new Set<Promise<void>>();
  private adyenSeen = false;
  private unsupportedEncryptedCheckoutWarned = false;
  /** Per tab, the latest sha256 hex per field its secured fields encrypted. Never the blob. */
  private readonly adyenBlobHashes = new Map<
    string,
    Map<AdyenEncryptedField, string>
  >();
  private readonly watchedSessions = new Map<string, Promise<void>>();
  /** Per session, the ids of execution contexts in the watch world. */
  private readonly watchContexts = new Map<string, Set<number>>();
  private readonly processorProfiles: readonly ProcessorProfileSelection[];
  private readonly handover = new HandoverEvidence();
  private readonly timeoutMs: number;
  private readonly attemptTimeoutMs: number;
  private readonly logger: PayLogger;
  private backlog: InterceptorEvent[] | null = [];
  private buffering = true;
  private closed = false;
  private readonly challengeFlow: ChallengeFlow;
  constructor(
    private readonly connection: CdpConnection,
    private readonly options: AttachOptions,
    private readonly enrolled?: EnrolledRules,
  ) {
    this.challengeFlow = new ChallengeFlow(
      connection,
      this.sessions,
      options,
      (event) => this.emit(event),
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.attemptTimeoutMs =
      options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    this.transfers = new RelayTransfers(options, this.attemptTimeoutMs);
    this.logger = options.logger ?? silentLogger;
    this.processorProfiles = (options.processorProfiles ?? []).map((pair) => ({
      ...pair,
    }));
  }

  private processorSelected(
    profileId: string,
    environment: ProcessorEnvironment,
  ): boolean {
    return this.processorProfiles.some(
      (pair) =>
        pair.profileId === profileId && pair.environment === environment,
    );
  }

  private get number(): string {
    return this.options.placeholder.number;
  }

  async start(): Promise<InterceptorHandle> {
    this.connection.onEvent((event) => this.dispatch(event));
    this.connection.onClose(() => this.clearChallenges());
    await this.connection.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: TARGET_FILTER,
    });
    await this.connection
      .send("Target.setDiscoverTargets", { discover: true })
      .catch(() => {});
    await this.attachExistingFrames();
    await Promise.all([...this.pendingArms]);
    if (this.enrolled && Date.now() >= this.enrolled.expiresAt)
      throw new CaptureRulesError(false);
    this.buffering = false;
    return {
      on: (listener) => this.subscribe(listener),
      detach: () => this.detach(),
      submitChallengeCode: (pageId, code) =>
        this.challengeFlow.submit(pageId, code),
    };
  }

  private dispatch(event: CdpEvent): void {
    if (event.method === "Fetch.requestPaused") {
      this.onPaused(event);
      return;
    }
    if (this.closed) return;
    if (event.method === "Target.attachedToTarget") this.onAttached(event);
    else if (event.method === "Target.detachedFromTarget")
      this.onDetached(event);
    else if (event.method.startsWith("Page.frame")) {
      this.onFrameNavigated(event);
      this.challengeFlow.onFrame(event);
    } else if (event.method === "Target.targetInfoChanged") {
      this.onTargetInfoChanged(event);
    } else if (event.method === "Network.requestWillBeSent") {
      this.onRequestWillBeSent(event);
    } else if (
      event.method === "Network.loadingFinished" ||
      event.method === "Network.loadingFailed"
    ) {
      this.onNetworkCompletion(event);
    } else if (event.method === "Runtime.bindingCalled") {
      this.onBindingCalled(event);
    } else if (event.method.startsWith("Runtime.executionContext")) {
      this.onExecutionContextChange(event);
    }
  }

  private onAttached(event: CdpEvent): void {
    const params = parseAttachedTarget(event.params);
    if (!params) return;
    const sessionId = params.sessionId;
    const info = params.targetInfo;
    if (this.byTarget.get(info.targetId)?.sessionId === sessionId) {
      void this.resumeIfWaiting(sessionId, params.waitingForDebugger);
      return;
    }
    if (this.byTarget.has(info.targetId)) {
      // setAutoAttach already owns this target. A second session would pause
      // every request twice.
      void this.resumeIfWaiting(sessionId, params.waitingForDebugger).then(() =>
        this.connection
          .send("Target.detachFromTarget", { sessionId })
          .catch(() => {}),
      );
      return;
    }
    const session = this.trackSession({
      sessionId,
      targetId: info.targetId,
      type: info.type,
      url: info.url,
      fetchEnabled: false,
      ...(event.sessionId ? { parentSessionId: event.sessionId } : {}),
    });
    const arm = (async () => {
      if (info.type === "page" || info.type === "iframe") {
        await this.autoAttachChildren(sessionId);
      }
      await this.enableSession(session.sessionId, params.waitingForDebugger);
    })();
    this.pendingArms.add(arm);
    void arm.finally(() => {
      this.pendingArms.delete(arm);
    });
  }

  private onDetached(event: CdpEvent): void {
    const sessionId = readStringField(event.params, "sessionId");
    if (!sessionId) return;
    this.challengeFlow.onDetach(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.enabledSessions.delete(sessionId);
    this.watchedSessions.delete(sessionId);
    this.watchContexts.delete(sessionId);
    this.watchFrames.delete(sessionId);
    this.adyenBlobHashes.delete(sessionId);
    this.adyenFrameKeys.delete(sessionId);
    if (this.byTarget.get(session.targetId) === session) {
      this.byTarget.delete(session.targetId);
    }
    for (const [key, watch] of this.adyenDetailsWatches) {
      if (watch.sessionId === sessionId) this.adyenDetailsWatches.delete(key);
    }
    this.adyenAwaiting3ds.delete(sessionId);
    this.successfulSaves.delete(sessionId);
  }

  private onTargetInfoChanged(event: CdpEvent): void {
    const info = parseTargetInfoChange(event.params);
    if (!info) return;
    const session = this.byTarget.get(info.targetId);
    if (!session) return;
    session.url = info.url;
    this.noteAdyenCheckout(info.url);
    if (!shouldArm(session)) {
      this.disarm(session);
      return;
    }
    if (!session.fetchEnabled) {
      void this.armOrClose(session)
        .then((armed) => {
          if (armed) return this.watchAdyenBlobs(session, false);
        })
        .catch((error) =>
          this.logStepFailure("watchAdyenBlobs", error, session),
        );
    }
  }

  private disarm(session: Session): void {
    if (session.fetchEnabled) {
      session.fetchEnabled = false;
      void this.connection
        .send("Fetch.disable", {}, session.sessionId)
        .catch(() => {});
    }
    void this.resumeIfWaiting(session.sessionId, true);
  }

  private async enableSession(
    sessionId: string,
    waitingForDebugger: boolean,
  ): Promise<void> {
    if (this.enabledSessions.has(sessionId)) {
      await this.resumeIfWaiting(sessionId, waitingForDebugger);
      return;
    }
    this.enabledSessions.add(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session || !shouldArm(session)) {
      await this.resumeIfWaiting(sessionId, waitingForDebugger);
      return;
    }
    // Fetch has to be on before the target runs, or the card iframe can post
    // before we are listening.
    const armed = await this.armOrClose(session);
    if (!armed) return;
    await this.watchAdyenBlobs(session, waitingForDebugger);
    await this.resumeIfWaiting(sessionId, waitingForDebugger);
  }

  /**
   * Installs the passive secured-fields listener before the target runs, and
   * in the current document when the target was already running. A target
   * where this fails cannot supply the hashes, so its Adyen Pay fails closed.
   */
  private watchAdyenBlobs(
    session: Session,
    waitingForDebugger: boolean,
  ): Promise<void> {
    const { sessionId } = session;
    if (this.closed || this.sessions.get(sessionId) !== session) {
      return Promise.resolve();
    }
    const existing = this.watchedSessions.get(sessionId);
    if (existing) return existing;
    const install = this.installAdyenBlobWatcher(session, waitingForDebugger);
    this.watchedSessions.set(sessionId, install);
    return install;
  }

  private async installAdyenBlobWatcher(
    session: Session,
    waitingForDebugger: boolean,
  ): Promise<void> {
    const { sessionId } = session;
    const script = adyenBlobWatchScript() + typedWatchScript(this.number);
    // Runtime.enable reports existing documents' main-world contexts,
    // including same-target frames that Page's new-document hook cannot reach
    // retroactively. Each gives the frame to open a watch world in.
    const contexts = new Map<number, string>();
    const stopCollecting = this.connection.onEvent((event) => {
      if (event.sessionId !== sessionId || !isRecord(event.params)) return;
      if (event.method === "Runtime.executionContextCreated") {
        const context = event.params.context;
        if (
          isRecord(context) &&
          typeof context.id === "number" &&
          isRecord(context.auxData) &&
          context.auxData.isDefault === true &&
          typeof context.auxData.frameId === "string"
        ) {
          contexts.set(context.id, context.auxData.frameId);
        }
      } else if (event.method === "Runtime.executionContextDestroyed") {
        if (typeof event.params.executionContextId === "number") {
          contexts.delete(event.params.executionContextId);
        }
      } else if (event.method === "Runtime.executionContextsCleared") {
        contexts.clear();
      }
    });
    try {
      // Chromium runs new-document scripts only with Page enabled, and installs
      // a binding in new contexts and reports its calls only with Runtime
      // enabled (checked on headless Chromium; either alone observes nothing).
      for (const method of ["Page.enable", "Runtime.enable"]) {
        await this.swallowStep(
          this.connection.send(method, {}, sessionId),
          method,
          session,
        );
      }
      if (!waitingForDebugger) await this.noteLoadedFrames(session);
      await this.swallowStep(
        this.connection.send(
          "Runtime.addBinding",
          { name: ADYEN_BLOB_BINDING, executionContextName: ADYEN_WATCH_WORLD },
          sessionId,
        ),
        "Runtime.addBinding",
        session,
      );
      await this.swallowStep(
        this.connection.send(
          "Runtime.addBinding",
          { name: TYPED_BINDING, executionContextName: ADYEN_WATCH_WORLD },
          sessionId,
        ),
        "Runtime.addBinding",
        session,
      );
      await this.swallowStep(
        this.connection.send(
          "Page.addScriptToEvaluateOnNewDocument",
          { source: script, worldName: ADYEN_WATCH_WORLD },
          sessionId,
        ),
        "Page.addScriptToEvaluateOnNewDocument",
        session,
      );
      const frameIds = new Set(contexts.values());
      // A target's id is its root frame's id.
      if (frameIds.size === 0 && !waitingForDebugger) {
        frameIds.add(session.targetId);
      }
      for (const frameId of frameIds) {
        const world = await this.swallowStep(
          this.connection.send(
            "Page.createIsolatedWorld",
            { frameId, worldName: ADYEN_WATCH_WORLD },
            sessionId,
          ),
          "Page.createIsolatedWorld",
          session,
        );
        if (!isRecord(world) || typeof world.executionContextId !== "number") {
          continue;
        }
        const contextId = world.executionContextId;
        await this.swallowStep(
          this.connection.send(
            "Runtime.evaluate",
            { expression: script, contextId, returnByValue: true },
            sessionId,
          ),
          "Runtime.evaluate",
          session,
        );
      }
    } finally {
      stopCollecting();
    }
  }

  /**
   * An iframe in its page's process has no target of its own, and its request
   * was made before a late attach. The browser reports these URLs from
   * navigations it committed, so page script cannot set one to Adyen's host.
   * `Page` is enabled first, so a frame still loading arrives as
   * `Page.frameNavigated`.
   */
  private async noteLoadedFrames(session: Session): Promise<void> {
    const result = await this.swallowStep(
      this.connection.send("Page.getFrameTree", {}, session.sessionId),
      "Page.getFrameTree",
      session,
    );
    if (!isRecord(result)) return;
    for (const url of frameTreeUrls(result.frameTree)) {
      this.noteAdyenFrame(session.sessionId, url);
    }
  }

  private onFrameNavigated(event: CdpEvent): void {
    if (event.method !== "Page.frameNavigated") return;
    const session = this.sessions.get(event.sessionId ?? "");
    if (!session) return;
    if (!isRecord(event.params) || !isRecord(event.params.frame)) return;
    const { id, url } = event.params.frame;
    // A target's id is its root frame's id: its old document's frames are gone.
    if (id === session.targetId) this.adyenFrameKeys.delete(session.sessionId);
    if (typeof url === "string") this.noteAdyenFrame(session.sessionId, url);
  }

  private noteAdyenFrame(sessionId: string, url: string): void {
    if (!isAdyenCheckoutUrl(url)) return;
    this.adyenSeen = true;
    const keys = this.adyenFrameKeys.get(sessionId) ?? new Set<string>();
    for (const key of adyenClientKeysInRequest(url)) keys.add(key);
    this.adyenFrameKeys.set(sessionId, keys);
  }

  /** Tracks the watch world's contexts, the only ones the binding is in. */
  private onExecutionContextChange(event: CdpEvent): void {
    const sessionId = event.sessionId;
    if (!sessionId || !this.sessions.has(sessionId)) return;
    if (!isRecord(event.params)) return;
    if (event.method === "Runtime.executionContextCreated") {
      const context = event.params.context;
      if (
        !isRecord(context) ||
        typeof context.id !== "number" ||
        context.name !== ADYEN_WATCH_WORLD
      ) {
        return;
      }
      const ids = this.watchContexts.get(sessionId) ?? new Set<number>();
      ids.add(context.id);
      if (
        isRecord(context.auxData) &&
        typeof context.auxData.frameId === "string"
      ) {
        const frames =
          this.watchFrames.get(sessionId) ?? new Map<number, string>();
        frames.set(context.id, context.auxData.frameId);
        this.watchFrames.set(sessionId, frames);
      }
      this.watchContexts.set(sessionId, ids);
    } else if (event.method === "Runtime.executionContextDestroyed") {
      const id = event.params.executionContextId;
      if (typeof id === "number") {
        this.watchContexts.get(sessionId)?.delete(id);
        this.watchFrames.get(sessionId)?.delete(id);
      }
    } else if (event.method === "Runtime.executionContextsCleared") {
      this.watchContexts.delete(sessionId);
      this.watchFrames.delete(sessionId);
    }
  }

  private onBindingCalled(event: CdpEvent): void {
    if (!isRecord(event.params)) return;
    const typed = event.params.name === TYPED_BINDING;
    if (!typed && event.params.name !== ADYEN_BLOB_BINDING) return;
    const contextId = event.params.executionContextId;
    if (typeof contextId !== "number") return;
    if (!this.watchContexts.get(event.sessionId ?? "")?.has(contextId)) return;
    if (typed) {
      const session = this.sessions.get(event.sessionId ?? "");
      if (session) {
        this.handover.noteTyped(
          this.connection,
          session,
          contextId,
          this.sessions.values(),
        );
      }
      return;
    }
    const observed = hashObservedBlob(event.params.payload);
    if (!observed) return;
    const page = this.pageOf(event.sessionId ?? "");
    const hashes =
      this.adyenBlobHashes.get(page) ?? new Map<AdyenEncryptedField, string>();
    hashes.set(observed.field, observed.hash);
    this.adyenBlobHashes.set(page, hashes);
  }

  private async armOrClose(session: Session): Promise<boolean> {
    const failure = await armFetch(this.connection, session);
    if (!failure) return true;
    if (this.closed) return false;
    this.logStepFailure("Fetch.enable", failure, session);
    this.emit({
      type: "failed",
      url: session.url,
      reason: "intercept_unavailable",
    });
    await this.swallowStep(
      this.connection.send("Target.closeTarget", {
        targetId: session.targetId,
      }),
      "Target.closeTarget",
      session,
    );
    return false;
  }

  private logStepFailure(
    method: string,
    error: unknown,
    target?: { type: string; url: string },
  ): void {
    if (this.closed) return;
    const failed = error instanceof CdpCommandError ? error : undefined;
    const targetType =
      target?.type === "page" || target?.type === "iframe"
        ? target.type
        : undefined;
    const code = failed?.code;
    this.safeWarn("browser step failed", {
      method,
      ...(code !== undefined ? { code } : {}),
      timedOut: failed?.timedOut ?? false,
      ...(targetType ? { targetType } : {}),
      ...(target ? { origin: eventUrl(target.url, this.number) } : {}),
    });
  }

  private safeWarn(
    message: string,
    fields?: Parameters<PayLogger["warn"]>[1],
  ): void {
    try {
      void Promise.resolve(this.logger.warn(message, fields)).catch(() => {});
    } catch {
      // A logger must not change control flow.
    }
  }

  private async swallowStep<T>(
    pending: Promise<T>,
    method: string,
    target?: { type: string; url: string },
  ): Promise<T | undefined> {
    try {
      return await pending;
    } catch (error) {
      this.logStepFailure(method, error, target);
      return undefined;
    }
  }

  private async autoAttachChildren(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    await this.swallowStep(
      this.connection.send(
        "Target.setAutoAttach",
        {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
          filter: CHILD_FILTER,
        },
        sessionId,
      ),
      "Target.setAutoAttach",
      session,
    );
  }

  private async resumeIfWaiting(
    sessionId: string,
    waitingForDebugger: boolean,
  ): Promise<void> {
    if (!waitingForDebugger) return;
    const session = this.sessions.get(sessionId);
    await this.swallowStep(
      this.connection.send("Runtime.runIfWaitingForDebugger", {}, sessionId),
      "Runtime.runIfWaitingForDebugger",
      session,
    );
  }

  private async attachExistingFrames(): Promise<void> {
    const listed = await this.swallowStep(
      this.connection.send("Target.getTargets"),
      "Target.getTargets",
    );
    const frames = parseTargetInfos(listed).filter(
      (info) => info.type === "iframe" && !this.byTarget.has(info.targetId),
    );
    const parents = new Map<string, string>();
    const pages = [...this.sessions.values()].filter(
      (session) => session.type === "page",
    );
    // Root-level recovery loses the attaching parent's session. CDP frame ids
    // identify iframe targets in the owning page's tree, including nested ones.
    if (frames.length > 0 && pages.length > 1) {
      for (const page of pages) {
        const tree = await this.swallowStep(
          this.connection.send("Page.getFrameTree", {}, page.sessionId),
          "Page.getFrameTree",
          page,
        );
        for (const frame of frames) {
          if (
            isRecord(tree) &&
            frameTreeContains(tree.frameTree, frame.targetId)
          ) {
            parents.set(frame.targetId, page.sessionId);
          }
        }
      }
    }
    for (const info of frames) {
      if (this.byTarget.has(info.targetId)) continue;
      const attached = await this.swallowStep(
        this.connection.send("Target.attachToTarget", {
          targetId: info.targetId,
          flatten: true,
        }),
        "Target.attachToTarget",
        { type: info.type, url: info.url },
      );
      const sessionId = readAttachedSessionId(attached);
      if (!sessionId) continue;
      const parentSessionId =
        parents.get(info.targetId) ??
        (pages.length === 1 ? pages[0].sessionId : undefined);
      const existing = this.sessions.get(sessionId);
      if (existing) {
        existing.parentSessionId ??= parentSessionId;
        continue;
      }
      const session = this.trackSession({
        sessionId,
        targetId: info.targetId,
        type: "iframe",
        url: info.url,
        fetchEnabled: false,
        ...(parentSessionId ? { parentSessionId } : {}),
      });
      await this.autoAttachChildren(sessionId);
      await this.enableSession(session.sessionId, false);
    }
  }

  private trackSession(session: Session): Session {
    this.noteAdyenCheckout(session.url);
    if (this.options.capture !== undefined && session.type === "page") {
      // Managed checkout owns one exclusive page. A replacement tab must
      // never inherit the original page's binding, even on the same origin.
      this.capturePage = this.capturePage === undefined ? session : null;
    }
    this.sessions.set(session.sessionId, session);
    this.byTarget.set(session.targetId, session);
    return session;
  }

  private ownsCapture(sessionId: string): boolean {
    const owner = topPageSession(this.sessions, sessionId, "strict");
    return (
      !!owner &&
      !!this.capturePage &&
      this.sessions.get(owner) === this.capturePage
    );
  }

  private onPaused(event: CdpEvent): void {
    this.handover.noteRequest(event.params);
    const sessionId = event.sessionId;
    const parsed = parsePaused(event.params);
    if (!sessionId || !parsed) return;
    const { requestId, request } = parsed;
    const response = responseStage(event.params);
    if (response) {
      const answer = this.onDetailsAnswer(
        sessionId,
        requestId,
        response.status,
        response.redirect,
        request.networkId,
      );
      this.answers.add(answer);
      void answer.finally(() => this.answers.delete(answer));
      return;
    }
    if (!this.sessions.has(sessionId)) {
      void failRequest(this.connection, sessionId, requestId);
      this.emit({
        type: "failed",
        url: request.url,
        reason: "unknown_session",
        ...(this.options.requestCorrelation
          ? { requestOrdinal: ++this.requestSequence }
          : {}),
      });
      return;
    }
    const redirectedRequestId = readStringField(
      event.params,
      "redirectedRequestId",
    );
    const previousKey = redirectedRequestId
      ? inflightKey(sessionId, redirectedRequestId)
      : undefined;
    const watch = previousKey
      ? this.adyenDetailsWatches.get(previousKey)
      : undefined;
    if (watch && previousKey) {
      this.adyenDetailsWatches.delete(previousKey);
      delete watch.redirectNetworkId;
    }
    const redirectWatch =
      watch && isPageOrigin(request.url, new URL(watch.url).origin)
        ? watch
        : undefined;
    this.noteAdyenRequest(request);
    const key = inflightKey(sessionId, requestId);
    if (this.inflight.has(key)) return;
    const entry: Inflight = {
      key,
      sessionId,
      requestId,
      requestOrdinal: ++this.requestSequence,
      phase: { status: "open" },
      challenge: this.challengeFlow.reserveChallenge(request, sessionId),
    };
    this.inflight.set(key, entry);
    if (
      !redirectWatch &&
      canContinueWithoutReading(
        request.method,
        request.url,
        postDataPlan(request) !== "empty",
        this.number,
      ) &&
      // A GET may carry encrypted fields in its query with no clear placeholder.
      !this.enrolled?.rules.some((rule) => targets(rule, request)) &&
      !this.enrolled?.unsupportedDestinations.some((route) =>
        targets(route, request),
      )
    ) {
      void this.settle(entry, "continue");
      return;
    }
    void this.handlePaused(entry, request, redirectWatch);
  }

  private async handlePaused(
    entry: Inflight,
    request: PausedRequest,
    redirectWatch?: AdyenDetailsWatch,
  ): Promise<void> {
    try {
      const decision = await this.decide(entry, request, redirectWatch);
      if (redirectWatch && decision.action === "continue") {
        this.adyenDetailsWatches.set(entry.key, redirectWatch);
        const continued = await this.settle(entry, "continueForAnswer");
        if (!continued) this.adyenDetailsWatches.delete(entry.key);
      } else {
        await this.apply(entry, request.url, decision);
      }
    } catch {
      this.challengeFlow.resolveChallenge(entry, undefined);
      await this.settle(entry, "fail");
      this.emit({
        type: "failed",
        url: request.url,
        reason: "network",
        ...this.requestCorrelation(entry),
      });
    }
  }

  private handlerPorts(sessionId: string): HandlerPorts {
    return {
      profileSelected: (profileId, environment) =>
        this.processorSelected(profileId, environment),
      profileRelayed: (profileId) =>
        this.successfulSaves.get(this.pageOf(sessionId))?.has(profileId) ===
        true,
      widgetOrigin: async (frameId) => {
        const result = await this.connection.send(
          "Page.getFrameTree",
          {},
          sessionId,
        );
        return isRecord(result)
          ? frameOrigin(result.frameTree, frameId)
          : undefined;
      },
      frameInSession: async (frameId) => {
        const session = this.sessions.get(sessionId);
        if (!session) return false;
        if (session.type === "iframe" && frameId === session.targetId)
          return true;
        const result = await this.connection
          .send("Page.getFrameTree", {}, sessionId)
          .catch(() => null);
        const tree =
          isRecord(result) && isRecord(result.frameTree)
            ? result.frameTree
            : undefined;
        return Boolean(
          tree &&
          Array.isArray(tree.childFrames) &&
          tree.childFrames.some((child) => frameTreeContains(child, frameId)),
        );
      },
      placeholderOrigin: async (frameId) => {
        for (const [contextId, observedFrame] of this.watchFrames.get(
          sessionId,
        ) ?? []) {
          if (observedFrame !== frameId) continue;
          const origin = await placeholderHeldOrigin(
            this.connection,
            sessionId,
            contextId,
          );
          if (
            this.watchFrames.get(sessionId)?.get(contextId) === frameId &&
            origin
          )
            return origin;
        }
        return undefined;
      },
    };
  }

  private async decide(
    entry: Inflight,
    request: PausedRequest,
    redirectWatch?: AdyenDetailsWatch,
  ): Promise<Decision> {
    const read = await this.readHeld(
      entry.sessionId,
      request,
      entry.requestOrdinal,
    );
    this.challengeFlow.resolveChallenge(
      entry,
      read.kind === "unreadable" || !entry.challenge
        ? undefined
        : this.challengeFlow.readChallenge(request, read.body),
    );
    if (read.kind === "unreadable") {
      return { action: "fail", reason: "unreadable_body" };
    }
    if (
      this.enrolled?.unsupportedDestinations.some((route) =>
        targets(route, request),
      )
    )
      return { action: "fail", reason: "destination_not_allowed" };
    const tokenRule = this.enrolled?.rules.find((rule) =>
      targets(rule, request),
    );
    const after =
      tokenRule?.source.kind === "after" ? tokenRule.source : undefined;
    if (after) {
      // A continuation is never a generic card request, even before the save.
      if (read.kind === "held" || redirectWatch)
        return { action: "fail", reason: "destination_not_allowed" };
      const page = topPageSession(this.sessions, entry.sessionId, "strict");
      if (!page) return { action: "fail", reason: "destination_not_allowed" };
      const save = this.saves.get(after.rule);
      if (!save?.succeeded) {
        if (save?.unknown) return { action: "fail", reason: "save_unknown" };
        if (save?.pending) return { action: "fail", reason: "save_pending" };
        return { action: "continue" };
      }
      if (!this.successfulSaves.get(page)?.has(after.rule))
        return { action: "fail", reason: "destination_not_allowed" };
      const result = await this.connection.send("Page.getFrameTree", {}, page);
      if (
        page !== entry.sessionId ||
        !request.frameId ||
        !isRecord(result) ||
        !isRecord(result.frameTree) ||
        !isRecord(result.frameTree.frame) ||
        result.frameTree.frame.id !== request.frameId
      )
        return { action: "fail", reason: "destination_not_allowed" };
    }
    // A served destination owns its field checks, even for names used by Adyen.
    const adyen =
      !tokenRule &&
      read.kind === "miss" &&
      adyenHandler.recognise(
        read.body,
        this.adyenBlobHashes.get(this.pageOf(entry.sessionId))?.values() ?? [],
        request.url,
      );
    const handler =
      !adyen && !redirectWatch
        ? await recognisePsp(
            {
              url: request.url,
              method: request.method,
              body: read.body,
              contentType: headerValue(request.headers, "content-type"),
              frameId: request.frameId,
              resourceType: request.resourceType,
              placeholderDigits: this.number,
              observedHashes: [
                ...(this.adyenBlobHashes
                  .get(this.pageOf(entry.sessionId))
                  ?.values() ?? []),
              ],
            },
            this.handlerPorts(entry.sessionId),
            this.enrolled?.handlers,
          )
        : { kind: "none" as const };
    const tokenMatch =
      handler.kind === "matched" && tokenRule?.profileId === handler.profileId;
    if (handler.kind === "unproven" || (after && !tokenMatch))
      return { action: "fail", reason: "destination_not_allowed" };
    if (handler.kind === "refused")
      return { action: "fail", reason: "handler_conflict" };
    if (
      handler.kind === "matched" &&
      !(tokenMatch && this.options.processorProfiles === undefined) &&
      !this.processorSelected(handler.profileId, handler.recognised.environment)
    )
      return { action: "fail", reason: "unsupported_encrypted_checkout" };
    if (
      this.enrolled &&
      handler.kind === "none" &&
      !adyen &&
      !redirectWatch &&
      isTokenizerPost(request.method, request.url)
    )
      return { action: "fail", reason: "destination_not_allowed" };
    // A watched redirect already belongs to its original challenge.
    const details =
      read.kind === "miss" &&
      !adyen &&
      handler.kind === "none" &&
      !redirectWatch
        ? this.openDetailsCall(entry.sessionId, request)
        : undefined;
    if (details && !details.relay) {
      return { action: "awaitAdyenResult", challenge: details.challenge };
    }
    if (read.kind === "miss" && !adyen && handler.kind === "none" && !details) {
      return { action: "continue" };
    }
    // Bytes that aren't UTF-8 were replaced when read: relaying the text would change them.
    if (!read.exact) {
      this.reportBodyFailure(
        request,
        "text_not_exact",
        "after_match",
        entry.requestOrdinal,
      );
      return { action: "fail", reason: "unreadable_body" };
    }
    if (this.closed) return { action: "fail", reason: "detached" };
    const targetType = this.sessions.get(entry.sessionId)?.type ?? "";
    this.handover.held = true;
    this.emit({
      type: "paused",
      ...this.requestCorrelation(entry),
      url: request.url,
      method: request.method,
      targetType,
    });
    // Resolved once, so pageUrl comes from the page that gave pageOrigin.
    const pageSessionId = topPageSession(this.sessions, entry.sessionId);
    const pageOrigin = await readPageOrigin(
      this.connection,
      this.sessions,
      entry.sessionId,
      pageSessionId,
    );
    if (!pageOrigin || this.closed) {
      return {
        action: "fail",
        reason: pageOrigin ? "detached" : "page_origin",
      };
    }
    const pageUrl = pageSessionId
      ? await readPageUrl(
          this.connection,
          this.sessions,
          pageSessionId,
          pageOrigin,
          this.number,
        )
      : undefined;
    if (this.closed) return { action: "fail", reason: "detached" };
    if (
      tokenMatch &&
      (!this.enrolled ||
        Date.now() >= this.enrolled.expiresAt ||
        pageOrigin !== this.enrolled.merchantOrigin ||
        !pageSessionId ||
        topPageSession(this.sessions, entry.sessionId, "strict") !==
          pageSessionId)
    )
      return { action: "fail", reason: "destination_not_allowed" };
    let captureRuleId: string | undefined;
    if (this.options.capture !== undefined) {
      if (
        !this.ownsCapture(entry.sessionId) ||
        read.kind !== "held" ||
        handler.kind !== "none" ||
        adyen ||
        details ||
        redirectWatch ||
        this.options.profileId
      )
        return { action: "fail", reason: "destination_not_allowed" };
      captureRuleId = await heldRule(
        this.options.capture,
        {
          pageOrigin,
          injectionRef: this.options.placeholder.injectionRef,
          frameId: request.frameId,
          resourceType: request.resourceType,
          url: request.url,
          method: request.method,
          contentType: headerValue(request.headers, "content-type"),
          body: read.body,
        },
        this.handlerPorts(entry.sessionId),
      );
      if (!captureRuleId || this.closed || !this.ownsCapture(entry.sessionId))
        return { action: "fail", reason: "destination_not_allowed" };
    }
    const idempotencyKey = paymentIdempotencyKey(
      request.method,
      request.url,
      read.body,
    );
    let challenge = details?.challenge;
    let route: Pick<RelayRequest, "profileId" | "adyen">;
    let requiredHeaders: ReadonlySet<string> | undefined;
    let forwarded = this.options.profileId ? profileHeader : genericHeader;
    if (adyen || details) {
      if (adyen && !this.adyenSeen) {
        if (!this.unsupportedEncryptedCheckoutWarned) {
          this.unsupportedEncryptedCheckoutWarned = true;
          this.safeWarn("encrypted checkout has no supported PSP signal");
        }
        return { action: "fail", reason: "unsupported_encrypted_checkout" };
      }
      const clientKeys = this.adyenClientKeysFor(entry.sessionId);
      // Two different keys give none: the card must not be encrypted to a guess.
      const clientKey =
        details?.challenge.clientKey ??
        (clientKeys.size === 1 ? [...clientKeys][0] : undefined);
      if (!clientKey) {
        this.safeWarn(
          clientKeys.size > 1
            ? "two different adyen client keys seen in adyen requests"
            : "adyen client key not seen in adyen requests",
        );
        return { action: "fail", reason: "adyen_client_key" };
      }
      if (details) {
        const explicitKeys = new URL(request.url).searchParams.getAll(
          "clientKey",
        );
        const headerKey = headerValue(request.headers, "x-client-key");
        if (headerKey) explicitKeys.push(headerKey);
        if (explicitKeys.some((key) => key !== clientKey)) {
          return { action: "fail", reason: "adyen_client_key" };
        }
      }
      challenge ??= {
        clientKey,
        payKey: idempotencyKey,
        fulfilling: 0,
        delivered: false,
      };
      if (adyen) {
        // A Pay is relayed only to the page's own origin or Adyen's sessions
        // payments endpoint; any other destination is refused here.
        if (
          request.method.toUpperCase() !== "POST" ||
          (!isPageOrigin(request.url, pageOrigin) &&
            !isAdyenCheckoutDestination(request.url, clientKey))
        ) {
          return { action: "fail", reason: "destination_not_allowed" };
        }
      }
      const prepared = adyenHandler.send({
        clientKey,
        pay: adyen
          ? {
              body: read.body,
              observedHashes:
                this.adyenBlobHashes.get(this.pageOf(entry.sessionId)) ??
                new Map(),
            }
          : undefined,
        isMerchantOrigin: () => isPageOrigin(request.url, pageOrigin),
      });
      if (prepared.kind === "refused") {
        this.safeWarn("adyen placeholder blobs not observed", {
          missing: prepared.missing,
        });
        return { action: "fail", reason: prepared.reason };
      }
      route = { profileId: ADYEN_CHECKOUT_PROFILE, adyen: prepared.adyen };
      forwarded =
        prepared.headerPolicy === "merchant" ? genericHeader : adyenHeader;
    } else if (handler.kind === "matched") {
      route = { profileId: handler.profileId };
      if (handler.recognised.forwardHeaders === "request") {
        forwarded = genericHeader;
      } else if (handler.recognised.forwardHeaders === "page") {
        forwarded = pageHeader;
      } else {
        const names = new Set(
          handler.recognised.forwardHeaders.map((name) => name.toLowerCase()),
        );
        if (tokenMatch) requiredHeaders = names;
        forwarded = (name) => names.has(name);
      }
    } else if (this.options.profileId) {
      route = { profileId: this.options.profileId };
    } else {
      route = {};
    }
    if (
      this.transfers.isUnknown(idempotencyKey) ||
      (handler.kind === "matched" &&
        this.handlerUnknownKeys.get(handler.profileId)?.has(idempotencyKey))
    ) {
      return { action: "fail", reason: "unknown" };
    }
    const headers = forwardedHeaders(request.headers, forwarded, tokenMatch);
    if (headers && tokenMatch) {
      const headerName = invalidRuleHeader(headers, requiredHeaders);
      if (headerName)
        return { action: "fail", reason: "headers_unrelayable", headerName };
    }
    if (headers && after) headers.origin = pageOrigin;
    else if (headers && handler.kind === "matched" && handler.recognised.origin)
      headers.origin = handler.recognised.origin;
    if (!headers) return { action: "fail", reason: "headers_unrelayable" };
    // Adyen checks the Origin a client key is allowed for; CDP can omit it.
    if ((adyen || details) && headers.origin === undefined) {
      if (Object.keys(headers).length >= MAX_FORWARDED_HEADERS) {
        // Cookies are optional; preserve every non-cookie merchant header.
        delete headers.cookie;
        if (Object.keys(headers).length >= MAX_FORWARDED_HEADERS) {
          return { action: "fail", reason: "headers_unrelayable" };
        }
      }
      headers.origin = pageOrigin;
    }
    // Resolved before the relay answers, while the frame still knows its tab.
    const page = this.pageOf(entry.sessionId);
    const decision = await this.awaitRelay(
      {
        injectionRef: this.options.placeholder.injectionRef,
        ...route,
        pageOrigin,
        ...(pageUrl !== undefined ? { pageUrl } : {}),
        request: {
          method: request.method,
          url: request.url,
          headers,
          body: read.body,
        },
        idempotencyKey,
      },
      entry,
      captureRuleId,
      tokenMatch ? page : undefined,
      tokenMatch && !after ? tokenRule?.id : undefined,
    );
    if (
      handler.kind === "matched" &&
      decision.action === "fail" &&
      ["unknown", "timeout", "network"].includes(decision.reason)
    ) {
      const keys =
        this.handlerUnknownKeys.get(handler.profileId) ?? new Set<string>();
      keys.add(idempotencyKey);
      this.handlerUnknownKeys.set(handler.profileId, keys);
    }
    if (
      !tokenMatch &&
      handler.kind === "matched" &&
      handler.profileId === "wix" &&
      request.url === WIX_TOKENIZE_URL &&
      decision.action === "relayed" &&
      decision.response.status === 200
    )
      this.noteSuccessfulSave(page, "wix");
    if (challenge && decision.action === "relayed") {
      // Counted before the page gets the answer: its details call can pause
      // before the fulfil returns.
      const checkout = details?.checkout ?? adyenCheckout(new URL(request.url));
      const opened = this.track3ds(
        page,
        checkout,
        adyenPaymentResult(decision.response.body).resultCode,
        challenge,
        adyen,
      );
      if (opened) {
        return { ...decision, opening: { page, checkout, challenge: opened } };
      }
    }
    return decision;
  }

  /**
   * A details call the page sends for a 3-D Secure challenge this tab opened
   * on the same checkout, or `undefined`. Nothing new is watched once
   * detach() starts.
   */
  private openDetailsCall(
    sessionId: string,
    request: PausedRequest,
  ):
    | { checkout: string; relay: boolean; challenge: AdyenChallenge }
    | undefined {
    if (this.closed) return undefined;
    const call = adyenDetailsCall(request.method, request.url);
    if (!call) return undefined;
    const challenge = this.adyenAwaiting3ds
      .get(this.pageOf(sessionId))
      ?.get(call.checkout)
      ?.values()
      .next().value;
    return challenge === undefined ? undefined : { ...call, challenge };
  }

  /**
   * A payment's 3-D Secure code opens a challenge; a details answer's final
   * code closes one. A details answer with another action code continues its
   * challenge. Non-final or unknown answers change nothing: the page's
   * retried details call may be final. A final code on a payment had no
   * challenge to close. Returns the challenge a payment's answer opened or
   * joined, with its delivery to the page counted.
   */
  private track3ds(
    page: string,
    checkout: string,
    resultCode: AdyenResultCode,
    challenge: AdyenChallenge,
    opening = false,
  ): AdyenChallenge | undefined {
    const awaiting = this.adyenAwaiting3ds.get(page);
    const open = awaiting?.get(checkout);
    if (isAdyenActionResult(resultCode)) {
      if (opening && !this.closed && this.sessions.has(page)) {
        const challenges = open ?? new Map<string, AdyenChallenge>();
        const opened = challenges.get(challenge.payKey) ?? challenge;
        opened.fulfilling += 1;
        this.adyenAwaiting3ds.set(
          page,
          (awaiting ?? new Map<string, Map<string, AdyenChallenge>>()).set(
            checkout,
            challenges.set(opened.payKey, opened),
          ),
        );
        return opened;
      }
    } else if (!opening && isFinalAdyenResult(resultCode)) {
      this.close3ds(page, checkout, challenge);
    }
    return undefined;
  }

  /**
   * A Pay answer Chrome refused on every delivery opens no challenge: a later
   * details call must not be bound to an action the page never received. An
   * unconfirmed delivery may have reached the page, so it keeps the challenge.
   */
  private settleOpening(
    opening: OpeningChallenge,
    fulfilment: Fulfilment,
  ): void {
    const { challenge } = opening;
    challenge.fulfilling -= 1;
    if (fulfilment !== "refused") challenge.delivered = true;
    if (challenge.delivered || challenge.fulfilling > 0) return;
    this.close3ds(opening.page, opening.checkout, challenge);
  }

  private close3ds(
    page: string,
    checkout: string,
    challenge: AdyenChallenge,
  ): void {
    const awaiting = this.adyenAwaiting3ds.get(page);
    const open = awaiting?.get(checkout);
    if (open?.get(challenge.payKey) === challenge) {
      open.delete(challenge.payKey);
    }
    if (open?.size === 0) awaiting?.delete(checkout);
  }

  /**
   * The answer to a merchant `/payments/details` call continued with
   * `interceptResponse`. The page gets it unchanged, before the backend is
   * told: a slow report must not hold the checkout. Only a final code is
   * reported, once per challenge. The body may carry the shopper's details,
   * so only the result code leaves this method.
   */
  private async onDetailsAnswer(
    sessionId: string,
    requestId: string,
    status: number | undefined,
    redirect = false,
    networkId?: string,
  ): Promise<void> {
    const key = inflightKey(sessionId, requestId);
    const watch = this.adyenDetailsWatches.get(key);
    if (watch && redirect) {
      // The next Fetch request claims this watch; completion without one expires it.
      watch.redirectNetworkId = networkId;
      const continued = await continueRequest(
        this.connection,
        sessionId,
        requestId,
      );
      if (!continued) this.adyenDetailsWatches.delete(key);
      return;
    }
    // Deleting first makes a second answer for the same request pass untouched.
    this.adyenDetailsWatches.delete(key);
    // A request that failed before any answer has no result to report.
    if (watch === undefined || status === undefined) {
      await continueRequest(this.connection, sessionId, requestId);
      return;
    }
    const page = this.pageOf(sessionId);
    const result = adyenPaymentResult(
      (await readResponseBody(this.connection, sessionId, requestId)) ?? "",
    );
    const checkout = adyenCheckout(new URL(watch.url));
    const open = this.adyenAwaiting3ds.get(page)?.get(checkout);
    const final =
      open?.get(watch.challenge.payKey) === watch.challenge &&
      isFinalAdyenResult(result.resultCode);
    this.track3ds(page, checkout, result.resultCode, watch.challenge);
    await continueRequest(this.connection, sessionId, requestId);
    // Another details answer may already have closed this admitted challenge.
    if (!final) return;
    const reported = await this.reportAdyenResult(result);
    this.emit({
      type: "adyen_result",
      url: watch.url,
      resultCode: result.resultCode,
      status,
      reported,
    });
  }

  /** The tab a session belongs to: its frames share it, other tabs do not. */
  private pageOf(sessionId: string): string {
    return topPageSession(this.sessions, sessionId) ?? sessionId;
  }

  /** False when the backend did not take the result. Never throws. */
  private async reportAdyenResult(result: {
    resultCode: AdyenResultCode;
    pspReference?: string;
  }): Promise<boolean> {
    const relay = this.options.relay;
    if (typeof relay.adyenResult !== "function") return false;
    const report = relay.adyenResult.bind(relay);
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new RelayTimeoutError()),
      this.attemptTimeoutMs,
    );
    let answer: AdyenResultResponse;
    try {
      answer = await failAfter(
        report(
          { injectionRef: this.options.placeholder.injectionRef, ...result },
          { signal: controller.signal },
        ),
        this.attemptTimeoutMs,
      );
    } catch (error) {
      this.warn("adyen result report failed", {
        resultCode: result.resultCode,
        ...(error instanceof RelayHttpError ? { status: error.status } : {}),
        timedOut: isRelayTimeout(error),
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
    if (answer.outcome !== "refused") return answer.outcome !== "pending";
    this.warn("adyen result report refused", {
      resultCode: result.resultCode,
      status: answer.status,
      code: REASON_SHAPE.test(answer.code.toLowerCase())
        ? answer.code
        : "unrecognized",
    });
    return false;
  }

  /** A logger must not change control flow. */
  private warn(...args: Parameters<PayLogger["warn"]>): void {
    try {
      void Promise.resolve(this.logger.warn(...args)).catch(() => {});
    } catch {
      // Ignored on purpose.
    }
  }

  /** Another CDP client can fulfill a request before it pauses here; Network still sees it. */
  private onRequestWillBeSent(event: CdpEvent): void {
    const parsed = parsePaused(event.params);
    this.challengeFlow.onRequestWillBeSent(event, parsed);
    if (!parsed || !this.sessions.has(event.sessionId ?? "")) return;
    this.noteAdyenRequest(parsed.request);
  }

  private onNetworkCompletion(event: CdpEvent): void {
    const requestId = readStringField(event.params, "requestId");
    if (!requestId) return;
    this.challengeFlow.onNetworkCompletion(event, requestId);
    for (const [key, watch] of this.adyenDetailsWatches) {
      if (
        watch.sessionId === event.sessionId &&
        watch.redirectNetworkId === requestId
      ) {
        this.adyenDetailsWatches.delete(key);
      }
    }
  }

  private noteAdyenRequest(request: PausedRequest): void {
    this.noteAdyenCheckout(
      request.url,
      headerValue(request.headers, "x-client-key"),
    );
  }

  private noteAdyenCheckout(url: string, clientKeyHeader?: string): void {
    if (isAdyenCheckoutUrl(url)) this.adyenSeen = true;
    for (const key of adyenClientKeysInRequest(url, clientKeyHeader)) {
      this.adyenClientKeys.add(key);
    }
  }

  private adyenClientKeysFor(sessionId: string): Set<string> {
    const page = this.pageOf(sessionId);
    const keys = new Set(this.adyenClientKeys);
    for (const [owner, frameKeys] of this.adyenFrameKeys) {
      if (this.pageOf(owner) !== page) continue;
      for (const key of frameKeys) keys.add(key);
    }
    return keys;
  }

  private noteSuccessfulSave(page: string, rule: string): void {
    if (!this.sessions.has(page)) return;
    const saves = this.successfulSaves.get(page) ?? new Set<string>();
    saves.add(rule);
    this.successfulSaves.set(page, saves);
  }

  private async awaitRelay(
    relayRequest: RelayRequest,
    entry: Inflight,
    captureRuleId?: string,
    checkoutPage?: string,
    saveRule?: string,
  ): Promise<Decision> {
    // During enrollment start can still reject without returning a handle. Aborting
    // a transfer at that point would be too late to retract its first POST.
    if (this.enrolled && this.buffering)
      return { action: "fail", reason: "destination_not_allowed" };
    const { idempotencyKey } = relayRequest;
    const flight = this.transfers.acquire(
      relayRequest,
      entry.requestOrdinal,
      captureRuleId,
      checkoutPage,
    );
    if (!flight) return { action: "fail", reason: "destination_not_allowed" };
    entry.relayRequestOrdinal = flight.requestOrdinal;
    const save = saveRule
      ? (this.saves.get(saveRule) ?? {
          pending: 0,
          unknown: false,
          succeeded: false,
        })
      : undefined;
    if (save && saveRule) {
      save.pending++;
      this.saves.set(saveRule, save);
    }
    let response: RelayResponse | undefined;
    try {
      response = await failAfter(flight.promise, this.timeoutMs);
    } catch (error) {
      return {
        action: "fail",
        reason: this.closed ? "detached" : failureReason(error),
      };
    } finally {
      const last = flight.release();
      if (save && saveRule && checkoutPage) {
        // A waiter may time out while another still owns the same send. Only
        // losing the last answer leaves the processor outcome uncertain.
        save.pending--;
        // A later poll's refusal says nothing about an earlier unanswered POST.
        // Only a processor 4xx (not a relay HTTP error) establishes a negative answer.
        if (!response) {
          if (last) save.unknown = true;
        } else if (response.outcome === "relayed") {
          const { status } = response.response;
          if (status === 200) {
            // Even a response withheld from the page may have saved the card.
            save.succeeded = true;
            this.noteSuccessfulSave(checkoutPage, saveRule);
          } else if (!(status >= 400 && status < 500)) save.unknown = true;
        } else if (response.outcome === "unknown" || flight.retried)
          save.unknown = true;
      }
    }
    if (this.closed) return { action: "fail", reason: "detached" };
    return this.decisionForOutcome(response, idempotencyKey);
  }

  private requestCorrelation(entry: Inflight): {
    requestOrdinal?: number;
    relayRequestOrdinal?: number;
  } {
    return this.options.requestCorrelation
      ? {
          requestOrdinal: entry.requestOrdinal,
          ...(entry.relayRequestOrdinal !== undefined
            ? { relayRequestOrdinal: entry.relayRequestOrdinal }
            : {}),
        }
      : {};
  }

  private reportBodyFailure(
    request: PausedRequest,
    reason: BodyReadFailure,
    recognition: "before_match" | "after_match",
    requestOrdinal: number,
  ): void {
    const plan = postDataPlan(request);
    this.safeWarn("request body unreadable", {
      ...(this.options.requestCorrelation ? { requestOrdinal } : {}),
      reason,
      source: plan === "fetch" ? "network" : plan === "empty" ? "none" : plan,
      recognition,
      category:
        request.resourceType === "XHR"
          ? "xhr"
          : request.resourceType === "Fetch"
            ? "fetch"
            : request.resourceType === "Document"
              ? "document"
              : request.resourceType === "Ping"
                ? "ping"
                : request.resourceType === undefined
                  ? "unknown"
                  : "other",
    });
  }

  private async readHeld(
    sessionId: string,
    request: PausedRequest,
    requestOrdinal: number,
  ): Promise<HeldRead> {
    const urlHeld = textHoldsPlaceholderNumber(request.url, this.number);
    if (urlHeld && this.closed) return { kind: "held", body: "", exact: true };
    if (postDataPlan(request) === "empty") {
      return { kind: urlHeld ? "held" : "miss", body: "", exact: true };
    }
    const read = await readBody(this.connection, sessionId, request, (reason) =>
      this.reportBodyFailure(request, reason, "before_match", requestOrdinal),
    );
    if (read === undefined) return { kind: "unreadable" };
    const { text: body, exact } = read;
    if (urlHeld || textHoldsPlaceholderNumber(body, this.number)) {
      return { kind: "held", body, exact };
    }
    return { kind: "miss", body, exact };
  }

  private decisionForOutcome(
    response: RelayResponse,
    idempotencyKey: string,
  ): Decision {
    if (response.outcome === "unknown") {
      return { action: "fail", reason: "unknown" };
    }
    if (response.outcome === "refused") {
      const refusal = publicRefusal(response, this.number);
      this.logRefusalOnce(idempotencyKey, refusal.reason);
      return { action: "refused", refusal };
    }
    if (textHoldsPlaceholderNumber(response.response.body, this.number)) {
      return { action: "fail", reason: "response_credential" };
    }
    return { action: "relayed", response: response.response };
  }

  private logRefusalOnce(idempotencyKey: string, reason: string): void {
    if (this.loggedRefusals.has(idempotencyKey)) return;
    this.loggedRefusals.add(idempotencyKey);
    this.logger.warn("payment relay refused the paused request", { reason });
  }

  private async apply(
    entry: Inflight,
    url: string,
    decision: Decision,
  ): Promise<void> {
    if (decision.action === "continue") {
      await this.settle(entry, "continue");
      return;
    }
    if (decision.action === "awaitAdyenResult") {
      this.adyenDetailsWatches.set(entry.key, {
        url,
        sessionId: entry.sessionId,
        challenge: decision.challenge,
      });
      const continued = await this.settle(entry, "continueForAnswer");
      if (!continued) this.adyenDetailsWatches.delete(entry.key);
      return;
    }
    if (decision.action === "fail") {
      await this.settle(entry, "fail");
      this.emit({
        type: "failed",
        url,
        reason: decision.reason,
        ...(decision.reason === "save_pending" && { retryable: true as const }),
        ...(decision.headerName && { headerName: decision.headerName }),
        ...this.requestCorrelation(entry),
      });
      return;
    }
    if (decision.action === "refused") {
      await this.settle(entry, "fail");
      this.emit({
        type: "refused",
        url,
        ...decision.refusal,
        ...this.requestCorrelation(entry),
      });
      return;
    }
    const fulfilment = await this.fulfil(entry, decision.response);
    if (decision.opening) this.settleOpening(decision.opening, fulfilment);
    this.emit(
      fulfilment === "fulfilled"
        ? {
            type: "relayed",
            url,
            status: decision.response.status,
            ...this.requestCorrelation(entry),
          }
        : {
            type: "relayed_unfulfilled",
            ...this.requestCorrelation(entry),
            url,
            status: decision.response.status,
          },
    );
  }

  private async settle(
    entry: Inflight,
    action: SettleAction,
  ): Promise<boolean> {
    if (entry.phase.status !== "open") return false;
    this.challengeFlow.beginChallengeSettlement(entry);
    if (action === "continue" || action === "continueForAnswer") {
      let continued = true;
      const done = continueRequest(
        this.connection,
        entry.sessionId,
        entry.requestId,
        action === "continueForAnswer",
      )
        .then((ok) => {
          continued = ok;
        })
        .finally(() => {
          entry.phase = { status: "done" };
          this.inflight.delete(entry.key);
        });
      entry.phase = { status: "continuing", done };
      await done;
      this.challengeFlow.settleChallenge(entry, continued);
      return continued;
    }
    entry.phase = { status: "done" };
    try {
      await failRequest(this.connection, entry.sessionId, entry.requestId);
      return true;
    } finally {
      this.inflight.delete(entry.key);
      this.challengeFlow.settleChallenge(entry, false);
    }
  }

  private async fulfil(
    entry: Inflight,
    response: RelayedHttpResponse,
  ): Promise<Fulfilment> {
    if (entry.phase.status !== "open") return "refused";
    this.challengeFlow.beginChallengeSettlement(entry);
    entry.phase = { status: "done" };
    try {
      await fulfillRequest(
        this.connection,
        entry.sessionId,
        entry.requestId,
        response,
      );
      return "fulfilled";
    } catch (error) {
      await failRequest(this.connection, entry.sessionId, entry.requestId);
      // Only a CDP error reply proves Chrome refused the answer: a command
      // that timed out here is not cancelled there and may still land.
      return error instanceof CdpCommandError && !error.timedOut
        ? "refused"
        : "unconfirmed";
    } finally {
      this.inflight.delete(entry.key);
      this.challengeFlow.settleChallenge(entry, false);
    }
  }

  private async drainInflight(): Promise<void> {
    const entries = [...this.inflight.values()];
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.phase.status === "continuing") {
          await entry.phase.done;
          return;
        }
        if (entry.phase.status === "open") await this.settle(entry, "fail");
      }),
    );
    await Promise.all(this.answers);
  }

  private clearChallenges(): void {
    this.challengeFlow.close();
    if (this.backlog)
      this.backlog = this.backlog.filter((event) => !("origin" in event));
  }

  private async detach(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearChallenges();
    this.buffering = false;
    this.backlog = null;
    this.adyenDetailsWatches.clear();
    this.transfers.close();
    await this.drainInflight();
    for (const sessionId of this.sessions.keys()) {
      await this.connection
        .send("Fetch.disable", {}, sessionId)
        .catch(() => {});
    }
    // A pause delivered while disable was in flight is still failed or
    // continued here, before the socket goes away.
    await this.drainInflight();
    await this.connection
      .send("Target.setAutoAttach", {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: true,
      })
      .catch(() => {});
    const notSent = await this.handover.report(
      this.options.relay,
      this.options.placeholder.injectionRef,
      this.sessions.values(),
      this.attemptTimeoutMs,
    );
    if (notSent) this.emit(notSent);
    this.connection.close();
  }

  private subscribe(listener: Listener): () => void {
    const missed = this.backlog;
    this.backlog = null;
    this.listeners.add(listener);
    if (missed) {
      for (const event of missed) this.deliver(listener, event);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Callers pass the raw request URL. It is cut to the origin here, once, so
  // no event leaves with a path, query, or held number.
  private emit(event: InterceptorEvent): void {
    const safe =
      "origin" in event
        ? { ...event, origin: eventUrl(event.origin, this.number) }
        : { ...event, url: eventUrl(event.url, this.number) };
    if (this.buffering && this.backlog) {
      this.backlog.push(safe);
      return;
    }
    for (const listener of this.listeners) this.deliver(listener, safe);
  }

  private deliver(listener: Listener, event: InterceptorEvent): void {
    try {
      listener(event);
    } catch {
      // A listener must not break interception.
    }
  }
}

/**
 * The relay profile for an Adyen secured-fields payment, whatever profile the
 * attach names: the relay encrypts the real card to the page's client key.
 */
const ADYEN_CHECKOUT_PROFILE = "adyen-checkout";

function failureReason(error: unknown): FailureReason {
  return isRelayTimeout(error) ? "timeout" : "network";
}

/** Keep sessions destinations aligned with the relay's adyen-checkout profile. */
function isAdyenCheckoutDestination(url: string, clientKey: string): boolean {
  try {
    const parsed = new URL(url);
    const testHost = parsed.hostname === "checkoutshopper-test.adyen.com";
    return (
      parsed.protocol === "https:" &&
      parsed.port === "" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash &&
      ADYEN_CHECKOUT_ORIGINS.includes(`https://${parsed.hostname}`) &&
      testHost === clientKey.startsWith("test_") &&
      /^\/checkoutshopper\/v\d+\/sessions\/[A-Za-z0-9_-]+\/payments$/.test(
        parsed.pathname,
      )
    );
  } catch {
    return false;
  }
}

function isFinalAdyenResult(code: AdyenResultCode): boolean {
  return ["Authorised", "Refused", "Error", "Cancelled"].includes(code);
}

const MAX_TIMER_MS = 2_147_483_647;

function assertPositiveDuration(name: string, value: number | undefined): void {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new Error(`${name} must be a finite positive number`);
  }
}

function assertAttachOptions(options: AttachOptions): void {
  if (
    options.processorProfiles !== undefined &&
    (!Array.isArray(options.processorProfiles) ||
      options.processorProfiles.some(
        (pair) =>
          !pair ||
          typeof pair.profileId !== "string" ||
          !pair.profileId.trim() ||
          !["test", "live"].includes(pair.environment),
      ))
  )
    throw new Error(
      "processorProfiles must contain profileId and test/live environment pairs",
    );
  if (typeof options.relay?.relay !== "function") {
    throw new Error("A payment relay is required");
  }
  const { rules } = options;
  if (rules !== undefined) {
    if (options.capture !== undefined)
      throw new Error("rules and capture cannot be combined");
    if (typeof options.relay.captureRules !== "function")
      throw new Error("rules require a relay with captureRules");
    if (!isCaptureOrigin(rules?.pageOrigin) || rules.pageOrigin.length > 200)
      throw new Error("rules.pageOrigin must be an exact HTTPS origin");
    if (rules.mode !== "test" && rules.mode !== "live")
      throw new Error("rules.mode must be test or live");
  }
  assertPositiveDuration("timeoutMs", options.timeoutMs);
  assertPositiveDuration("attemptTimeoutMs", options.attemptTimeoutMs);
  if (options.profileId !== undefined && options.profileId.length === 0) {
    throw new Error("profileId must not be empty");
  }
  const digits = options.placeholder?.number?.replace(/\D/g, "") ?? "";
  if (!options.placeholder?.injectionRef || digits.length === 0) {
    throw new Error(
      "placeholder.injectionRef and placeholder.number are required",
    );
  }
}

function resolveCdpUrl(target: InterceptorTarget): string {
  if (typeof target === "string") {
    if (!target) throw new Error("A CDP websocket URL is required");
    return target;
  }
  const direct = callString(target, "wsEndpoint");
  if (direct) return direct;
  const browser = callObject(target, "browser");
  const fromBrowser = browser ? callString(browser, "wsEndpoint") : undefined;
  if (fromBrowser) return fromBrowser;
  const context = callObject(target, "context");
  const nested = context ? callObject(context, "browser") : undefined;
  const fromContext = nested ? callString(nested, "wsEndpoint") : undefined;
  if (fromContext) return fromContext;
  throw new Error(
    "Pass a CDP URL (ws://, wss://, http:// or https://), or a Puppeteer browser or page. Playwright browsers and pages do not expose wsEndpoint(); pass the URL instead.",
  );
}

function callString(target: object, key: string): string | undefined {
  const method = Reflect.get(target, key);
  if (typeof method !== "function") return undefined;
  const value: unknown = method.call(target);
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function callObject(target: object, key: string): object | undefined {
  const method = Reflect.get(target, key);
  if (typeof method !== "function") return undefined;
  const value: unknown = method.call(target);
  return typeof value === "object" && value !== null ? value : undefined;
}
