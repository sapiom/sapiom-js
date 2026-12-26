import { CaptureRulesError, readRulesText } from "./capture/response.js";
import { isRecord } from "./guards.js";
import {
  prepareOrderScreenshot,
  MAX_SCREENSHOT_BYTES,
  type OrderScreenshot,
} from "./order-screenshot.js";
import {
  assertCredentialMayTravel,
  credentialFetch,
  resolveCredentialPolicy,
  type CredentialPolicy,
} from "@sapiom/analytics-core/credential";

import {
  adyenResultRefusal,
  parseAdyenResultResponse,
  parseHandoverReportResponse,
  parseRelayResponse,
  type AdyenResultRequest,
  type AdyenResultResponse,
  type HandoverReport,
  type RelayRequest,
  type RelayResponse,
} from "./contract.js";

export interface RelayCallOptions {
  /** Local match evidence for the managed caller. Never part of an HTTP relay body. */
  captureRuleId?: string;
  /** SDK-local correlation only; httpPaymentRelay never puts this in the wire request. */
  requestOrdinal?: number;
  signal?: AbortSignal;
}

export interface PaymentRelay {
  /** One authenticated rules lookup, bound to the same purchase as relay. */
  captureRules?(
    request: {
      injectionRef: string;
      pageOrigin: string;
      versions: number[];
      capabilities: string[];
    },
    signal: AbortSignal,
  ): Promise<{ transactionId: string; text: string }>;
  relay(
    request: RelayRequest,
    options?: RelayCallOptions,
  ): Promise<RelayResponse>;
  /**
   * Tells the backend Adyen's final answer after 3-D Secure when the page
   * sent its details through the merchant's own server, out of the relay's
   * sight. A relay without this method reports nothing.
   */
  adyenResult?(
    request: AdyenResultRequest,
    options?: RelayCallOptions,
  ): Promise<AdyenResultResponse>;
  /**
   * Tells the backend the placeholder number was typed and no request carried
   * it, with the hosts that identify the checkout's processor. A relay
   * without this method reports nothing.
   */
  handoverReport?(
    report: HandoverReport,
    options?: RelayCallOptions,
  ): Promise<{ recorded: boolean }>;
}

export interface HttpRelayOptions {
  baseUrl: string;
  apiKey?: string;
  transactionId: string;
  fetchImpl?: typeof fetch;
}

export class RelayTimeoutError extends Error {
  constructor() {
    super("Payment relay timed out");
    this.name = "RelayTimeoutError";
  }
}

export function isRelayTimeout(error: unknown): boolean {
  return error instanceof RelayTimeoutError || isAbortError(error);
}

const ROUTER_STATUS = new Set([502, 503, 504]);

export class RelayHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryable?: boolean;
  constructor(status: number, code?: string, retryable?: boolean) {
    super(`Payment relay failed (HTTP ${status})`);
    this.name = "RelayHttpError";
    this.status = status;
    if (code !== undefined) this.code = code;
    if (retryable !== undefined) this.retryable = retryable;
  }
}

export class RelayTransportError extends Error {
  constructor() {
    super("Payment relay failed");
    this.name = "RelayTransportError";
  }
}

export function isRetryableRelayError(error: unknown): boolean {
  if (isRelayTimeout(error)) return true;
  if (error instanceof RelayTransportError) return true;
  return error instanceof RelayHttpError && ROUTER_STATUS.has(error.status);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function assertBaseUrl(baseUrl: string, policy: CredentialPolicy): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Payment relay baseUrl must be a valid URL");
  }
  if (
    baseUrl.includes("#") ||
    baseUrl.includes("?") ||
    url.hash ||
    url.search
  ) {
    throw new Error(
      "Payment relay baseUrl must not contain a query or fragment",
    );
  }
  // Refuse at construction, not on the first payment.
  assertCredentialMayTravel(url, policy);
}

