import { randomUUID } from "node:crypto";

import {
  CredentialChannelError,
  credentialFetch,
  resolveCredentialPolicy,
  type Credential,
  type CredentialPolicy,
} from "@sapiom/analytics-core/credential";

/**
 * Request configuration for the HTTP client
 */
export interface HttpRequestConfig {
  method?: string;
  url: string;
  params?: Record<string, any>;
  body?: any;
  headers?: Record<string, string>;
  /** Optional budget for this request only, including bounded server waits. */
  timeoutMs?: number;
  /** Disable automatic replay when an operation can have an uncertain remote outcome. */
  retry?: false;
  /** Use only an explicitly supplied request key, never a default or generated one. */
  autoIdempotencyKey?: false;
  /** Refuse to forward sensitive bodies or replay writes on redirects. */
  redirect?: "manual";
  /** For operations where acceptance and completion have different meanings. */
  expectedStatus?: number;
  signal?: AbortSignal;
  /** Require JSON on a successful response, rejecting malformed bodies. */
  responseType?: "json";
}

/**
 * Retry configuration for transient failures
 */
export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
}

export class HttpResponseError extends Error {
  readonly #body: unknown;

  constructor(
    public readonly status: number,
    body: unknown,
  ) {
    super(`Request failed with status ${status}: ${JSON.stringify(body)}`);
    this.#body = body;
  }

  /** Keep response data out of enumerable error properties. */
  get body(): unknown {
    return this.#body;
  }
}

export class HttpBodyError extends TypeError {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export class HttpTimeoutError extends Error {
  constructor(
    timeout: number,
    public readonly status?: number,
  ) {
    super(`Request timeout after ${timeout}ms`);
  }
}

const DEFAULT_RETRY: RetryConfig = {
  maxAttempts: 3,
  baseDelayMs: 200,
};

// `Idempotency-Key` is the API's one idempotency header. `X-Idempotency-Key` is
// its older spelling, which the API still accepts with the same meaning, so a
// caller's key under either name is the request's key.
const IDEMPOTENCY_KEY_HEADERS = ["idempotency-key", "x-idempotency-key"];

/**
 * Configuration for creating an HttpClient
 */
export interface HttpClientConfig {
  baseURL: string;
  timeout: number;
  headers: Record<string, string>;
  retry?: RetryConfig;
  versionPrefix?: string | null;
  /** The tenant key. Sent by `credentialFetch`, never through `headers`. */
  credential?: Credential;
  /** Plain http to a non-loopback host may carry the credential. */
  allowInsecureHttp?: boolean;
}

/** Share credential transport policy so API and vault requests enforce the same channel constraints. */
export class HttpClient {
  private readonly baseURL: string;
  private readonly timeout: number;
  private headers: Record<string, string>;
  private readonly retry: RetryConfig;
  private readonly versionPrefix: string | null;
  private credential: Credential | undefined;
  private readonly policy: CredentialPolicy;

  constructor(config: HttpClientConfig) {
    this.baseURL = config.baseURL;
    this.credential = config.credential;
    this.policy = resolveCredentialPolicy(config.allowInsecureHttp, {
      label: "@sapiom/core",
      optIn: "new SapiomClient({ allowInsecureHttp: true })",
    });
    this.timeout = config.timeout;
    this.headers = { ...config.headers };
    const retry = config.retry ?? DEFAULT_RETRY;
    if (!Number.isFinite(retry.maxAttempts) || retry.maxAttempts < 1) {
      throw new Error("retry.maxAttempts must be a finite number >= 1");
    }
    this.retry = retry;
    this.versionPrefix =
      config.versionPrefix === undefined
        ? "/v1"
        : this.normalizeVersionPrefix(config.versionPrefix);
  }

  /**
   * Update a header value
   */
  setHeader(key: string, value: string): void {
    this.headers[key] = value;
  }

  setCredential(credential: Credential): void {
    this.credential = credential;
  }

  /**
   * Get client defaults (for testing and compatibility)
   */
  getDefaults(): {
    baseURL: string;
    timeout: number;
    headers: Record<string, string>;
    credential: Credential | undefined;
    retry: RetryConfig;
    versionPrefix: string | null;
  } {
    return {
      baseURL: this.baseURL,
      timeout: this.timeout,
      headers: this.headers,
      credential: this.credential,
      retry: this.retry,
      versionPrefix: this.versionPrefix,
    };
  }

