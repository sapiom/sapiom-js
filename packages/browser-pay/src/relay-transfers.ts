import { isDeepStrictEqual } from "node:util";
import { type RelayRequest, type RelayResponse } from "./contract.js";
import {
  isRetryableRelayError,
  RelayTimeoutError,
  type PaymentRelay,
} from "./relay.js";

const RELAY_POLL_INITIAL_MS = 200;
const RELAY_POLL_MAX_MS = 2_000;
interface Flight {
  requestOrdinal: number;
  promise: Promise<RelayResponse>;
  controller: AbortController;
  waiters: number;
  attempts: { retried: boolean };
  checkout?: {
    page: string;
    pageUrl?: string;
    headers: Record<string, string>;
  };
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

export function failAfter<T>(promise: Promise<T>, ms: number): Promise<T> {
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

export class RelayTransfers {
  private readonly relayFlights = new Map<string, Flight>();
  private readonly unknownKeys = new Set<string>();
  private closed = false;

  constructor(
    private readonly options: {
      relay: PaymentRelay;
      requestCorrelation?: boolean;
    },
    private readonly attemptTimeoutMs: number,
  ) {}

  isUnknown(key: string): boolean {
    return this.unknownKeys.has(key);
  }

  close(): void {
    this.closed = true;
    for (const flight of this.relayFlights.values()) flight.controller.abort();
  }

  acquire(
    request: RelayRequest,
    ordinal: number,
    captureRuleId?: string,
    checkoutPage?: string,
  ) {
    const flight = this.relayOnce(
      request.idempotencyKey,
      ordinal,
      (signal, attempts) =>
        this.pollRelay(request, signal, ordinal, attempts, captureRuleId),
      checkoutPage === undefined
        ? undefined
        : {
            page: checkoutPage,
            pageUrl: request.pageUrl,
            headers: { ...request.request.headers },
          },
    );
    if (!flight) return;
    let released = false;
    return {
      requestOrdinal: flight.requestOrdinal,
      promise: flight.promise,
      get retried() {
        return flight.attempts.retried;
      },
      release: () => {
        if (released) return;
        released = true;
        this.releaseWaiter(flight);
        return flight.waiters === 0;
      },
    };
  }

  private async pollRelay(
    relayRequest: RelayRequest,
    signal: AbortSignal,
    requestOrdinal: number,
    attempts: Flight["attempts"],
    captureRuleId?: string,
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
          captureRuleId,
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
      attempts.retried = true;
      poll += 1;
      await sleep(relayPollDelayMs(poll), signal);
    }
  }

  private async postAttempt(
    relayRequest: RelayRequest,
    signal: AbortSignal,
    requestOrdinal: number,
    captureRuleId?: string,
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
        ...(captureRuleId ? { captureRuleId } : {}),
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

  private relayOnce(
    key: string,
    requestOrdinal: number,
    start: (
      signal: AbortSignal,
      attempts: Flight["attempts"],
    ) => Promise<RelayResponse>,
    checkout?: Flight["checkout"],
  ): Flight | undefined {
    const existing = this.relayFlights.get(key);
    if (existing && !existing.controller.signal.aborted) {
      // Method, URL and body form the wire key. The attached purchase fixes
      // the merchant and profile, but its tab, checkout path and headers can vary.
      if (!isDeepStrictEqual(existing.checkout, checkout)) return;
      existing.waiters += 1;
      return existing;
    }
    const controller = new AbortController();
    const attempts = { retried: false };
    const promise = start(controller.signal, attempts).finally(() => {
      const current = this.relayFlights.get(key);
      if (current?.controller === controller) this.relayFlights.delete(key);
    });
    void promise.catch(() => {});
    const flight: Flight = {
      controller,
      waiters: 1,
      attempts,
      promise,
      requestOrdinal,
      checkout,
    };
    this.relayFlights.set(key, flight);
    return flight;
  }

  private releaseWaiter(flight: Flight): void {
    flight.waiters -= 1;
    if (flight.waiters > 0) return;
    flight.controller.abort();
  }
}