function requireHttpOptions(options: HttpRelayOptions): {
  baseUrl: string;
  apiKey: string;
  transactionId: string;
  fetchImpl: typeof fetch;
  policy: CredentialPolicy;
} {
  if (!options || typeof options.baseUrl !== "string" || !options.baseUrl) {
    throw new Error("Payment relay baseUrl is required");
  }
  const policy = resolveCredentialPolicy(undefined, {
    label: "@sapiom/browser-pay",
  });
  assertBaseUrl(options.baseUrl, policy);
  if (!options.transactionId) {
    throw new Error("Payment relay transactionId is required");
  }
  const apiKey = options.apiKey ?? process.env.SAPIOM_API_KEY;
  if (!apiKey) {
    throw new Error(
      "SAPIOM_API_KEY is required for the payment relay HTTP client",
    );
  }
  return {
    baseUrl: options.baseUrl.replace(/\/$/, ""),
    apiKey,
    transactionId: options.transactionId,
    fetchImpl: options.fetchImpl ?? fetch,
    policy,
  };
}

function transportError(error: unknown, signal?: AbortSignal): Error {
  if (error instanceof RelayTimeoutError) return error;
  if (signal?.aborted || isAbortError(error)) return new RelayTimeoutError();
  return new RelayTransportError();
}

async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

type HttpConfig = ReturnType<typeof requireHttpOptions>;

/**
 * POSTs JSON under the transaction path and returns the 2xx body
 * text. With `readErrorBody`, a non-2xx, non-redirect body is returned too.
 */
async function postTransaction(
  config: HttpConfig,
  path: string,
  payload: unknown,
  signal: AbortSignal | undefined,
  readErrorBody = false,
  redirectError?: (status: number) => Error,
): Promise<{ status: number; text: string }> {
  const url = `${config.baseUrl}/v1/transactions/${encodeURIComponent(config.transactionId)}/${path}`;
  let response: Response;
  try {
    response = await credentialFetch(
      config.fetchImpl,
      url,
      {
        method: "POST",
        redirect: "manual",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      },
      { header: "x-api-key", value: config.apiKey },
      config.policy,
    );
  } catch (error) {
    throw transportError(error, signal);
  }
  const redirect = response.status >= 300 && response.status < 400;
  const ok = response.status >= 200 && response.status < 300;
  if (redirect || (!ok && !readErrorBody)) {
    await discardBody(response);
    if (redirect) {
      throw (
        redirectError?.(response.status) ??
        new Error("Payment relay refused a redirect")
      );
    }
    throw new RelayHttpError(response.status);
  }
  try {
    return {
      status: response.status,
      text:
        path === "payment/relay/rules"
          ? await readRulesText(response)
          : await response.text(),
    };
  } catch (error) {
    if (error instanceof CaptureRulesError) throw error;
    throw transportError(error, signal);
  }
}

export function httpPaymentRelay(options: HttpRelayOptions): PaymentRelay {
  const config = requireHttpOptions(options);
  return {
    async captureRules(request, signal) {
      const { text } = await postTransaction(
        config,
        "payment/relay/rules",
        request,
        signal,
      );
      return { transactionId: config.transactionId, text };
    },
    async relay(request, call) {
      const { status, text } = await postTransaction(
        config,
        "payment/relay",
        request,
        call?.signal,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      if (parsed !== undefined) {
        try {
          return parseRelayResponse(parsed);
        } catch {
          // The thrown error must not include the response text.
        }
      }
      throw new Error(`Payment relay failed (HTTP ${status})`);
    },
    async adyenResult(request, call) {
      const { status, text } = await postTransaction(
        config,
        "payment/adyen/result",
        {
          injectionRef: request.injectionRef,
          resultCode: request.resultCode,
          ...(request.pspReference !== undefined
            ? { pspReference: request.pspReference }
            : {}),
        },
        call?.signal,
        true,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // The thrown error must not include the response text.
      }
      if (status < 200 || status >= 300) {
        const refusal = adyenResultRefusal(status, parsed);
        if (refusal) return refusal;
        throw new RelayHttpError(status);
      }
      return parseAdyenResultResponse(parsed);
    },
    async handoverReport(report, call) {
      const { text } = await postTransaction(
        config,
        "payment/handover-report",
        {
          injectionRef: report.injectionRef,
          reason: report.reason,
          typedFrameHost: report.typedFrameHost,
          frameHosts: report.frameHosts,
          scriptHosts: report.scriptHosts,
          sdkVersion: report.sdkVersion,
        },
        call?.signal,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // The thrown error must not include the response text.
      }
      return parseHandoverReportResponse(parsed);
    },
  };
}

export interface OrderCharged {
  amount: string;
  currency: string;
}

export interface ReportOrderResult {
  status: "placed" | "not_placed";
  orderNumber: string | null;
  charged:
    | (OrderCharged & {
        matchesPaymentCurrency: boolean;
        exceedsAuthorized: boolean | null;
      })
    | null;
  screenshot: {
    contentType: "image/png" | "image/jpeg";
    bytes: number;
    sha256: string;
  } | null;
  reportedAt: string;
}

export type ReportOrderOptions = HttpRelayOptions &
  RelayCallOptions & {
    screenshot?: OrderScreenshot;
  } & (
    | { status: "placed"; orderNumber: string; charged?: OrderCharged }
    | { status: "not_placed"; orderNumber?: string; charged?: never }
  );

function validOrderNumber(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length <= 128 &&
    !/\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
      value,
    )
  );
}

