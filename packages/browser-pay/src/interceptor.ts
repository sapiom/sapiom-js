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
  redactHeld,
  textHoldsPlaceholderNumber,
  type HeldPlaceholder,
} from "./detect.js";
import { recognisePsp } from "./handler-registry.js";
import { WIX_TOKENIZE_URL } from "./wix-handler.js";
import {
  extractNeweggPublicKeyPem,
  isNeweggSaveSuccess,
  isNeweggSaveUrl,
  NEWEGG_KEY_SOURCE_MAX,
  rsaKeyBits,
} from "./newegg-handler.js";
import type { HandlerPorts } from "./psp-handler.js";
import { isRecord } from "./guards.js";
import { HandoverEvidence } from "./handover-report.js";
import { silentLogger, type PayLogger } from "./logger.js";
import {
  isRelayTimeout,
  isRetryableRelayError,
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
  /** Caller-known released processor/environment pairs. Omitted/empty enables no new handlers. */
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
   * request. Defaults to 55 seconds. Identical pauses share one poll,
   * including the backoff. `relay_in_progress`, a per-attempt timeout, a
   * transport error, and HTTP 502, 503, and 504 are posted again with the
   * same idempotency key until this deadline. Any other refusal fails the
   * request. `outcome: "unknown"` is not sent again. A relay that ignores
   * the abort signal still fails here. One waiter's timeout does not abort
   * a shared flight that another waiter still holds.
   */
  timeoutMs?: number;
  /**
   * How long one relay POST may run before it is aborted and tried again.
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
  | { type: "failed"; url: string; reason: FailureReason }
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
const DEFAULT_CHALLENGE_TIMEOUT_MS = 600_000;
const CHALLENGE_FIELDS = [
  { start: "creq", end: "cres" },
  { start: "pareq", end: "pares" },
];
const RELAY_POLL_INITIAL_MS = 200;
const RELAY_POLL_MAX_MS = 2_000;

const TARGET_FILTER = [{ type: "page" }, { type: "iframe" }];
const CHILD_FILTER = [{ type: "iframe" }];

function eventUrl(value: string, number: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "";
  }
  const origin = parsed.origin !== "null" ? parsed.origin : parsed.protocol;
  const redacted = redactHeld(origin, number);
  // Fail closed if masking ever leaves a held number behind.
  return textHoldsPlaceholderNumber(redacted, number) ? "" : redacted;
}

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

// CDP writes the body bytes itself. These headers would describe a different
// representation (gzip, a length from the processor hop) than the bytes we fulfill.
const RESPONSE_HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "content-encoding",
  "content-length",
]);

interface Session {
  sessionId: string;
  targetId: string;
  type: string;
  url: string;
  parentSessionId?: string;
  fetchEnabled: boolean;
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

interface ChallengeObservation {
  origin: string;
  start: boolean;
  end: boolean;
  correlation?: Partial<
    Record<"threeDSServerTransID" | "acsTransID" | "MD", string>
  >;
}

type ChallengeEvent = Extract<
  InterceptorEvent,
  {
    type:
      | "challenge"
      | "challenge_ended"
      | "challenge_timeout"
      | "challenge_prompt"
      | "challenge_denied";
  }
>;

interface PageChallenge {
  owner: string;
  start: ChallengeRequest;
  state: "open" | "ending" | "ended" | "timed_out" | "denied";
  interaction?:
    | { phase: "locating" | "app" }
    | {
        phase: "code" | "submitting" | "waiting";
        attempt: 1 | 2;
        sessionId: string;
        contextId: number;
      };
  verification?: {
    requests: Set<string>;
    generation: number;
    triggered?: boolean;
  };
  navigation?: { loading: boolean; scheduled: boolean; generation: number };
  poll?: ReturnType<typeof setTimeout>;
  world: string;
}

interface ChallengeRequest {
  receivedAt: number;
  deadline: number;
  networkId?: string;
  documentOrigin: string;
  kind: "request";
  owner: string;
  sessionId: string;
  frameId?: string;
  pageId?: string;
  challenge?: PageChallenge;
  observation: "pending" | ChallengeObservation | undefined;
  status: "pending" | "settling" | "ready" | "dropped";
  applied: boolean;
  event?: ChallengeEvent;
  timer?: ReturnType<typeof setTimeout>;
}

type ChallengeEntry =
  | {
      kind: "rejection";
      navigationGeneration: number;
      networkGeneration: number;
      sessionId: string;
      contextId: number;
      challenge: PageChallenge;
      interaction: PageChallenge["interaction"];
      applied: boolean;
      event?: ChallengeEvent;
    }
  | ChallengeRequest
  | {
      kind: "timeout";
      start: ChallengeRequest;
      applied: boolean;
      event?: ChallengeEvent;
    };

interface Inflight {
  requestOrdinal: number;
  relayRequestOrdinal?: number;
  key: string;
  sessionId: string;
  requestId: string;
  phase: InflightPhase;
  challenge?: ChallengeRequest;
}

interface PausedRequest {
  url: string;
  method: string;
  headers?: unknown;
  postData?: string;
  hasPostData?: boolean;
  postDataEntries?: { bytes?: string }[];
  networkId?: string;
  frameId?: string;
  resourceType?: string;
}

interface Flight {
  requestOrdinal: number;
  promise: Promise<RelayResponse>;
  controller: AbortController;
  waiters: number;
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
  | { action: "fail"; reason: FailureReason }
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
  const connection = await CdpConnection.connect(resolveCdpUrl(target));
  try {
    return await new PaymentInterceptor(connection, options).start();
  } catch (error) {
    connection.close();
    throw error;
  }
}

class PaymentInterceptor {
  private readonly sessions = new Map<string, Session>();
  private readonly byTarget = new Map<string, Session>();
  private readonly frameNavigation = new Map<
    string,
    { sessionId?: string; state: NonNullable<PageChallenge["navigation"]> }
  >();
  private readonly enabledSessions = new Set<string>();
  private readonly listeners = new Set<Listener>();
  private requestSequence = 0;
  private readonly inflight = new Map<string, Inflight>();
  private readonly relayFlights = new Map<string, Flight>();
  private readonly watchFrames = new Map<string, Map<number, string>>();
  private readonly mainWorldFrames = new Map<string, Map<number, string>>();
  private readonly handlerUnknownKeys = new Map<string, Set<string>>();
  /** Newegg PlaceOrderApi page locks whose relay has not answered yet. */
  private readonly neweggOrderInFlight = new Set<string>();
  private readonly relayedProfiles = new Map<string, Set<string>>();
  private readonly unknownKeys = new Set<string>();
  private readonly loggedRefusals = new Set<string>();
  private readonly pendingArms = new Set<Promise<void>>();
  /** Every client key Adyen's own requests named: frame URLs and paused requests. */
  private readonly adyenClientKeys = new Set<string>();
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
  private challengeSequence = 0;
  private readonly challenges: {
    open: Map<string, PageChallenge>;
    timers: Set<ReturnType<typeof setTimeout>>;
    log: ChallengeEntry[];
    drain?: ReturnType<typeof setImmediate>;
    stopped: boolean;
  } = { open: new Map(), timers: new Set(), log: [], stopped: false };

  constructor(
    private readonly connection: CdpConnection,
    private readonly options: AttachOptions,
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.attemptTimeoutMs =
      options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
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
    this.buffering = false;
    return {
      on: (listener) => this.subscribe(listener),
      detach: () => this.detach(),
      submitChallengeCode: (pageId, code) =>
        this.submitChallengeCode(pageId, code),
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
    else if (
      event.method === "Page.frameDetached" &&
      event.params.reason !== "swap"
    ) {
      if (typeof event.params.frameId === "string")
        this.frameNavigation.delete(event.params.frameId);
      for (const challenge of this.challenges.open.values()) {
        if (challenge.start.frameId === event.params.frameId) {
          challenge.interaction = undefined;
          clearTimeout(challenge.poll);
        }
      }
    } else if (
      [
        "Page.frameStartedLoading",
        "Page.frameStoppedLoading",
        "Page.frameScheduledNavigation",
        "Page.frameClearedScheduledNavigation",
      ].includes(event.method)
    ) {
      const frameId = readStringField(event.params, "frameId");
      if (!frameId) return;
      const tracked = this.frameNavigation.get(frameId) ?? {
        sessionId: event.sessionId,
        state: { loading: false, scheduled: false, generation: 0 },
      };
      tracked.sessionId = event.sessionId;
      this.frameNavigation.set(frameId, tracked);
      const navigation = tracked.state;
      if (event.method === "Page.frameStartedLoading") {
        navigation.loading = true;
        navigation.generation++;
      } else if (event.method === "Page.frameStoppedLoading") {
        navigation.loading = false;
        navigation.scheduled = false;
      } else if (event.method === "Page.frameScheduledNavigation") {
        navigation.scheduled = true;
        navigation.generation++;
      } else navigation.scheduled = false;
      for (const challenge of this.challenges.open.values()) {
        if (challenge.start.frameId === frameId)
          challenge.navigation = navigation;
      }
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
    for (const [frameId, tracked] of this.frameNavigation) {
      if (tracked.sessionId === sessionId) this.frameNavigation.delete(frameId);
    }
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.frameNavigation.delete(session.targetId);
    for (const challenge of this.challenges.open.values()) {
      if (
        challenge.owner === sessionId ||
        challenge.start.sessionId === sessionId ||
        (challenge.interaction &&
          "sessionId" in challenge.interaction &&
          challenge.interaction.sessionId === sessionId)
      ) {
        challenge.interaction = undefined;
        clearTimeout(challenge.poll);
      }
    }
    this.sessions.delete(sessionId);
    this.enabledSessions.delete(sessionId);
    this.watchedSessions.delete(sessionId);
    this.watchContexts.delete(sessionId);
    this.watchFrames.delete(sessionId);
    this.mainWorldFrames.delete(sessionId);
    this.adyenBlobHashes.delete(sessionId);
    if (this.byTarget.get(session.targetId) === session) {
      this.byTarget.delete(session.targetId);
    }
    for (const [key, watch] of this.adyenDetailsWatches) {
      if (watch.sessionId === sessionId) this.adyenDetailsWatches.delete(key);
    }
    this.adyenAwaiting3ds.delete(sessionId);
    this.relayedProfiles.delete(sessionId);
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

  /** Tracks the watch world's contexts, the only ones the binding is in. */
  private onExecutionContextChange(event: CdpEvent): void {
    const sessionId = event.sessionId;
    if (!sessionId || !this.sessions.has(sessionId)) return;
    if (!isRecord(event.params)) return;
    if (event.method === "Runtime.executionContextCreated") {
      const context = event.params.context;
      if (
        isRecord(context) &&
        typeof context.id === "number" &&
        isRecord(context.auxData) &&
        context.auxData.isDefault === true &&
        typeof context.auxData.frameId === "string"
      ) {
        const frames =
          this.mainWorldFrames.get(sessionId) ?? new Map<number, string>();
        frames.set(context.id, context.auxData.frameId);
        this.mainWorldFrames.set(sessionId, frames);
        return;
      }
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
        this.mainWorldFrames.get(sessionId)?.delete(id);
      }
    } else if (event.method === "Runtime.executionContextsCleared") {
      this.watchContexts.delete(sessionId);
      this.watchFrames.delete(sessionId);
      this.mainWorldFrames.delete(sessionId);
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
    this.sessions.set(session.sessionId, session);
    this.byTarget.set(session.targetId, session);
    return session;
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
      challenge: this.reserveChallenge(request, sessionId),
    };
    this.inflight.set(key, entry);
    if (
      !redirectWatch &&
      canContinueWithoutReading(
        request.method,
        request.url,
        postDataPlan(request) !== "empty",
        this.number,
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
      this.resolveChallenge(entry, undefined);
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
        this.relayedProfiles.get(this.pageOf(sessionId))?.has(profileId) ===
        true,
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
      readFramePublicKeyPem: async (frameId) => {
        const sources = [
          ["dom", () => this.readFrameDom(sessionId, frameId)],
          ["resource", () => this.readFrameResource(sessionId, frameId)],
          ["window", () => this.readFrameWindowKey(sessionId, frameId)],
        ] as const;
        for (const [source, read] of sources) {
          const pem = extractNeweggPublicKeyPem(await read());
          if (pem) {
            this.warn("newegg_key_pickup", {
              hasPublicKeyPem: true,
              pemLen: pem.length,
              keyBits: rsaKeyBits(pem),
              source,
            });
            return pem;
          }
        }
        this.warn("newegg_key_pickup", {
          hasPublicKeyPem: false,
          pemLen: 0,
          keyBits: 0,
          source: "none",
        });
        return undefined;
      },
    };
  }

  private async evaluateString(
    sessionId: string,
    expression: string,
    contextId: number,
  ): Promise<string> {
    const res = await this.connection
      .send(
        "Runtime.evaluate",
        { expression, contextId, returnByValue: true },
        sessionId,
      )
      .catch(() => null);
    return isRecord(res) &&
      isRecord(res.result) &&
      typeof res.result.value === "string"
      ? res.result.value
      : "";
  }

  private async readFrameDom(
    sessionId: string,
    frameId: string,
  ): Promise<string> {
    for (const [contextId, observedFrame] of this.watchFrames.get(sessionId) ??
      []) {
      if (observedFrame !== frameId) continue;
      const html = await this.evaluateString(
        sessionId,
        FRAME_HTML_SCRIPT,
        contextId,
      );
      if (html) return html;
    }
    const world = await this.connection
      .send(
        "Page.createIsolatedWorld",
        {
          frameId,
          worldName: "sapiom_newegg_key_read",
          grantUniveralAccess: false,
        },
        sessionId,
      )
      .catch(() => null);
    return isRecord(world) && typeof world.executionContextId === "number"
      ? this.evaluateString(
          sessionId,
          FRAME_HTML_SCRIPT,
          world.executionContextId,
        )
      : "";
  }

  private async readFrameResource(
    sessionId: string,
    frameId: string,
  ): Promise<string> {
    const tree = await this.connection
      .send("Page.getResourceTree", {}, sessionId)
      .catch(() => null);
    const node =
      isRecord(tree) && isRecord(tree.frameTree)
        ? resourceTreeFrame(tree.frameTree, frameId)
        : undefined;
    const url =
      node && isRecord(node.frame) && typeof node.frame.url === "string"
        ? node.frame.url
        : undefined;
    if (!url) return "";
    // A reply past CDP's 16 MiB message limit closes the socket: check first.
    const size = Array.isArray(node?.resources)
      ? node.resources.find((r) => isRecord(r) && r.url === url)?.contentSize
      : undefined;
    if (typeof size === "number" && size > NEWEGG_KEY_SOURCE_MAX) return "";
    const res = await this.connection
      .send("Page.getResourceContent", { frameId, url }, sessionId)
      .catch(() => null);
    if (!isRecord(res) || typeof res.content !== "string") return "";
    return res.base64Encoded === true
      ? Buffer.from(
          res.content.slice(0, Math.ceil(NEWEGG_KEY_SOURCE_MAX / 3) * 4),
          "base64",
        )
          .toString("utf8")
          .slice(0, NEWEGG_KEY_SOURCE_MAX)
      : res.content.slice(0, NEWEGG_KEY_SOURCE_MAX);
  }

  private async readFrameWindowKey(
    sessionId: string,
    frameId: string,
  ): Promise<string> {
    for (const [contextId, observedFrame] of this.mainWorldFrames.get(
      sessionId,
    ) ?? []) {
      if (observedFrame !== frameId) continue;
      const found = await this.evaluateString(
        sessionId,
        WINDOW_PUBLIC_KEY_SCRIPT,
        contextId,
      );
      if (found) return found;
    }
    return "";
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
    this.resolveChallenge(
      entry,
      read.kind === "unreadable" || !entry.challenge
        ? undefined
        : this.readChallenge(request, read.body),
    );
    if (read.kind === "unreadable") {
      return { action: "fail", reason: "unreadable_body" };
    }
    const adyen =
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
          )
        : { kind: "none" as const };
    if (handler.kind === "refused")
      return { action: "fail", reason: "handler_conflict" };
    if (
      handler.kind === "matched" &&
      !this.processorSelected(handler.profileId, handler.recognised.environment)
    )
      return { action: "fail", reason: "unsupported_encrypted_checkout" };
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
    const idempotencyKey = paymentIdempotencyKey(
      request.method,
      request.url,
      read.body,
    );
    let challenge = details?.challenge;
    let route: Pick<RelayRequest, "profileId" | "adyen" | "newegg">;
    let forwarded = this.options.profileId ? profileHeader : genericHeader;
    if (adyen || details) {
      if (adyen && !this.adyenSeen) {
        if (!this.unsupportedEncryptedCheckoutWarned) {
          this.unsupportedEncryptedCheckoutWarned = true;
          this.safeWarn("encrypted checkout has no supported PSP signal");
        }
        return { action: "fail", reason: "unsupported_encrypted_checkout" };
      }
      const clientKey = details?.challenge.clientKey ?? this.adyenClientKey();
      if (!clientKey) {
        this.safeWarn(
          this.adyenClientKeys.size > 1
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
      route = {
        profileId: handler.profileId,
        ...(handler.recognised.newegg
          ? { newegg: handler.recognised.newegg }
          : {}),
      };
      if (handler.recognised.forwardHeaders === "request") {
        forwarded = genericHeader;
      } else if (handler.recognised.forwardHeaders === "browser") {
        forwarded = browserHeader;
      } else {
        const names = new Set(
          handler.recognised.forwardHeaders.map((name) => name.toLowerCase()),
        );
        forwarded = (name) => names.has(name);
      }
    } else if (this.options.profileId) {
      route = { profileId: this.options.profileId };
    } else {
      route = {};
    }
    // PlaceOrderApi retries carry a fresh timestamp/nonce in the URL, so the
    // idempotency key can't catch a resend; lock the whole page instead.
    const placeOrderLock =
      handler.kind === "matched" &&
      handler.profileId === "newegg" &&
      !isNeweggSaveUrl(request.url)
        ? `newegg:place_order:${this.pageOf(entry.sessionId)}`
        : undefined;
    if (
      this.unknownKeys.has(idempotencyKey) ||
      (handler.kind === "matched" &&
        this.handlerUnknownKeys.get(handler.profileId)?.has(idempotencyKey)) ||
      (placeOrderLock !== undefined &&
        (this.neweggOrderInFlight.has(placeOrderLock) ||
          this.handlerUnknownKeys.get("newegg")?.has(placeOrderLock)))
    ) {
      return { action: "fail", reason: "unknown" };
    }
    const headers = forwardedHeaders(
      request.headers,
      forwarded,
      forwarded === browserHeader ? isHighEntropyClientHint : undefined,
    );
    if (!headers) return { action: "fail", reason: "headers_unrelayable" };
    // A handler can pin the Origin; Adyen checks the Origin a client key is
    // allowed for, and CDP can omit it.
    const origin =
      handler.kind === "matched" && handler.recognised.origin
        ? handler.recognised.origin
        : (adyen || details) && headers.origin === undefined
          ? pageOrigin
          : undefined;
    if (origin !== undefined) {
      if (
        headers.origin === undefined &&
        Object.keys(headers).length >= MAX_FORWARDED_HEADERS
      ) {
        // High-entropy hints, then cookies, are optional; preserve every
        // other merchant header.
        const hint = Object.keys(headers).filter(isHighEntropyClientHint).pop();
        if (hint !== undefined && forwarded === browserHeader)
          delete headers[hint];
        else delete headers.cookie;
        if (Object.keys(headers).length >= MAX_FORWARDED_HEADERS) {
          return { action: "fail", reason: "headers_unrelayable" };
        }
      }
      headers.origin = origin;
    }
    // Resolved before the relay answers, while the frame still knows its tab.
    const page = this.pageOf(entry.sessionId);
    // A second order sent while the first is relaying would carry the real
    // CVV too; claimed synchronously after the lock check so it can't race.
    if (placeOrderLock !== undefined)
      this.neweggOrderInFlight.add(placeOrderLock);
    let decision: Decision;
    try {
      decision = await this.awaitRelay(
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
      );
    } finally {
      if (placeOrderLock !== undefined)
        this.neweggOrderInFlight.delete(placeOrderLock);
    }
    if (
      handler.kind === "matched" &&
      decision.action === "fail" &&
      ["unknown", "timeout", "network"].includes(decision.reason)
    ) {
      const keys =
        this.handlerUnknownKeys.get(handler.profileId) ?? new Set<string>();
      keys.add(idempotencyKey);
      if (placeOrderLock !== undefined) keys.add(placeOrderLock);
      this.handlerUnknownKeys.set(handler.profileId, keys);
    }
    if (
      handler.kind === "matched" &&
      handler.profileId === "wix" &&
      request.url === WIX_TOKENIZE_URL &&
      decision.action === "relayed" &&
      decision.response.status === 200
    ) {
      // Arm before fulfilment: the page may send the continuation before CDP acknowledges the answer.
      const profiles = this.relayedProfiles.get(page) ?? new Set<string>();
      profiles.add("wix");
      this.relayedProfiles.set(page, profiles);
    }
    if (
      handler.kind === "matched" &&
      handler.profileId === "newegg" &&
      isNeweggSaveUrl(request.url)
    ) {
      if (
        decision.action === "relayed" &&
        isNeweggSaveSuccess(request.url, decision.response)
      ) {
        // Arms PlaceOrderApi; armed before fulfilment for the same reason as wix.
        const profiles = this.relayedProfiles.get(page) ?? new Set<string>();
        profiles.add("newegg");
        this.relayedProfiles.set(page, profiles);
      } else {
        // A failed save leaves no card to charge, so it clears any earlier arm.
        this.relayedProfiles.get(page)?.delete("newegg");
      }
    }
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
    for (const challenge of this.challenges.open.values()) {
      const interaction = challenge.interaction;
      const verification = challenge.verification;
      if (
        verification &&
        interaction &&
        "sessionId" in interaction &&
        interaction.sessionId === event.sessionId &&
        challenge.start.frameId === event.params.frameId &&
        typeof event.params.requestId === "string"
      ) {
        verification.requests.add(
          inflightKey(interaction.sessionId, event.params.requestId),
        );
        verification.generation++;
      }
    }
    const parsed = parsePaused(event.params);
    if (!parsed || !this.sessions.has(event.sessionId ?? "")) return;
    this.noteAdyenRequest(parsed.request);
    if (
      event.params.type !== "Document" ||
      !isRecord(event.params.redirectResponse)
    )
      return;
    const starts = new Set([
      ...this.challenges.log.filter(
        (entry): entry is ChallengeRequest => entry.kind === "request",
      ),
      ...[...this.challenges.open.values()].map((challenge) => challenge.start),
    ]);
    for (const start of starts) {
      if (
        start.networkId &&
        start.networkId === event.params.requestId &&
        start.sessionId === event.sessionId &&
        start.frameId === event.params.frameId &&
        (!start.challenge || start.challenge.interaction?.phase === "locating")
      ) {
        start.documentOrigin = eventUrl(parsed.request.url, this.number);
      }
    }
  }

  private onNetworkCompletion(event: CdpEvent): void {
    const requestId = readStringField(event.params, "requestId");
    if (!requestId) return;
    for (const challenge of this.challenges.open.values()) {
      const verification = challenge.verification;
      if (
        verification?.requests.delete(
          inflightKey(event.sessionId ?? "", requestId),
        )
      ) {
        verification.generation++;
      }
    }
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

  /** Two different keys give none: the card must not be encrypted to a guess. */
  private adyenClientKey(): string | undefined {
    const keys = this.adyenClientKeys;
    return keys.size === 1 ? [...keys][0] : undefined;
  }

  private async awaitRelay(
    relayRequest: RelayRequest,
    entry: Inflight,
  ): Promise<Decision> {
    const { idempotencyKey } = relayRequest;
    const flight = this.relayOnce(
      idempotencyKey,
      entry.requestOrdinal,
      (signal) => this.pollRelay(relayRequest, signal, entry.requestOrdinal),
    );
    entry.relayRequestOrdinal = flight.requestOrdinal;
    let response: RelayResponse;
    try {
      response = await failAfter(flight.promise, this.timeoutMs);
    } catch (error) {
      this.releaseWaiter(flight);
      return {
        action: "fail",
        reason: this.closed ? "detached" : failureReason(error),
      };
    }
    this.releaseWaiter(flight);
    if (this.closed) return { action: "fail", reason: "detached" };
    return this.decisionForOutcome(response, idempotencyKey);
  }

  private async pollRelay(
    relayRequest: RelayRequest,
    signal: AbortSignal,
    requestOrdinal: number,
  ): Promise<RelayResponse> {
    const { idempotencyKey } = relayRequest;
    let poll = 0;
    for (;;) {
      if (signal.aborted || this.closed) throw abortError(signal);
      if (this.unknownKeys.has(idempotencyKey)) {
        return { outcome: "unknown" };
      }
      try {
        const response = await this.postAttempt(
          relayRequest,
          signal,
          requestOrdinal,
        );
        if (response.outcome === "unknown") {
          this.unknownKeys.add(idempotencyKey);
        }
        if (!isRelayInProgress(response)) return response;
      } catch (error) {
        if (signal.aborted || this.closed || !isRetryableRelayError(error)) {
          throw error;
        }
      }
      poll += 1;
      await sleep(relayPollDelayMs(poll), signal);
    }
  }

  private async postAttempt(
    relayRequest: RelayRequest,
    signal: AbortSignal,
    requestOrdinal: number,
  ): Promise<RelayResponse> {
    const attempt = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      attempt.abort(new RelayTimeoutError());
    }, this.attemptTimeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      attempt.abort(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort);
    try {
      return await this.options.relay.relay(relayRequest, {
        signal: attempt.signal,
        ...(this.options.requestCorrelation ? { requestOrdinal } : {}),
      });
    } catch (error) {
      if (timedOut && !signal.aborted) throw new RelayTimeoutError();
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private readChallenge(
    request: PausedRequest,
    body: string,
  ): ChallengeObservation | undefined {
    const contentType = headerValue(request.headers, "content-type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (!contentType) {
      try {
        JSON.parse(body);
        return;
      } catch {
        // URLSearchParams accepts JSON with ampersands, so exclude JSON first.
      }
    }
    const fields = new Map(
      [...new URLSearchParams(body)].map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    let correlation: ChallengeObservation["correlation"];
    const encoded = fields.get("cres") ?? fields.get("creq");
    if (encoded) {
      try {
        const payload: unknown = JSON.parse(
          Buffer.from(encoded, "base64url").toString("utf8"),
        );
        if (isRecord(payload)) {
          for (const key of ["threeDSServerTransID", "acsTransID"] as const) {
            if (typeof payload[key] === "string" && payload[key]) {
              correlation ??= {};
              correlation[key] = payload[key];
            }
          }
        }
      } catch {
        // Opaque ACS payloads retain tab-based lifecycle matching.
      }
    } else if (
      (fields.has("pareq") || fields.has("pares")) &&
      fields.get("md")
    ) {
      correlation = { MD: fields.get("md")! };
    }
    return {
      origin: eventUrl(request.url, this.number),
      start: CHALLENGE_FIELDS.some((names) => fields.has(names.start)),
      end: CHALLENGE_FIELDS.some((names) => fields.has(names.end)),
      correlation,
    };
  }

  private reserveChallenge(
    request: PausedRequest,
    sessionId: string,
  ): ChallengeRequest | undefined {
    if (this.challenges.stopped || request.method.toUpperCase() !== "POST")
      return;
    const contentType = headerValue(request.headers, "content-type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (contentType && contentType !== "application/x-www-form-urlencoded") {
      return;
    }
    const page = topPageSession(this.sessions, sessionId);
    const pageId = page ? this.sessions.get(page)?.targetId : undefined;
    const receivedAt = performance.now();
    const entry: ChallengeRequest = {
      kind: "request",
      receivedAt,
      deadline:
        receivedAt +
        (this.options.challengeTimeoutMs ?? DEFAULT_CHALLENGE_TIMEOUT_MS),
      networkId: request.networkId,
      documentOrigin: eventUrl(request.url, this.number),
      owner: page ?? sessionId,
      sessionId,
      frameId: request.frameId,
      ...(pageId ? { pageId } : {}),
      observation: "pending",
      status: "pending",
      applied: false,
    };
    this.challenges.log.push(entry);
    // Reserve the deadline before reading, even when the start is still unknown.
    entry.timer = setTimeout(() => {
      this.challenges.timers.delete(entry.timer!);
      if (this.challenges.stopped) return;
      this.challenges.log.push({
        kind: "timeout",
        start: entry,
        applied: false,
      });
      this.advanceChallenges();
    }, this.options.challengeTimeoutMs ?? DEFAULT_CHALLENGE_TIMEOUT_MS);
    entry.timer.unref();
    this.challenges.timers.add(entry.timer);
    return entry;
  }

  private resolveChallenge(
    inflight: Inflight,
    observation: ChallengeObservation | undefined,
  ): void {
    const entry = inflight.challenge;
    if (this.challenges.stopped || !entry || entry.observation !== "pending")
      return;
    entry.observation = observation;
    this.advanceChallenges();
  }

  private clearChallengeTimer(entry: ChallengeRequest): void {
    if (!entry.timer) return;
    clearTimeout(entry.timer);
    this.challenges.timers.delete(entry.timer);
    entry.timer = undefined;
  }

  private advanceChallenges(): void {
    if (this.challenges.stopped) return;
    for (const entry of this.challenges.log) {
      if (entry.applied) continue;
      if (entry.kind === "request") {
        if (entry.observation === "pending") break;
        const open = this.challenges.open.get(entry.owner);
        if (
          entry.observation?.start &&
          !entry.observation.end &&
          open?.state === "open" &&
          (open.start.status === "pending" || open.start.status === "settling")
        )
          break;
      }
      entry.applied = true;
      if (entry.kind === "rejection") {
        const { challenge, interaction } = entry;
        if (
          !this.canResolveChallenge(challenge) ||
          challenge.interaction !== interaction ||
          interaction?.phase !== "waiting" ||
          challenge.navigation?.loading ||
          challenge.navigation?.scheduled ||
          entry.navigationGeneration !==
            (challenge.navigation?.generation ?? 0) ||
          challenge.verification?.requests.size ||
          entry.networkGeneration !== (challenge.verification?.generation ?? 0)
        )
          continue;
        if (interaction.attempt === 2) {
          challenge.state = "denied";
          this.challenges.open.delete(challenge.owner);
          this.clearChallengeTimer(challenge.start);
          entry.event = { ...challenge.start.event!, type: "challenge_denied" };
        } else {
          entry.event = {
            ...challenge.start.event!,
            origin: challenge.start.documentOrigin,
            type: "challenge_prompt",
            kind: "code",
            attempt: 2,
          };
        }
        continue;
      }
      if (entry.kind === "timeout") {
        const challenge = entry.start.challenge;
        if (
          challenge?.start === entry.start &&
          challenge.state !== "ended" &&
          challenge.state !== "denied" &&
          entry.start.event
        ) {
          if (this.challenges.open.get(challenge.owner) === challenge) {
            this.challenges.open.delete(challenge.owner);
          }
          if (challenge.state === "open") {
            challenge.state = "timed_out";
            clearTimeout(challenge.poll);
          }
          entry.event = { ...entry.start.event, type: "challenge_timeout" };
        }
        continue;
      }
      const observation = entry.observation;
      if (observation && observation !== "pending") {
        const { origin, start, end, correlation } = observation;
        const open = this.challenges.open.get(entry.owner);
        if (open && end) {
          const startObservation = open.start.observation;
          const expected =
            startObservation && startObservation !== "pending"
              ? startObservation.correlation
              : undefined;
          const shared =
            expected && correlation
              ? (
                  Object.keys(expected) as (keyof NonNullable<
                    typeof expected
                  >)[]
                ).filter((key) => correlation[key] !== undefined)
              : undefined;
          const matches =
            !shared ||
            (shared.length > 0 &&
              shared.every((key) => expected![key] === correlation![key]));
          if (matches && entry.receivedAt < open.start.deadline) {
            open.state = "ending";
            clearTimeout(open.poll);
            entry.challenge = open;
            entry.event = {
              type: "challenge_ended",
              origin,
              ...(entry.pageId ? { pageId: entry.pageId } : {}),
            };
            if (entry.status === "ready") this.completeChallenge(entry);
          }
        } else if (
          (!open || open.state === "ending") &&
          start &&
          !end &&
          entry.status !== "dropped"
        ) {
          // Mixed start/end forms while idle cannot establish a new challenge.
          entry.event = {
            type: "challenge",
            origin,
            ...(entry.pageId ? { pageId: entry.pageId } : {}),
          };
          const challenge: PageChallenge = {
            owner: entry.owner,
            start: entry,
            state: "open",
            interaction: { phase: "locating" },
            navigation: entry.frameId
              ? this.frameNavigation.get(entry.frameId)?.state
              : undefined,
            world: `sapiom-3ds-${++this.challengeSequence}`,
          };
          entry.challenge = challenge;
          this.challenges.open.set(entry.owner, challenge);
          continue;
        }
      }
      this.clearChallengeTimer(entry);
    }
    this.scheduleChallengeDelivery();
  }

  private completeChallenge(entry: ChallengeRequest): void {
    if (entry.event?.type !== "challenge_ended" || !entry.challenge) return;
    const challenge = entry.challenge;
    if (
      challenge.state === "ended" ||
      challenge.state === "timed_out" ||
      challenge.state === "denied"
    ) {
      entry.event = undefined;
      return;
    }
    challenge.state = "ended";
    if (this.challenges.open.get(challenge.owner) === challenge) {
      this.challenges.open.delete(challenge.owner);
    }
    this.clearChallengeTimer(challenge.start);
  }

  private beginChallengeSettlement(inflight: Inflight): void {
    if (this.challenges.stopped || !inflight.challenge) return;
    inflight.challenge.status = "settling";
    this.scheduleChallengeDelivery();
  }

  private settleChallenge(inflight: Inflight, continued: boolean): void {
    const entry = inflight.challenge;
    if (this.challenges.stopped || !entry) return;
    entry.status = continued ? "ready" : "dropped";
    if (continued) this.completeChallenge(entry);
    else {
      this.clearChallengeTimer(entry);
      if (this.challenges.open.get(entry.owner)?.start === entry) {
        this.challenges.open.delete(entry.owner);
      }
    }
    // A failed end retains its start's deadline because CRes never reached the merchant.
    this.advanceChallenges();
  }

  private scheduleChallengeDelivery(): void {
    if (this.challenges.stopped || this.challenges.drain) return;
    this.challenges.drain = setImmediate(() => {
      this.challenges.drain = undefined;
      this.deliverChallenges();
    });
  }

  private deliverChallenges(): void {
    const log = this.challenges.log;
    while (!this.challenges.stopped && log.length > 0 && log[0].applied) {
      const entry = log[0];
      const status =
        entry.kind === "request"
          ? entry.status
          : entry.kind === "timeout"
            ? entry.start.status
            : "ready";
      // A listener may detach, so even non-events wait for their decision's command.
      if (status === "pending" || (entry.event && status === "settling")) break;
      log.shift();
      if (entry.kind === "timeout") {
        const challenge = entry.start.challenge;
        if (
          !entry.event ||
          !challenge ||
          challenge.state === "ended" ||
          challenge.state === "denied"
        )
          continue;
        challenge.state = "timed_out";
      }
      if (
        entry.kind === "rejection" &&
        entry.event?.type === "challenge_prompt"
      ) {
        const { challenge, interaction } = entry;
        if (
          !this.canResolveChallenge(challenge) ||
          challenge.interaction !== interaction ||
          interaction?.phase !== "waiting" ||
          challenge.navigation?.loading ||
          challenge.navigation?.scheduled ||
          entry.navigationGeneration !==
            (challenge.navigation?.generation ?? 0) ||
          challenge.verification?.requests.size ||
          entry.networkGeneration !== (challenge.verification?.generation ?? 0)
        )
          continue;
        challenge.interaction = {
          ...interaction,
          sessionId: entry.sessionId,
          contextId: entry.contextId,
          phase: "code",
          attempt: 2,
        };
        challenge.verification = undefined;
      }
      if (
        entry.kind === "request" &&
        entry.event?.type === "challenge_ended" &&
        entry.challenge?.start.status !== "ready"
      )
        continue;
      if (entry.event && status === "ready") {
        this.emit(entry.event);
        if (
          entry.kind === "request" &&
          entry.event.type === "challenge" &&
          entry.challenge
        ) {
          void this.pollChallenge(entry.challenge);
        }
      }
    }
  }

  private canResolveChallenge(challenge: PageChallenge): boolean {
    return (
      !this.closed &&
      !this.challenges.stopped &&
      challenge.state === "open" &&
      performance.now() < challenge.start.deadline &&
      this.challenges.open.get(challenge.owner) === challenge &&
      challenge.interaction !== undefined &&
      this.sessions.has(challenge.owner) &&
      this.sessions.has(challenge.start.sessionId)
    );
  }

  private async pollChallenge(challenge: PageChallenge): Promise<void> {
    if (!this.canResolveChallenge(challenge) || !challenge.start.frameId)
      return;
    try {
      const pageOrigin = await readPageOrigin(
        this.connection,
        this.sessions,
        challenge.start.sessionId,
        topPageSession(this.sessions, challenge.start.sessionId),
      );
      if (
        !this.canResolveChallenge(challenge) ||
        !pageOrigin ||
        pageOrigin === challenge.start.documentOrigin
      )
        return;
      const candidates = [
        this.sessions.get(challenge.start.sessionId)!,
        ...[...this.sessions.values()].filter(
          (session) =>
            session.sessionId !== challenge.start.sessionId &&
            topPageSession(this.sessions, session.sessionId) ===
              challenge.owner,
        ),
      ];
      for (const session of candidates) {
        if (!this.canResolveChallenge(challenge)) return;
        try {
          const world = await this.connection.send(
            "Page.createIsolatedWorld",
            {
              frameId: challenge.start.frameId,
              worldName: challenge.world,
            },
            session.sessionId,
          );
          if (!this.canResolveChallenge(challenge)) return;
          if (!isRecord(world) || typeof world.executionContextId !== "number")
            continue;
          const contextId = world.executionContextId;
          const interaction = challenge.interaction!;
          const navigationGeneration = challenge.navigation?.generation ?? 0;
          const networkGeneration = challenge.verification?.generation ?? 0;
          const result = await this.connection.send(
            "Runtime.evaluate",
            {
              expression: challengeFormScript(
                challenge.start.documentOrigin,
                interaction.phase === "waiting"
                  ? interaction.attempt
                  : undefined,
                !!(
                  challenge.navigation?.loading ||
                  challenge.navigation?.scheduled
                ),
                navigationGeneration,
                !!challenge.verification?.requests.size,
                networkGeneration,
              ),
              contextId,
              returnByValue: true,
            },
            session.sessionId,
          );
          if (
            !this.canResolveChallenge(challenge) ||
            challenge.interaction !== interaction
          )
            return;
          const kind =
            isRecord(result) && isRecord(result.result)
              ? result.result.value
              : undefined;
          if (kind !== "app" && kind !== "code" && kind !== "waiting") continue;
          if (interaction.phase === "submitting") return;
          if (
            challenge.navigation?.loading ||
            challenge.navigation?.scheduled ||
            navigationGeneration !== (challenge.navigation?.generation ?? 0) ||
            !!challenge.verification?.requests.size ||
            networkGeneration !== (challenge.verification?.generation ?? 0)
          )
            continue;
          if (
            kind === "code" &&
            interaction.phase === "code" &&
            interaction.contextId === contextId &&
            interaction.sessionId === session.sessionId
          ) {
            break;
          } else if (kind === "code") {
            if (interaction.phase === "waiting") {
              if (
                !this.challenges.log.some(
                  (entry) =>
                    entry.kind === "rejection" &&
                    entry.challenge === challenge &&
                    entry.interaction === interaction,
                )
              ) {
                this.challenges.log.push({
                  kind: "rejection",
                  navigationGeneration,
                  networkGeneration,
                  sessionId: session.sessionId,
                  contextId,
                  challenge,
                  interaction,
                  applied: false,
                });
                this.advanceChallenges();
              }
              return;
            }
            const attempt =
              interaction.phase === "code" ? interaction.attempt : 1;
            challenge.interaction = {
              phase: "code",
              attempt,
              sessionId: session.sessionId,
              contextId,
            };
            this.emit({
              ...challenge.start.event!,
              origin: challenge.start.documentOrigin,
              type: "challenge_prompt",
              kind: "code",
              attempt,
            });
          } else if (kind === "app" && interaction.phase === "locating") {
            challenge.interaction = { phase: "app" };
            this.emit({
              ...challenge.start.event!,
              origin: challenge.start.documentOrigin,
              type: "challenge_prompt",
              kind: "app",
              attempt: 1,
            });
          }
          break;
        } catch {
          // Frame navigation invalidates execution contexts; retry until the existing deadline.
        }
      }
    } finally {
      if (this.canResolveChallenge(challenge)) {
        challenge.poll = setTimeout(() => {
          void this.pollChallenge(challenge);
        }, 100);
        challenge.poll.unref();
      }
    }
  }

  private async submitChallengeCode(
    pageId: string,
    code: string,
  ): Promise<boolean> {
    if (
      typeof code !== "string" ||
      code.trim().length === 0 ||
      typeof pageId !== "string"
    )
      return false;
    const challenge = [...this.challenges.open.values()].find(
      (open) => open.start.pageId === pageId,
    );
    if (!challenge || !this.canResolveChallenge(challenge)) return false;
    const interaction = challenge.interaction;
    if (
      interaction?.phase !== "code" ||
      challenge.navigation?.loading ||
      challenge.navigation?.scheduled
    )
      return false;
    challenge.interaction = { ...interaction, phase: "submitting" };
    let invoked = false;
    let stopCheckpoint: (() => void) | undefined;
    const pendingBodies = new Set<Promise<unknown>>();
    let bodyReadFailed = false;
    const matchesValue = (value: unknown): boolean => {
      if (!code || (typeof value !== "string" && typeof value !== "number"))
        return false;
      const text = String(value);
      const encoded = Buffer.from(code).toString("base64");
      const encodedUrl = Buffer.from(code).toString("base64url");
      return [
        code,
        encoded,
        encoded.replace(/=+$/, ""),
        encodedUrl,
        encodedUrl + "=".repeat((4 - (encodedUrl.length % 4)) % 4),
      ].includes(text);
    };
    const containsCode = (
      value: unknown,
      url = false,
      headers?: unknown,
    ): boolean => {
      if (typeof value !== "string") return false;
      if (url) {
        try {
          return [...new URL(value).searchParams.values()].some(matchesValue);
        } catch {
          return false;
        }
      }
      if (
        headerValue(headers, "content-type")
          .split(";")[0]
          .trim()
          .toLowerCase() === "application/x-www-form-urlencoded"
      )
        return [...new URLSearchParams(value).values()].some(matchesValue);
      if (value === code) return true;
      try {
        const leafMatches = (leaf: unknown): boolean =>
          matchesValue(leaf) ||
          (typeof leaf === "object" &&
            leaf !== null &&
            Object.values(leaf).some(leafMatches));
        return leafMatches(JSON.parse(value));
      } catch {
        if (value.startsWith("--") && value.includes("\r\n")) {
          const boundary = value.slice(0, value.indexOf("\r\n"));
          const delimiter = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return value
            .split(
              new RegExp(
                "\\r\\n(?=" + delimiter + "(?:\\r\\n|--(?:\\r\\n|$)))",
              ),
            )
            .some((part) => {
              const split = part.indexOf("\r\n\r\n");
              return (
                split >= 0 &&
                /content-disposition:\s*form-data;/i.test(
                  part.slice(0, split),
                ) &&
                matchesValue(part.slice(split + 4))
              );
            });
        }
        return [...new URLSearchParams(value).values()].some(matchesValue);
      }
    };
    const binding = `__sapiomChallengeEntryReady_${++this.challengeSequence}`;
    try {
      encodeURIComponent(code);
      const pageOrigin = await readPageOrigin(
        this.connection,
        this.sessions,
        challenge.start.sessionId,
        topPageSession(this.sessions, challenge.start.sessionId),
      );
      if (!this.canResolveChallenge(challenge)) return false;
      if (!pageOrigin || pageOrigin === challenge.start.documentOrigin) {
        challenge.interaction = interaction;
        return false;
      }
      const world = await this.connection.send(
        "Page.createIsolatedWorld",
        {
          frameId: challenge.start.frameId,
          worldName: challenge.world,
        },
        interaction.sessionId,
      );
      if (!this.canResolveChallenge(challenge)) return false;
      if (
        !isRecord(world) ||
        world.executionContextId !== interaction.contextId
      ) {
        challenge.interaction = interaction;
        return false;
      }
      if (challenge.navigation?.loading || challenge.navigation?.scheduled) {
        challenge.interaction = interaction;
        return false;
      }
      await this.connection.send(
        "Runtime.addBinding",
        { name: binding, executionContextId: interaction.contextId },
        interaction.sessionId,
      );
      if (!this.canResolveChallenge(challenge)) return false;
      if (challenge.navigation?.loading || challenge.navigation?.scheduled) {
        challenge.interaction = interaction;
        return false;
      }
      challenge.verification = { requests: new Set(), generation: 0 };
      const navigationGeneration = challenge.navigation?.generation ?? 0;
      const verification = challenge.verification;
      stopCheckpoint = this.connection.onEvent((event) => {
        if (
          event.method === "Network.requestWillBeSent" &&
          event.sessionId === interaction.sessionId &&
          event.params.frameId === challenge.start.frameId &&
          typeof event.params.requestId === "string" &&
          isRecord(event.params.request)
        ) {
          const request = event.params.request;
          if (
            containsCode(request.url, true) ||
            containsCode(request.postData, false, request.headers)
          )
            verification.triggered = true;
          else if (
            request.postData === undefined &&
            request.hasPostData === true
          ) {
            const body = this.connection
              .send(
                "Network.getRequestPostData",
                { requestId: event.params.requestId },
                interaction.sessionId,
              )
              .then((result) => {
                if (
                  isRecord(result) &&
                  containsCode(result.postData, false, request.headers)
                )
                  verification.triggered = true;
              })
              .catch(() => {
                bodyReadFailed = true;
              });
            pendingBodies.add(body);
            void body.finally(() => pendingBodies.delete(body));
          }
          return;
        }
        if (
          event.method !== "Runtime.bindingCalled" ||
          event.sessionId !== interaction.sessionId ||
          event.params.executionContextId !== interaction.contextId ||
          event.params.name !== binding
        )
          return;
        void (async () => {
          while (pendingBodies.size) await Promise.all([...pendingBodies]);
          if (!code) return;
          const safe =
            !bodyReadFailed &&
            this.canResolveChallenge(challenge) &&
            challenge.interaction?.phase === "submitting" &&
            challenge.interaction.contextId === interaction.contextId &&
            !challenge.verification?.triggered &&
            !challenge.navigation?.loading &&
            !challenge.navigation?.scheduled &&
            navigationGeneration === (challenge.navigation?.generation ?? 0);
          await this.connection
            .send(
              "Runtime.evaluate",
              {
                expression: `globalThis.__sapiomChallengeForm?.entryReady?.(${safe})`,
                contextId: interaction.contextId,
                returnByValue: true,
              },
              interaction.sessionId,
            )
            .catch(() => {});
        })().catch(() => {});
      });
      const browserClock = await this.connection.send(
        "Runtime.evaluate",
        {
          expression: "performance.now()",
          contextId: interaction.contextId,
          returnByValue: true,
        },
        interaction.sessionId,
      );
      if (!this.canResolveChallenge(challenge)) return false;
      if (
        !isRecord(browserClock) ||
        !isRecord(browserClock.result) ||
        typeof browserClock.result.value !== "number" ||
        !Number.isFinite(browserClock.result.value) ||
        challenge.navigation?.loading ||
        challenge.navigation?.scheduled
      ) {
        challenge.interaction = interaction;
        return false;
      }
      const browserDeadline =
        browserClock.result.value +
        challenge.start.deadline -
        performance.now();
      invoked = true;
      const result = await this.connection.send(
        "Runtime.callFunctionOn",
        {
          functionDeclaration: `async function(code, origin, binding, deadline) {
          if (location.origin !== origin || document.readyState !== "complete") return false;
          const form = globalThis.__sapiomChallengeForm;
          if (!form || !form.ready()) return false;
          let input = form.input;
          const canEnter = (element) => element.type !== "number" || !/[^0-9]/.test(code);
          if (!canEnter(input)) return false;
          delete form.responseSince;
          let submitted = false;
          let triggered = false;
          const onSubmit = () => { submitted = true; };
          const checkpoint = async () => {
            await Promise.resolve();
            if (typeof requestAnimationFrame === "function") {
              await new Promise(resolve => {
                const timer = setTimeout(resolve, 50);
                requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
              });
            }
            const safe = await new Promise(resolve => {
              const timer = typeof setTimeout === "function" ? setTimeout(() => resolve(false), 1000) : undefined;
              const requestedAt = performance.now();
              form.entryReady = (safe) => { if (timer !== undefined) clearTimeout(timer); resolve(safe && performance.now() - requestedAt <= ${CHALLENGE_ENTRY_AUTHORIZATION_MAX_AGE_MS}); };
              globalThis[binding]("");
            });
            delete form.entryReady;
            if (!safe || submitted) triggered = true;
            return !triggered;
          };
          const enter = async (element) => {
            if (performance.now() >= deadline) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, code);
            element.dispatchEvent(new Event("input", { bubbles: true }));
            element.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, ${CHALLENGE_ENTRY_DEBOUNCE_MS}));
            return true;
          };
          document.addEventListener?.("submit", onSubmit, true);
          try {
            if (!await checkpoint()) return false;
            if (!form.ready() || form.input !== input) return false;
            if (!await enter(input)) return false;
            if (!await checkpoint()) return;
            if (!form.ready()) return false;
            if (form.input !== input) {
              input = form.input;
              if (!canEnter(input)) return false;
              if (!await enter(input)) return false;
              if (!await checkpoint()) return;
              if (!form.ready() || form.input !== input) return false;
            }
            if (form.submit.disabled || form.submit.matches?.(":disabled") ||
                form.submit.isConnected === false || input.isConnected === false ||
                ("form" in form.submit && form.submit.form !== input.form)) return false;
            const submit = form.submit;
            const valid = input.form.noValidate || submit.formNoValidate || input.form.checkValidity();
            if (!await checkpoint()) return;
            if (!valid) return false;
            if (!form.ready() || form.input !== input || form.submit !== submit ||
                submit.disabled || submit.matches?.(":disabled") ||
                submit.isConnected === false || input.isConnected === false ||
                ("form" in submit && submit.form !== input.form)) return false;
            if (!input.form.noValidate && !submit.formNoValidate &&
                Array.from(input.form.elements).some(control => control.willValidate && !control.validity.valid)) return;
            if (performance.now() >= deadline) return false;
            submit.click();
            return true;
          } finally {
            document.removeEventListener?.("submit", onSubmit, true);
          }
        }`,
          executionContextId: interaction.contextId,
          arguments: [
            { value: code },
            { value: challenge.start.documentOrigin },
            { value: binding },
            { value: browserDeadline },
          ],
          returnByValue: true,
          awaitPromise: true,
        },
        interaction.sessionId,
      );
      if (!this.canResolveChallenge(challenge)) return false;
      let value =
        isRecord(result) && isRecord(result.result)
          ? result.result.value
          : undefined;
      if (
        value === false &&
        (challenge.verification?.triggered ||
          navigationGeneration !== (challenge.navigation?.generation ?? 0))
      )
        value = undefined;
      challenge.interaction = {
        ...interaction,
        phase: value === false ? "code" : "waiting",
      };
      if (value === false) challenge.verification = undefined;
      return value === true;
    } catch {
      if (this.canResolveChallenge(challenge)) {
        challenge.interaction = invoked
          ? { ...interaction, phase: "waiting" }
          : interaction;
      }
      return false;
    } finally {
      stopCheckpoint?.();
      code = "";
      await this.connection
        .send("Runtime.removeBinding", { name: binding }, interaction.sessionId)
        .catch(() => {});
    }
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
      this.unknownKeys.add(idempotencyKey);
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
    this.beginChallengeSettlement(entry);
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
      this.settleChallenge(entry, continued);
      return continued;
    }
    entry.phase = { status: "done" };
    try {
      await failRequest(this.connection, entry.sessionId, entry.requestId);
      return true;
    } finally {
      this.inflight.delete(entry.key);
      this.settleChallenge(entry, false);
    }
  }

  private async fulfil(
    entry: Inflight,
    response: RelayedHttpResponse,
  ): Promise<Fulfilment> {
    if (entry.phase.status !== "open") return "refused";
    this.beginChallengeSettlement(entry);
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
      this.settleChallenge(entry, false);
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

  private relayOnce(
    key: string,
    requestOrdinal: number,
    start: (signal: AbortSignal) => Promise<RelayResponse>,
  ): Flight {
    const existing = this.relayFlights.get(key);
    if (existing && !existing.controller.signal.aborted) {
      existing.waiters += 1;
      return existing;
    }
    const controller = new AbortController();
    const promise = start(controller.signal).finally(() => {
      const current = this.relayFlights.get(key);
      if (current?.controller === controller) this.relayFlights.delete(key);
    });
    void promise.catch(() => {});
    const flight: Flight = { controller, waiters: 1, promise, requestOrdinal };
    this.relayFlights.set(key, flight);
    return flight;
  }

  private releaseWaiter(flight: Flight): void {
    flight.waiters -= 1;
    if (flight.waiters > 0) return;
    flight.controller.abort();
  }

  private clearChallenges(): void {
    this.challenges.stopped = true;
    for (const timer of this.challenges.timers) clearTimeout(timer);
    this.challenges.timers.clear();
    for (const challenge of this.challenges.open.values())
      clearTimeout(challenge.poll);
    this.challenges.open.clear();
    this.frameNavigation.clear();
    this.challenges.log.length = 0;
    if (this.backlog)
      this.backlog = this.backlog.filter((event) => !("origin" in event));
    clearImmediate(this.challenges.drain);
    this.challenges.drain = undefined;
  }

  private async detach(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearChallenges();
    this.buffering = false;
    this.backlog = null;
    this.adyenDetailsWatches.clear();
    for (const flight of this.relayFlights.values()) flight.controller.abort();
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

const CHALLENGE_ENTRY_DEBOUNCE_MS = 800;
const CHALLENGE_ENTRY_AUTHORIZATION_MAX_AGE_MS = 500;
const CHALLENGE_APP_SETTLE_MS = 2000;

function challengeFormScript(
  origin: string,
  waitingAttempt: 1 | 2 | undefined,
  navigationPending: boolean,
  navigationGeneration: number,
  networkPending: boolean,
  networkGeneration: number,
): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return;
    const state = globalThis.__sapiomChallengeForm ??= {};
    if (state.navigationGeneration !== ${navigationGeneration}) {
      state.navigationGeneration = ${navigationGeneration};
      delete state.noCodeSince;
    }
    if (document.readyState !== "complete" || !document.body?.firstElementChild || ${navigationPending}) {
      delete state.noCodeSince;
      delete state.responseSince;
    }
    if (!document.body?.firstElementChild) return;
    const app = () => {
      if (document.readyState !== "complete" || ${navigationPending}) return;
      state.noCodeSince ??= performance.now();
      return performance.now() - state.noCodeSince >= ${CHALLENGE_APP_SETTLE_MS} ? "app" : undefined;
    };
    const visible = (element) => {
      if (![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0) || getComputedStyle(element).visibility !== "visible") return false;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).opacity === "0") return false;
      }
      return true;
    };
    state.inspect = () => {
      const inputs = [...document.querySelectorAll("input")].filter((input) =>
        ["text", "password", "tel", "number"].includes(input.type) && visible(input) && !input.disabled && !input.matches?.(":disabled"));
      if (inputs.length !== 1) return app();
      const input = inputs[0];
      const form = input.form;
      if (!form) return app();
      delete state.noCodeSince;
      state.input = input;
      return "code";
    };
    state.ready = () => {
      if (state.inspect() !== "code") return false;
      const submits = [...state.input.form.elements].filter((button) =>
        button.type === "submit" && visible(button) &&
        ![button.textContent, button.value, button.getAttribute?.("aria-label")].some((label) =>
          /resend|send\\s+again|new\\s+code|cancel|back|another\\s+method|other\\s+method|try\\s+another\\s+way/i.test(label ?? "")));
      if (submits.length !== 1) return false;
      state.submit = submits[0];
      return true;
    };
    const kind = state.inspect();
    if (!${waitingAttempt ?? 0}) return kind;
    const responseKey = "${waitingAttempt}:${navigationGeneration}:${networkGeneration}";
    if (state.responseKey !== responseKey) {
      state.responseKey = responseKey;
      delete state.responseSince;
    }
    if (kind !== "code" || !state.ready() || state.submit.disabled || state.submit.matches?.(":disabled") || document.readyState !== "complete" || ${navigationPending} || ${networkPending}) {
      delete state.responseSince;
      return "waiting";
    }
    state.responseSince ??= performance.now();
    return performance.now() - state.responseSince >= ${CHALLENGE_APP_SETTLE_MS} ? "code" : "waiting";
  })()`;
}

/**
 * The relay profile for an Adyen secured-fields payment, whatever profile the
 * attach names: the relay encrypts the real card to the page's client key.
 */
const ADYEN_CHECKOUT_PROFILE = "adyen-checkout";

function inflightKey(sessionId: string, requestId: string): string {
  return `${sessionId}\n${requestId}`;
}

function isRelayInProgress(response: RelayResponse): boolean {
  return (
    response.outcome === "refused" && response.reason === "relay_in_progress"
  );
}

function relayPollDelayMs(attempt: number): number {
  const shift = Math.min(Math.max(attempt, 1) - 1, 10);
  return Math.min(RELAY_POLL_INITIAL_MS * 2 ** shift, RELAY_POLL_MAX_MS);
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function failureReason(error: unknown): FailureReason {
  return isRelayTimeout(error) ? "timeout" : "network";
}

function failAfter<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new RelayTimeoutError());
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof Error ? error : new Error("Payment relay failed"),
        );
      },
    );
  });
}

type BodyReadFailure =
  | "missing_network_id"
  | "command_failed"
  | "empty_body_reply"
  | "multipart_file_omitted"
  | "text_not_exact";
type PostDataPlan = "inline" | "entries" | "fetch" | "empty";

// The entries' bytes come first: Chrome's inline postData is already decoded, lossily.
function postDataPlan(request: PausedRequest): PostDataPlan {
  const entries = request.postDataEntries ?? [];
  const complete =
    entries.length > 0 &&
    entries.every(
      (entry) => typeof entry.bytes === "string" && entry.bytes.length > 0,
    );
  if (complete) return "entries";
  if (typeof request.postData === "string" && request.postData.length > 0) {
    return "inline";
  }
  if (entries.length > 0 || request.hasPostData) return "fetch";
  return "empty";
}

/** UTF-8 text of some bytes, and whether it is exactly those bytes. */
function utf8Text(bytes: Buffer): { text: string; exact: boolean } {
  const text = bytes.toString("utf8");
  return { text, exact: Buffer.from(text, "utf8").equals(bytes) };
}

/** Text whose bytes are unknown: a replacement character may stand for bytes lost decoding it. */
function decodedText(text: string): { text: string; exact: boolean } {
  return { text, exact: !text.includes("\uFFFD") };
}

async function readBody(
  connection: CdpConnection,
  sessionId: string,
  request: PausedRequest,
  reportFailure: (reason: BodyReadFailure) => void,
): Promise<{ text: string; exact: boolean } | undefined> {
  const plan = postDataPlan(request);
  if (plan === "empty") return { text: "", exact: true };
  if (plan === "inline") return decodedText(request.postData ?? "");
  if (plan === "entries") {
    return utf8Text(
      Buffer.concat(
        (request.postDataEntries ?? []).map((entry) =>
          Buffer.from(entry.bytes ?? "", "base64"),
        ),
      ),
    );
  }
  if (!request.networkId) {
    reportFailure("missing_network_id");
    return undefined;
  }
  try {
    const result = await connection.send(
      "Network.getRequestPostData",
      { requestId: request.networkId },
      sessionId,
    );
    const postData = readStringField(result, "postData");
    if (!postData) {
      reportFailure("empty_body_reply");
      return undefined;
    }
    const body =
      isRecord(result) && result.base64Encoded === true
        ? utf8Text(Buffer.from(postData, "base64"))
        : decodedText(postData);
    if (isMultipart(request.headers) && multipartOmitsFileBytes(body.text)) {
      reportFailure("multipart_file_omitted");
      return undefined;
    }
    return body;
  } catch {
    reportFailure("command_failed");
    return undefined;
  }
}

async function readPageOrigin(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  sessionId: string,
  pageSessionId: string | undefined,
): Promise<string | undefined> {
  if (pageSessionId) {
    const fromPage = await originFromSession(
      connection,
      sessions,
      pageSessionId,
    );
    if (fromPage) return fromPage;
  }
  const ancestors = await connection
    .send(
      "Runtime.evaluate",
      {
        expression:
          "location.ancestorOrigins[location.ancestorOrigins.length - 1]",
        returnByValue: true,
      },
      sessionId,
    )
    .catch(() => null);
  const value = evaluatedString(ancestors);
  if (value && /^https?:\/\//.test(value)) return value;
  return undefined;
}

/**
 * The top-level page's origin and path, read from the page session that gave
 * `pageOrigin`. A frame's `location.ancestorOrigins` has no path, so with no
 * top page the caller leaves `pageUrl` out; so does a page that detached.
 */
async function readPageUrl(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  pageSessionId: string,
  pageOrigin: string,
  heldNumber: string,
): Promise<string | undefined> {
  if (!sessions.has(pageSessionId)) return undefined;
  const evaluated = await connection
    .send(
      "Runtime.evaluate",
      {
        expression: "location.origin + location.pathname",
        returnByValue: true,
      },
      pageSessionId,
    )
    .catch(() => null);
  const url =
    originAndPath(evaluatedString(evaluated)) ??
    originAndPath(sessions.get(pageSessionId)?.url);
  if (!url || !isPageOrigin(url, pageOrigin)) return undefined;
  return textHoldsPlaceholderNumber(url, heldNumber) ? undefined : url;
}

/** `origin + pathname` of an http(s) URL; query, fragment and userinfo dropped. */
function originAndPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return undefined;
    }
    return url.origin + url.pathname;
  } catch {
    return undefined;
  }
}

async function originFromSession(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  sessionId: string,
): Promise<string | undefined> {
  const evaluated = await connection
    .send(
      "Runtime.evaluate",
      { expression: "location.origin", returnByValue: true },
      sessionId,
    )
    .catch(() => null);
  const value = evaluatedString(evaluated);
  if (value && /^https?:\/\//.test(value)) return value;
  const url = sessions.get(sessionId)?.url;
  if (!url) return undefined;
  try {
    const origin = new URL(url).origin;
    return /^https?:\/\//.test(origin) ? origin : undefined;
  } catch {
    return undefined;
  }
}

// Sliced in the page so the CDP reply stays far below its 16 MiB message limit.
const FRAME_HTML_SCRIPT = `document.documentElement ? document.documentElement.innerHTML.slice(0, ${NEWEGG_KEY_SOURCE_MAX}) : ""`;

/**
 * Key-like strings from the frame's globals, one per line, for
 * extractNeweggPublicKeyPem to validate. Reads only own enumerable data
 * properties: a getter or method could run page code or change page state.
 * Never enters another window (a child frame is a different page). `budget`
 * counts only strings and objects inspected, so built-ins, handlers and
 * functions can't exhaust it before page globals; `steps` bounds the walk.
 */
const WINDOW_PUBLIC_KEY_SCRIPT = String.raw`(() => {
  let budget = 500;
  let steps = 50000;
  let size = 0;
  const found = [];
  const seen = new Set();
  const keep = (text) => {
    if (size + text.length > ${NEWEGG_KEY_SOURCE_MAX}) return;
    size += text.length + 1;
    found.push(text);
  };
  // Read through the descriptor: value.window could run a page getter.
  // A window's own "window" is an accessor; a cross-origin one's too.
  const isWindow = (value) => {
    try {
      const desc = Object.getOwnPropertyDescriptor(value, "window");
      return !!desc && (!!desc.get || desc.value === value);
    } catch {
      return true;
    }
  };
  const scan = (owner, depth) => {
    let names;
    try {
      names = Object.keys(owner);
    } catch {
      return;
    }
    for (const name of names) {
      if (budget <= 0 || --steps < 0) return;
      let desc;
      try {
        desc = Object.getOwnPropertyDescriptor(owner, name);
      } catch {
        continue;
      }
      if (!desc || !("value" in desc)) continue;
      const value = desc.value;
      if (typeof value === "string") {
        budget--;
        if (value.includes("-----BEGIN PUBLIC KEY-----")) keep(JSON.stringify(value));
        else if (/^(public)?key$/i.test(name) && value.length >= 48)
          keep('"Key":' + JSON.stringify(value));
      } else if (
        value &&
        typeof value === "object" &&
        depth < 2 &&
        !seen.has(value) &&
        !isWindow(value)
      ) {
        seen.add(value);
        budget--;
        scan(value, depth + 1);
      }
    }
  };
  scan(window, 1);
  return found.join("\n");
})()`;

function resourceTreeFrame(
  tree: unknown,
  frameId: string,
): Record<string, unknown> | undefined {
  if (!isRecord(tree)) return undefined;
  if (isRecord(tree.frame) && tree.frame.id === frameId) return tree;
  if (!Array.isArray(tree.childFrames)) return undefined;
  for (const child of tree.childFrames) {
    const found = resourceTreeFrame(child, frameId);
    if (found) return found;
  }
  return undefined;
}

function frameTreeContains(tree: unknown, targetId: string): boolean {
  if (!isRecord(tree)) return false;
  if (isRecord(tree.frame) && tree.frame.id === targetId) return true;
  return (
    Array.isArray(tree.childFrames) &&
    tree.childFrames.some((child) => frameTreeContains(child, targetId))
  );
}

function topPageSession(
  sessions: Map<string, Session>,
  sessionId: string,
): string | undefined {
  let current: string | undefined = sessionId;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const session = sessions.get(current);
    if (!session) break;
    if (session.type === "page") return current;
    if (!session.parentSessionId) break;
    current = session.parentSessionId;
  }
  const pages = [...sessions.values()].filter(
    (session) => session.type === "page",
  );
  if (pages.length === 1) return pages[0].sessionId;
  return undefined;
}

const FORWARDED_HEADERS = new Set([
  "accept",
  "content-type",
  "shopify-identification-signature",
]);

/** Headers of the connection, or set by whoever sends the request on. */
const UNFORWARDED_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The relay accepts at most this many headers, each name and value within these lengths. */
const MAX_FORWARDED_HEADERS = 32;
const MAX_HEADER_NAME_LENGTH = 128;
const MAX_HEADER_VALUE_LENGTH = 8192;

const ANALYTICS_COOKIE_NAMES = [
  "_ga",
  "_gid",
  "_gat",
  "_fbp",
  "_fbc",
  "_ttp",
  "_clck",
  "_clsk",
];
const ANALYTICS_COOKIE_PREFIXES = [
  "_ga_",
  "_gat_",
  "_gcl_",
  "_hj",
  "_uet",
  "ajs_",
  "amplitude",
  "amp_",
  "mp_",
  "_tt_",
  "_pin_",
];

const profileHeader = (key: string) => FORWARDED_HEADERS.has(key);
const adyenHeader = (key: string) =>
  key === "accept" || key === "content-type" || key === "origin";
const browserHeader = (key: string) =>
  !UNFORWARDED_HEADERS.has(key) && !key.startsWith(":");
const LOW_ENTROPY_CLIENT_HINTS = new Set([
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
]);
/** Extra client hints a browser adds on request; dropped first at the header cap. */
const isHighEntropyClientHint = (key: string) =>
  key.startsWith("sec-ch-") && !LOW_ENTROPY_CLIENT_HINTS.has(key);
const genericHeader = (key: string) =>
  browserHeader(key) &&
  !key.startsWith("sec-fetch-") &&
  !key.startsWith("sec-ch-");

function isPageOrigin(url: string, pageOrigin: string): boolean {
  try {
    return new URL(url).origin === pageOrigin;
  } catch {
    return false;
  }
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

/**
 * The headers relayed with a paused request, or `undefined` when the relay
 * can't take every non-cookie header that should go: past its limits, a header
 * would be dropped, and the merchant could refuse the changed request after the card
 * was sent. Which header matters (a CSRF token, an authorization) can't be
 * told from its name, so none is chosen. The cookie and `optional` headers
 * fill whatever room is left, in that order.
 */
function forwardedHeaders(
  raw: unknown,
  forwarded: (key: string) => boolean,
  optional?: (key: string) => boolean,
): Record<string, string> | undefined {
  // No prototype: a header named `__proto__` is kept, and one named
  // `constructor` counts toward the limit like any other.
  const out: Record<string, string> = Object.create(null);
  let unrelayable = false;
  let cookie: string | undefined;
  const optionals: [string, string][] = [];
  const entries: [string, string][] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string"
      ) {
        entries.push([entry[0], entry[1]]);
        continue;
      }
      if (isRecord(entry) && typeof entry.name === "string") {
        entries.push([
          entry.name,
          typeof entry.value === "string" ? entry.value : "",
        ]);
      }
    }
  } else if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string") entries.push([key, value]);
    }
  }
  // Headers a Connection header names are hop-by-hop too (RFC 9110 §7.6.1).
  const hopByHop = new Set<string>();
  for (const [name, value] of entries) {
    if (name.toLowerCase() !== "connection") continue;
    for (const token of value.split(",")) {
      const nominated = token.trim().toLowerCase();
      if (nominated) hopByHop.add(nominated);
    }
  }
  const take = (name: string, value: string) => {
    const key = name.toLowerCase();
    if (
      UNFORWARDED_HEADERS.has(key) ||
      key.startsWith("proxy-") ||
      hopByHop.has(key) ||
      !forwarded(key)
    )
      return;
    if (key === "cookie") {
      cookie = value;
      return;
    }
    if (optional?.(key)) {
      optionals.push([key, value]);
      return;
    }
    if (
      key.length > MAX_HEADER_NAME_LENGTH ||
      value.length > MAX_HEADER_VALUE_LENGTH ||
      (!(key in out) && Object.keys(out).length >= MAX_FORWARDED_HEADERS)
    ) {
      unrelayable = true;
      return;
    }
    out[key] = value;
  };
  for (const [name, value] of entries) take(name, value);
  if (unrelayable) return undefined;
  const addOptionals = () => {
    for (const [key, value] of optionals) {
      if (Object.keys(out).length >= MAX_FORWARDED_HEADERS) break;
      if (
        key.length <= MAX_HEADER_NAME_LENGTH &&
        value.length <= MAX_HEADER_VALUE_LENGTH
      )
        out[key] = value;
    }
    return out;
  };
  if (cookie !== undefined && Object.keys(out).length < MAX_FORWARDED_HEADERS) {
    if (cookie.length > MAX_HEADER_VALUE_LENGTH) {
      cookie = cookie
        .split(";")
        .map((pair) => pair.trim())
        .filter((pair) => {
          if (!pair) return false;
          const name = pair.split("=", 1)[0].trim();
          return (
            !ANALYTICS_COOKIE_NAMES.includes(name) &&
            !ANALYTICS_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
          );
        })
        .join("; ");
      if (!cookie) return addOptionals();
    }
    if (cookie.length <= MAX_HEADER_VALUE_LENGTH) out.cookie = cookie;
  }
  return addOptionals();
}

function parseAttachedTarget(value: unknown):
  | {
      sessionId: string;
      waitingForDebugger: boolean;
      targetInfo: { targetId: string; type: string; url: string };
    }
  | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string") return undefined;
  if (!isRecord(value.targetInfo)) return undefined;
  const info = value.targetInfo;
  if (typeof info.targetId !== "string" || typeof info.type !== "string") {
    return undefined;
  }
  return {
    sessionId: value.sessionId,
    waitingForDebugger: value.waitingForDebugger === true,
    targetInfo: {
      targetId: info.targetId,
      type: info.type,
      url: typeof info.url === "string" ? info.url : "",
    },
  };
}

function parsePaused(
  value: unknown,
): { requestId: string; request: PausedRequest } | undefined {
  if (!isRecord(value) || typeof value.requestId !== "string") return undefined;
  if (!isRecord(value.request)) return undefined;
  const request = value.request;
  return {
    requestId: value.requestId,
    request: {
      url: typeof request.url === "string" ? request.url : "",
      method: typeof request.method === "string" ? request.method : "GET",
      headers: request.headers,
      ...(typeof value.frameId === "string" ? { frameId: value.frameId } : {}),
      ...(typeof value.resourceType === "string"
        ? { resourceType: value.resourceType }
        : {}),
      postData:
        typeof request.postData === "string" ? request.postData : undefined,
      hasPostData: request.hasPostData === true,
      postDataEntries: parsePostDataEntries(request.postDataEntries),
      ...(typeof value.networkId === "string" && value.networkId.length > 0
        ? { networkId: value.networkId }
        : {}),
    },
  };
}

function parsePostDataEntries(
  value: unknown,
): { bytes?: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: { bytes?: string }[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      entries.push({});
      continue;
    }
    entries.push(typeof entry.bytes === "string" ? { bytes: entry.bytes } : {});
  }
  return entries;
}

function parseTargetInfoChange(
  value: unknown,
): { targetId: string; url: string } | undefined {
  if (!isRecord(value) || !isRecord(value.targetInfo)) return undefined;
  const info = value.targetInfo;
  if (typeof info.targetId !== "string" || typeof info.url !== "string") {
    return undefined;
  }
  return { targetId: info.targetId, url: info.url };
}

function evaluatedString(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.result)) return undefined;
  return typeof value.result.value === "string"
    ? value.result.value
    : undefined;
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function headerValue(headers: unknown, name: string): string {
  const wanted = name.toLowerCase();
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        entry[0].toLowerCase() === wanted
      ) {
        return entry[1];
      }
      if (
        isRecord(entry) &&
        typeof entry.name === "string" &&
        entry.name.toLowerCase() === wanted &&
        typeof entry.value === "string"
      ) {
        return entry.value;
      }
    }
    return "";
  }
  if (isRecord(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted && typeof value === "string") {
        return value;
      }
    }
  }
  return "";
}

function isMultipart(headers: unknown): boolean {
  return headerValue(headers, "content-type")
    .toLowerCase()
    .includes("multipart/");
}

// The retrieved body keeps a file part's filename header and drops its bytes.
function multipartOmitsFileBytes(body: string): boolean {
  return /content-disposition:[^\r\n]*[;\s]filename\s*\*?=/i.test(body);
}

async function armFetch(
  connection: CdpConnection,
  session: Session,
): Promise<Error | undefined> {
  if (session.fetchEnabled) return;
  try {
    await connection
      .send("Network.enable", {}, session.sessionId)
      .catch(() => {});
    await connection.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "*", requestStage: "Request" }] },
      session.sessionId,
    );
  } catch (error) {
    return error instanceof Error ? error : new Error("CDP command failed");
  }
  session.fetchEnabled = true;
}

/**
 * False when the browser refused to continue and the request was failed
 * instead. With `interceptResponse` this one request pauses again at its
 * answer; every other request stays at the Request stage.
 */
async function continueRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
  interceptResponse = false,
): Promise<boolean> {
  try {
    await connection.send(
      "Fetch.continueRequest",
      { requestId, ...(interceptResponse ? { interceptResponse } : {}) },
      sessionId,
    );
    return true;
  } catch {
    await failRequest(connection, sessionId, requestId);
    return false;
  }
}

async function readResponseBody(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
): Promise<string | undefined> {
  try {
    const result = await connection.send(
      "Fetch.getResponseBody",
      { requestId },
      sessionId,
    );
    const body = readStringField(result, "body");
    if (body === undefined) return undefined;
    return isRecord(result) && result.base64Encoded === true
      ? Buffer.from(body, "base64").toString("utf8")
      : body;
  } catch {
    return undefined;
  }
}

function isFinalAdyenResult(code: AdyenResultCode): boolean {
  return ["Authorised", "Refused", "Error", "Cancelled"].includes(code);
}

/**
 * A pause at the Response stage, which only a request continued with
 * `interceptResponse` reaches. `status` is missing when it failed before an
 * answer.
 */
function responseStage(
  params: Record<string, unknown>,
): { status?: number; redirect?: boolean } | undefined {
  const status = params.responseStatusCode;
  if (typeof status === "number") {
    return {
      status,
      redirect:
        [301, 302, 303, 307, 308].includes(status) &&
        headerValue(params.responseHeaders, "location").length > 0,
    };
  }
  return params.responseErrorReason !== undefined ? {} : undefined;
}

async function failRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
): Promise<void> {
  await connection
    .send(
      "Fetch.failRequest",
      { requestId, errorReason: "BlockedByClient" },
      sessionId,
    )
    .catch(() => {});
}

async function fulfillRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
  response: RelayedHttpResponse,
): Promise<void> {
  const responseHeaders = [
    ...Object.entries(response.headers).flatMap(([name, value]) => {
      if (RESPONSE_HOP.has(name.toLowerCase())) return [];
      return [{ name, value }];
    }),
    ...(response.setCookies ?? []).map((value) => ({
      name: "Set-Cookie",
      value,
    })),
  ];
  await connection.send(
    "Fetch.fulfillRequest",
    {
      requestId,
      responseCode: response.status,
      responseHeaders,
      body: Buffer.from(response.body, "utf8").toString("base64"),
    },
    sessionId,
  );
}

function parseTargetInfos(
  value: unknown,
): { targetId: string; type: string; url: string }[] {
  if (!isRecord(value) || !Array.isArray(value.targetInfos)) return [];
  const infos: { targetId: string; type: string; url: string }[] = [];
  for (const entry of value.targetInfos) {
    if (!isRecord(entry)) continue;
    if (typeof entry.targetId !== "string" || typeof entry.type !== "string") {
      continue;
    }
    infos.push({
      targetId: entry.targetId,
      type: entry.type,
      url: typeof entry.url === "string" ? entry.url : "",
    });
  }
  return infos;
}

function readAttachedSessionId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string") return undefined;
  return value.sessionId.length > 0 ? value.sessionId : undefined;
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