  /**
   * Make a request with automatic retry on transient failures.
   * Retries on 5xx and network TypeError. Does NOT retry 4xx or timeouts.
   * Auto-generates an Idempotency-Key header for POST/PUT/PATCH, unless the
   * caller already sent a key under either spelling.
   */
  async request<T = any>(config: HttpRequestConfig): Promise<T> {
    const method = (config.method || "GET").toUpperCase();
    const needsIdempotencyKey = ["POST", "PUT", "PATCH"].includes(method);

    // Generate idempotency key once, reuse across retries
    const headers = { ...config.headers };
    if (needsIdempotencyKey && config.autoIdempotencyKey !== false) {
      const hasKey = Object.keys(headers).some((k) =>
        IDEMPOTENCY_KEY_HEADERS.includes(k.toLowerCase()),
      );
      if (!hasKey) {
        headers["Idempotency-Key"] = randomUUID();
      }
    }

    const configWithHeaders = { ...config, headers };

    let lastError: unknown;
    const maxAttempts = config.retry === false ? 1 : this.retry.maxAttempts;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await this.executeRequest<T>(configWithHeaders);
      } catch (error) {
        lastError = error;
        if (config.signal?.aborted) throw error;
        if (!this.isRetryable(error)) {
          throw error;
        }
        if (attempt < maxAttempts - 1) {
          const base = this.retry.baseDelayMs * Math.pow(2, attempt);
          const delay = Math.random() * base; // full jitter: spreads retries across [0, base]
          await waitForRetry(delay, config.signal);
        }
      }
    }
    throw lastError;
  }

  /**
   * Determine whether an error is safe to retry.
   */
  private isRetryable(error: unknown): boolean {
    if (!(error instanceof Error)) return false;

    // A refused channel, first URL or redirect hop: it would be refused again
    if (error instanceof CredentialChannelError) return false;

    // Timeouts are NOT safe to retry (server may have processed)
    if (error.message.includes("Request timeout")) return false;

    // A 2xx response may already have committed a write. Do not replay it.
    if (
      error instanceof HttpBodyError &&
      error.status >= 200 &&
      error.status < 300
    )
      return false;

    // Check HTTP status from error message
    const statusMatch = error.message.match(/Request failed with status (\d+)/);
    if (statusMatch) {
      const status = parseInt(statusMatch[1]!, 10);
      return status >= 500;
    }

    // Network-level errors (fetch throws TypeError for DNS / connection refused)
    if (error instanceof TypeError) return true;

    return false;
  }

  /**
   * The client's default headers to merge under a request's own. When the
   * request carries an idempotency key, a default key under either spelling is
   * dropped: the request's key wins, and the API refuses two different keys.
   */
  private mergeableDefaults(config: HttpRequestConfig): Record<string, string> {
    const isKey = (k: string) =>
      IDEMPOTENCY_KEY_HEADERS.includes(k.toLowerCase());
    if (
      config.autoIdempotencyKey !== false &&
      !Object.keys(config.headers ?? {}).some(isKey)
    )
      return this.headers;
    return Object.fromEntries(
      Object.entries(this.headers).filter(([k]) => !isKey(k)),
    );
  }

  /**
   * Execute a single request using native fetch (no retry)
   * @param config Request options, including an optional deadline that covers headers and body consumption.
   * @returns The fully read response body, with the deadline cleared on either success or failure.
   * @throws A timeout error on abort; the outer retry policy must not retry an uncertain timed-out request.
   */
  private async executeRequest<T = any>(config: HttpRequestConfig): Promise<T> {
    const url = this.buildUrl(config.url, config.params);
    const headers = {
      ...this.mergeableDefaults(config),
      ...config.headers,
    };

    config.signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    config.signal?.addEventListener("abort", abort, { once: true });
    let responseStatus: number | undefined;
    const timeout = config.timeoutMs ?? this.timeout;
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await credentialFetch(
        fetch,
        url,
        {
          method: config.method || "GET",
          headers,
          body: this.prepareRequestBody(config.body),
          signal: controller.signal,
          ...(config.redirect && { redirect: config.redirect }),
        },
        this.credential,
        this.policy,
      );

      responseStatus = response.status;
      if (!response.ok) {
        const errorData = await this.parseResponse(response);
        throw new HttpResponseError(response.status, errorData);
      }
      if (
        config.expectedStatus !== undefined &&
        response.status !== config.expectedStatus
      ) {
        await response.body?.cancel();
        throw new HttpResponseError(response.status, {});
      }

      const responseData =
        config.responseType === "json"
          ? await response.json()
          : await this.parseResponse(response);

      return responseData as T;
    } catch (error: any) {
      if (config.signal?.aborted) throw config.signal.reason;
      if (error.name === "AbortError") {
        throw new HttpTimeoutError(timeout, responseStatus);
      }
      if (error?.name === "TypeError" && responseStatus !== undefined) {
        if (responseStatus >= 400 && responseStatus < 500) {
          throw new HttpResponseError(responseStatus, {});
        }
        throw new HttpBodyError(error.message, responseStatus);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      config.signal?.removeEventListener("abort", abort);
    }
  }

  /**
   * Prepare request body for fetch
   * Handles various body types without double-encoding
   */
  private prepareRequestBody(body: any): any {
    if (body === null || body === undefined) {
      return undefined;
    }

    // If already a string, use as-is (might be pre-stringified JSON)
    if (typeof body === "string") {
      return body;
    }

    // If it's FormData, Blob, ArrayBuffer, etc., pass as-is
    if (
      body instanceof FormData ||
      body instanceof Blob ||
      body instanceof ArrayBuffer ||
      body instanceof URLSearchParams ||
      (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
    ) {
      return body;
    }

    // For plain objects and arrays, stringify
    return JSON.stringify(body);
  }

  /**
   * Parse response based on content type
   * @param response The response whose body is still covered by the request deadline.
   * @returns JSON, text, or null for an empty body; malformed JSON retains the existing empty-object fallback.
   * @throws AbortError when a JSON body read is aborted, so a timeout cannot become an empty successful response.
   */
  private async parseResponse(response: Response): Promise<any> {
    const contentType = response.headers.get("content-type");

    // Handle JSON responses
    if (contentType?.includes("application/json")) {
      try {
        return await response.json();
      } catch (error: any) {
        if (error?.name === "AbortError" || error?.name === "TypeError")
          throw error;
        // Invalid JSON, return empty object
        return {};
      }
    }

    // Handle text responses
    if (contentType?.includes("text/")) {
      return await response.text();
    }

    // No content-type or unknown type - try text first, then fall back
    const text = await response.text();

    // Empty response
    if (!text) {
      return null;
    }

    // Try to parse as JSON if it looks like JSON
    if (
      (text.startsWith("{") || text.startsWith("[")) &&
      (text.endsWith("}") || text.endsWith("]"))
    ) {
      try {
        return JSON.parse(text);
      } catch {
        // Not valid JSON, return as text
        return text;
      }
    }

    // Return as text
    return text;
  }

  /**
   * Build full URL with query parameters.
   * Automatically prefixes paths with the configured version prefix.
   */
  private buildUrl(path: string, params?: Record<string, any>): string {
    const base = this.baseURL.endsWith("/")
      ? this.baseURL.slice(0, -1)
      : this.baseURL;

    // Ensure path starts with /
    const pathname = path.startsWith("/") ? path : `/${path}`;

    const versionedPath = this.withVersionPrefix(pathname);

    const url = `${base}${versionedPath}`;

    if (!params || Object.keys(params).length === 0) {
      return url;
    }

    const searchParams = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    });

    const queryString = searchParams.toString();
    return queryString ? `${url}?${queryString}` : url;
  }

  private normalizeVersionPrefix(versionPrefix: string | null): string | null {
    if (versionPrefix === null) {
      return null;
    }

    const withLeadingSlash = versionPrefix.startsWith("/")
      ? versionPrefix
      : `/${versionPrefix}`;
    return withLeadingSlash.replace(/\/+$/, "");
  }

  private withVersionPrefix(pathname: string): string {
    if (!this.versionPrefix) {
      return pathname;
    }

    if (
      pathname === this.versionPrefix ||
      pathname.startsWith(`${this.versionPrefix}/`)
    ) {
      return pathname;
    }

    return `${this.versionPrefix}${pathname}`;
  }
}

export function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