function validCharged(value: unknown): value is OrderCharged {
  return (
    isRecord(value) &&
    typeof value.amount === "string" &&
    /^\d{1,12}(\.\d{1,4})?$/.test(value.amount) &&
    Number(value.amount) > 0 &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency)
  );
}

function isReportTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
  );
}

function invalidReceipt() {
  return new TypeError("Order report returned an invalid response");
}

function parseReceipt(
  value: unknown,
  invalid: () => TypeError,
): ReportOutcomeResult["order"] {
  if (!isRecord(value) || !isRecord(value.order)) throw invalid();
  const { status, orderNumber, charged, screenshot, reportedAt } = value.order;
  if (
    (status !== "placed" && status !== "not_placed" && status !== "unknown") ||
    !(orderNumber === null || validOrderNumber(orderNumber)) ||
    (status === "placed" && orderNumber !== null && !orderNumber.trim()) ||
    (status === "unknown" && (orderNumber !== null || screenshot !== null)) ||
    !isReportTime(reportedAt)
  )
    throw invalid();
  let parsedCharged: ReportOrderResult["charged"] = null;
  if (charged !== null) {
    if (
      !validCharged(charged) ||
      !isRecord(charged) ||
      status !== "placed" ||
      typeof charged.matchesPaymentCurrency !== "boolean" ||
      (charged.matchesPaymentCurrency
        ? typeof charged.exceedsAuthorized !== "boolean"
        : charged.exceedsAuthorized !== null)
    )
      throw invalid();
    parsedCharged = {
      amount: charged.amount,
      currency: charged.currency,
      matchesPaymentCurrency: charged.matchesPaymentCurrency,
      exceedsAuthorized: charged.exceedsAuthorized as boolean | null,
    };
  }
  let parsedScreenshot: ReportOrderResult["screenshot"] = null;
  if (screenshot !== null) {
    if (
      !isRecord(screenshot) ||
      (screenshot.contentType !== "image/png" &&
        screenshot.contentType !== "image/jpeg") ||
      typeof screenshot.bytes !== "number" ||
      !Number.isInteger(screenshot.bytes) ||
      screenshot.bytes <= 0 ||
      screenshot.bytes > MAX_SCREENSHOT_BYTES ||
      typeof screenshot.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(screenshot.sha256)
    )
      throw invalid();
    parsedScreenshot = {
      contentType: screenshot.contentType,
      bytes: screenshot.bytes,
      sha256: screenshot.sha256,
    };
  }
  return {
    status,
    orderNumber,
    charged: parsedCharged,
    screenshot: parsedScreenshot,
    reportedAt,
  };
}

/** Compatibility path for callers that only need the original order receipt. */
export async function reportOrder(
  options: ReportOrderOptions,
): Promise<ReportOrderResult> {
  const receipt = parseReceipt(await submitOutcome(options), invalidReceipt);
  const { status, orderNumber } = receipt;
  if (status === "unknown" || (status === "placed" && !orderNumber))
    throw invalidReceipt();
  return { ...receipt, status };
}

