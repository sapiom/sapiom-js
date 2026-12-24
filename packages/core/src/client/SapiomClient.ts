import { ApiKeyAPI } from "./ApiKeyAPI.js";
import { CheckoutAPI } from "./CheckoutAPI.js";
import { HttpClient, HttpRequestConfig } from "./HttpClient.js";
import type { RetryConfig } from "./HttpClient.js";
import type { Credential } from "@sapiom/analytics-core/credential";
import { IdentityManager } from "./IdentityManager.js";
import { TransactionAPI } from "./TransactionAPI.js";
import { VaultAPI } from "./VaultAPI.js";

import type { VaultReadRetryConfig } from "./vault-read-retry.js";

const DEFAULT_SERVICES_DOMAIN = "services.sapiom.ai";

/**
 * Configuration options for initializing a SapiomClient
 */
export interface SapiomClientConfig {
  /**
   * Your Sapiom API key (starts with 'sk_')
   */
  apiKey: string;

  /**
   * Base URL for the Sapiom API
   * @default "https://api.sapiom.ai"
   */
  baseURL?: string;

  /**
   * Base domain for Sapiom gateway services.
   * Used for service subdomains such as https://vault.services.sapiom.ai.
   * @default "services.sapiom.ai"
   */
  servicesDomain?: string;

  /** Exact Vault base URL, overriding the servicesDomain-derived URL. */
  vaultBaseURL?: string;

  /**
   * Request timeout in milliseconds
   * @default 30000
   */
  timeout?: number;

  /**
   * Additional headers to include with all requests
   */
  headers?: Record<string, string>;

  /**
   * Retry configuration for transient failures (5xx, network errors).
   * Default: 3 attempts with 200ms base delay (exponential backoff).
   */
  retry?: RetryConfig;

  /** Vault reads only: total retry budget (default 120 seconds), or false for one attempt. */
  vaultReadRetry?: VaultReadRetryConfig | false;

  /**
   * Enable proactive timer-based identity token refresh for long-running servers.
   * @see IdentityManagerOptions.backgroundRefresh
   */
  backgroundRefresh?: boolean;

  /** Permit plaintext credentials only for a trusted private network.
   * Explicit configuration overrides SAPIOM_ALLOW_INSECURE_HTTP. */
  allowInsecureHttp?: boolean;
}

/**
 * Main client for interacting with the Sapiom API
 *
 * The SapiomClient provides access to all Sapiom API functionality including
 * transaction management, authorization, and payment handling.
 *
 * @example
 * ```typescript
 * import { SapiomClient } from '@sapiom/core';
 *
 * // Initialize with API key
 * const client = new SapiomClient({
 *   apiKey: process.env.SAPIOM_API_KEY!
 * });
 *
 * // Create and manage transactions
 * const tx = await client.transactions.create({
 *   serviceName: 'my-service',
 *   actionName: 'process',
 *   resourceName: 'document'
 * });
 *
 * // Complete the transaction after your operation
 * await client.transactions.complete(tx.id, {
 *   outcome: 'success',
 *   responseFacts: {
 *     source: 'my-service',
 *     version: 'v1',
 *     facts: { processedItems: 10 }
 *   }
 * });
 * ```
 */
export class SapiomClient {
  private readonly httpClient: HttpClient;
  private readonly vaultHttpClient: HttpClient;
  public readonly apiKeys: ApiKeyAPI;
  public readonly checkouts: CheckoutAPI;
  public readonly identity: IdentityManager;
  public readonly transactions: TransactionAPI;
  public readonly vault: VaultAPI;

  constructor(config: SapiomClientConfig) {
    if (!config.apiKey) {
      throw new Error("API key is required");
    }

    this.httpClient = new HttpClient({
      baseURL: config.baseURL || "https://api.sapiom.ai",
      timeout: config.timeout || 30000,
      headers: {
        "Content-Type": "application/json",
        ...config.headers,
      },
      credential: { header: "x-api-key", value: config.apiKey },
      allowInsecureHttp: config.allowInsecureHttp,
      retry: config.retry,
    });

    this.vaultHttpClient = new HttpClient({
      baseURL: this.resolveVaultBaseURL(
        config.servicesDomain,
        config.vaultBaseURL,
      ),
      timeout: config.timeout || 30000,
      headers: {
        "Content-Type": "application/json",
        ...config.headers,
      },
      credential: { header: "x-sapiom-api-key", value: config.apiKey },
      allowInsecureHttp: config.allowInsecureHttp,
      retry: config.retry,
      versionPrefix: null,
    });

    // Initialize API modules
    this.apiKeys = new ApiKeyAPI(this.httpClient);
    this.checkouts = new CheckoutAPI(this.httpClient);
    this.identity = new IdentityManager(this.httpClient, {
      backgroundRefresh: config.backgroundRefresh,
    });
    this.transactions = new TransactionAPI(this.httpClient);
    this.vault = new VaultAPI(this.vaultHttpClient, config.vaultReadRetry);
  }

  /**
   * Update the API key
   */
  setApiKey(apiKey: string): void {
    this.httpClient.setCredential({ header: "x-api-key", value: apiKey });
    this.vaultHttpClient.setCredential({
      header: "x-sapiom-api-key",
      value: apiKey,
    });
  }

  /**
   * Get the default headers (for testing and compatibility)
   * @deprecated Use for testing only. This method exists for backward compatibility.
   */
  getHttpClient(): {
    defaults: {
      baseURL: string;
      timeout: number;
      headers: Record<string, string>;
      credential: Credential | undefined;
      retry: RetryConfig;
      versionPrefix: string | null;
    };
  } {
    return {
      defaults: this.httpClient.getDefaults(),
    };
  }

  /**
   * Make a custom request using native fetch
   */
  async request<T = any>(config: HttpRequestConfig): Promise<T> {
    return this.httpClient.request<T>(config);
  }

  private resolveVaultBaseURL(
    servicesDomain?: string,
    vaultBaseURL?: string,
  ): string {
    if (vaultBaseURL !== undefined) {
      try {
        const url = new URL(vaultBaseURL);
        if (
          (url.protocol === "http:" || url.protocol === "https:") &&
          !/[?#]/.test(vaultBaseURL)
        )
          return url.toString();
      } catch {
        /* Report configuration errors without echoing potential credentials. */
      }
      throw new Error(
        "vaultBaseURL must be an absolute http(s) URL with no query or fragment",
      );
    }
    const domain = servicesDomain || DEFAULT_SERVICES_DOMAIN;

    if (domain.includes("://")) {
      const url = new URL(domain);
      return `${url.protocol}//vault.${url.host}`;
    }

    return `https://vault.${domain}`;
  }
}
