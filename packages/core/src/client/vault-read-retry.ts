import { CredentialChannelError } from "@sapiom/analytics-core/credential";
import {
  HttpClient,
  HttpResponseError,
  HttpBodyError,
  HttpTimeoutError,
  type HttpRequestConfig,
} from "./HttpClient.js";

export interface VaultReadRetryConfig {
  /** Total elapsed budget across attempts, response bodies, and backoff. */
  budgetMs: number;
}

export interface VaultReadOptions {
  signal?: AbortSignal;
}

export function validateVaultReadRetry(
  config: VaultReadRetryConfig | false,
): void {
  if (
    config !== false &&
    (!Number.isInteger(config.budgetMs) ||
      config.budgetMs < 1 ||
      config.budgetMs > 2_147_483_647)
  ) {
    throw new Error(
      "vaultReadRetry.budgetMs must be an integer between 1 and 2147483647",
    );
  }
}

function transient(error: unknown): boolean {
  if (error instanceof CredentialChannelError) return false;
  if (error instanceof HttpResponseError)
    return error.status >= 500 && error.status < 600;
  if (error instanceof HttpTimeoutError || error instanceof HttpBodyError)
    return (
      error.status === undefined ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300)
    );
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "TypeError"
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

export async function readVault<T>(
  http: HttpClient,
  retry: VaultReadRetryConfig | false,
  options: VaultReadOptions | undefined,
  request: HttpRequestConfig,
): Promise<T> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  if (retry === false)
    return http.request<T>({ ...request, retry: false, signal });
  const deadline = performance.now() + retry.budgetMs;
  let attempt = 0;
  let lastError: unknown;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = deadline - performance.now();
    if (remaining <= 0)
      throw lastError ?? new Error("Vault read retry budget exhausted");
    try {
      return await http.request<T>({
        ...request,
        retry: false,
        signal,
        timeoutMs: Math.min(http.getDefaults().timeout, Math.ceil(remaining)),
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (!transient(error)) throw error;
      lastError = error;
      const left = deadline - performance.now();
      if (left <= 0) throw error;
      const cap = Math.min(5_000, 200 * 2 ** Math.min(attempt++, 5));
      await sleep(Math.min(left, Math.max(1, Math.random() * cap)), signal);
    }
  }
}