async function submitOutcome(
  options: ReportOrderOptions | ReportOutcomeOptions,
  evidence?: ReturnType<typeof outcomeEvidence>,
): Promise<unknown> {
  if (!isRecord(options)) throw new TypeError("Invalid order report");
  const {
    status: orderStatus,
    orderNumber,
    charged: chargedInput,
    screenshot: screenshotInput,
    transactionId,
    baseUrl,
    apiKey,
    fetchImpl,
    signal,
  } = options;
  const charged = chargedInput && {
    amount: chargedInput.amount,
    currency: chargedInput.currency,
  };
  const screenshotOptions = isRecord(screenshotInput)
    ? "page" in screenshotInput
      ? { page: screenshotInput.page, sessionId: screenshotInput.sessionId }
      : { contentType: screenshotInput.contentType, data: screenshotInput.data }
    : screenshotInput;
  if (
    (orderStatus !== "placed" &&
      orderStatus !== "not_placed" &&
      !(evidence && orderStatus === "unknown")) ||
    (orderNumber !== undefined && !validOrderNumber(orderNumber)) ||
    (orderStatus === "placed" &&
      (!evidence || orderNumber !== undefined) &&
      !orderNumber?.trim()) ||
    (orderStatus === "unknown" && screenshotInput !== undefined) ||
    (evidence && orderStatus !== "placed" && orderNumber !== undefined) ||
    (charged !== undefined &&
      (orderStatus !== "placed" || !validCharged(charged)))
  )
    throw new TypeError("Invalid order report");
  const config = requireHttpOptions({
    baseUrl,
    apiKey,
    transactionId,
    fetchImpl,
  });
  const screenshot =
    screenshotOptions === undefined
      ? undefined
      : await prepareOrderScreenshot(screenshotOptions);
  const { status, text } = await postTransaction(
    config,
    "order",
    {
      status: orderStatus,
      ...evidence,
      ...(orderNumber !== undefined ? { orderNumber: orderNumber.trim() } : {}),
      ...(charged !== undefined
        ? {
            charged: {
              amount: charged.amount,
              currency: charged.currency,
            },
          }
        : {}),
      ...(screenshot !== undefined ? { screenshot } : {}),
    },
    signal,
    true,
    (status) => new RelayHttpError(status, "unrecognized"),
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Response text can contain credentials and must not reach errors.
  }
  if (status !== 200) {
    const code = isRecord(parsed) ? parsed.code : undefined;
    throw new RelayHttpError(
      status,
      typeof code === "string" &&
        code.length <= 48 &&
        (/^[a-z]+(_[a-z]+)*$/.test(code) || /^[A-Z]+(_[A-Z]+)*$/.test(code))
        ? code.toLowerCase()
        : "unrecognized",
      isRecord(parsed) && typeof parsed.retryable === "boolean"
        ? parsed.retryable
        : undefined,
    );
  }
  return parsed;
}

const stages = [
  "cart",
  "details",
  "payment",
  "submitted",
  "confirmed",
] as const;
const blockers = [
  "captcha",
  "bot_wall",
  "login_required",
  "page_not_loading",
  "step_limit",
  "gave_up",
  "item_unavailable",
  "not_shippable",
  "needs_info",
  "buyer_canceled",
  "other",
] as const;
type Stage = (typeof stages)[number];
type Blocker = (typeof blockers)[number];

type CheckoutAttempt =
  | { injectionRef: string; paymentTransactionId?: never }
  | { paymentTransactionId: string; injectionRef?: never };

export type ReportOutcomeOptions = HttpRelayOptions &
  RelayCallOptions &
  CheckoutAttempt & {
    /** Use the same UUID and contents when retrying a lost report. */
    reportId?: string;
    stage?: Stage;
    /** Sanitized summary only. Omit page contents, personal data and credentials. */
    details?: string;
    runId?: string;
    requestId?: string;
    sdkReason?: string;
    observedAt?: string;
    provenance?: "browser_page" | "processor_response";
    processorCode?: string;
    processorReference?: string;
    processorReason?: string;
    processorEvidenceSource?: "merchant_response" | "relay_response";
    screenshotSha256?: string;
    /** UUID of evidence retained by the caller. */
    evidenceReference?: string;
  } & (
    | {
        status: "placed";
        orderNumber?: string;
        charged?: OrderCharged;
        screenshot?: OrderScreenshot;
        finalize?: never;
        blocker?: never;
      }
    | {
        status: "not_placed";
        blocker?: Blocker;
        finalize?: true;
        screenshot?: OrderScreenshot;
        orderNumber?: never;
        charged?: never;
      }
    | {
        status: "unknown";
        blocker?: Blocker;
        finalize?: never;
        screenshot?: never;
        orderNumber?: never;
        charged?: never;
      }
  );

export interface ReportOutcomeResult {
  order: Omit<ReportOrderResult, "status"> & {
    status: ReportOutcomeOptions["status"];
  };
  reportId?: string;
  version: string;
  reportedOutcome: {
    source: "agent";
    reportedAt: string;
    stage?: Stage;
    blocker?: Blocker;
  } & (
    | { status: "placed"; orderNumber?: string; charged?: OrderCharged }
    | { status: "not_placed" | "unknown"; orderNumber?: never; charged?: never }
  );
  nextAction: {
    type:
      | "reconcile_checkout"
      | "none"
      | "wait"
      | "closed"
      | "blocked"
      | "payment_submitted";
    actor: "human" | "none" | "system";
    reason?: string;
    message?: string;
    retryAfterSeconds?: number;
  };
}

function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)
  );
}

// Preserve the exact original idempotency key on retries even if the response
// serializes the UUID with a different case.
function matchesReportId(sent: string | undefined, echoed: unknown) {
  if (sent === undefined) return echoed === undefined || echoed === null;
  return uuid(echoed) && sent.toLowerCase() === echoed.toLowerCase();
}

function outcomeLabel(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value);
}

function optionalText(value: unknown, max: number) {
  return (
    value === undefined ||
    (typeof value === "string" &&
      value.length <= max &&
      !value.includes("\0") &&
      !/[\uD800-\uDFFF]/u.test(value))
  );
}

function outcomeEvidence(options: ReportOutcomeOptions) {
  if (!isRecord(options)) throw new TypeError("Invalid checkout outcome");
  const {
    injectionRef,
    paymentTransactionId,
    reportId,
    runId,
    requestId,
    status,
    stage,
    blocker,
    details,
    sdkReason,
    observedAt,
    provenance,
    processorCode,
    processorReference,
    processorReason,
    processorEvidenceSource,
    screenshotSha256,
    evidenceReference,
    finalize,
  } = options;
  if (
    (injectionRef === undefined) === (paymentTransactionId === undefined) ||
    [
      injectionRef,
      paymentTransactionId,
      reportId,
      runId,
      requestId,
      evidenceReference,
    ].some((id) => id !== undefined && !uuid(id)) ||
    (status === "placed" && blocker !== undefined) ||
    (stage !== undefined && !stages.includes(stage)) ||
    (blocker !== undefined && !blockers.includes(blocker)) ||
    !optionalText(details, 4000) ||
    !optionalText(processorReason, 256) ||
    (sdkReason !== undefined &&
      (typeof sdkReason !== "string" ||
        !/^[a-z][a-z_]{0,63}$/.test(sdkReason))) ||
    (observedAt !== undefined &&
      (!isReportTime(observedAt) || observedAt.length > 40)) ||
    (provenance !== undefined &&
      provenance !== "browser_page" &&
      provenance !== "processor_response") ||
    [processorCode, processorReference].some(
      (value) =>
        value !== undefined &&
        (typeof value !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value)),
    ) ||
    (processorEvidenceSource !== undefined &&
      processorEvidenceSource !== "merchant_response" &&
      processorEvidenceSource !== "relay_response") ||
    (screenshotSha256 !== undefined &&
      (typeof screenshotSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(screenshotSha256))) ||
    (finalize !== undefined && (status !== "not_placed" || finalize !== true))
  )
    throw new TypeError("Invalid checkout outcome");

  return {
    injectionRef,
    paymentTransactionId,
    reportId,
    runId,
    requestId,
    stage,
    blocker,
    details,
    sdkReason,
    observedAt,
    provenance,
    processorCode,
    processorReference,
    processorReason,
    processorEvidenceSource,
    screenshotSha256,
    evidenceReference,
    finalize,
  };
}

/** Report evidence for one attempt. A later observation may have already resolved an unknown outcome. */
export async function reportOutcome(
  options: ReportOutcomeOptions,
): Promise<ReportOutcomeResult> {
  const evidence = outcomeEvidence(options);
  const result = await submitOutcome(options, evidence);
  const invalid = () =>
    new TypeError(
      "Invalid checkout outcome response. Check the existing purchase. Do not pay again.",
    );
  if (
    !isRecord(result) ||
    !isRecord(result.reportedOutcome) ||
    !isRecord(result.nextAction)
  )
    throw invalid();
  const order = parseReceipt(result, invalid);
  const { version, reportId, reportedOutcome, nextAction } = result;
  const { reportedAt } = reportedOutcome;
  const orderNumber = reportedOutcome.orderNumber ?? undefined;
  const charged = reportedOutcome.charged ?? undefined;
  const { type, actor } = nextAction;
  const reason = nextAction.reason ?? undefined;
  const message = nextAction.message ?? undefined;
  const retryAfterSeconds = nextAction.retryAfterSeconds ?? undefined;
  const stageLabel = reportedOutcome.stage ?? undefined;
  const blockerLabel = reportedOutcome.blocker ?? undefined;
  const stage = stages.find((value) => value === stageLabel);
  const blocker = blockers.find((value) => value === blockerLabel);
  if (
    typeof version !== "string" ||
    !version.trim() ||
    !matchesReportId(evidence.reportId, reportId) ||
    reportedOutcome.status !== order.status ||
    reportedOutcome.source !== "agent" ||
    reportedAt !== order.reportedAt ||
    (orderNumber !== undefined &&
      (order.status !== "placed" ||
        typeof orderNumber !== "string" ||
        orderNumber !== order.orderNumber)) ||
    (charged !== undefined &&
      (order.status !== "placed" ||
        !validCharged(charged) ||
        charged.amount !== order.charged?.amount ||
        charged.currency !== order.charged.currency)) ||
    (stageLabel !== undefined && !outcomeLabel(stageLabel)) ||
    (blockerLabel !== undefined && !outcomeLabel(blockerLabel)) ||
    !outcomeLabel(type) ||
    !outcomeLabel(actor) ||
    type === "payment_ready" ||
    (order.status === "unknown" && type === "none") ||
    (reason !== undefined && typeof reason !== "string") ||
    (message !== undefined && typeof message !== "string") ||
    (retryAfterSeconds !== undefined &&
      (typeof retryAfterSeconds !== "number" ||
        !Number.isFinite(retryAfterSeconds) ||
        retryAfterSeconds < 0))
  )
    throw invalid();
  // New vocabulary can describe a recorded report. Never pass an unfamiliar
  // instruction or its message through to an agent that might act on it.
  const action: ReportOutcomeResult["nextAction"] =
    stageLabel === stage &&
    blockerLabel === blocker &&
    ((type === "reconcile_checkout" && actor === "human") ||
      (type === "wait" && actor === "system") ||
      ((type === "closed" ||
        type === "none" ||
        type === "blocked" ||
        type === "payment_submitted") &&
        actor === "none"))
      ? {
          type,
          actor,
          ...(reason !== undefined && { reason }),
          ...(message !== undefined && { message }),
          ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
        }
      : { type: "reconcile_checkout", actor: "human" };
  return {
    order,
    ...(evidence.reportId !== undefined && { reportId: evidence.reportId }),
    version,
    reportedOutcome: {
      ...(order.status === "placed"
        ? {
            status: order.status,
            ...(orderNumber !== undefined && { orderNumber }),
            ...(charged !== undefined && {
              charged: { amount: charged.amount, currency: charged.currency },
            }),
          }
        : { status: order.status }),
      source: "agent",
      reportedAt,
      ...(stage && { stage }),
      ...(blocker && { blocker }),
    },
    nextAction: action,
  };
}
