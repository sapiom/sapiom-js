import { SapiomClient, SapiomClientConfig } from "../client/SapiomClient.js";
import type { RetryConfig } from "../client/HttpClient.js";

/**
 * Failure mode for Sapiom integration
 * - 'open': Allow requests to proceed if Sapiom API fails (default)
 * - 'closed': Block requests if Sapiom API fails
 */
export type FailureMode = "open" | "closed";

/**
 * Base configuration shared across all Sapiom integrations
 */
export interface BaseSapiomIntegrationConfig {
  /**
   * Existing SapiomClient instance (takes precedence over other config)
   */
  sapiomClient?: SapiomClient;

  /**
   * Sapiom API key
   * If not provided, reads from SAPIOM_API_KEY environment variable
   */
  apiKey?: string;

  /**
   * Enable Sapiom authorization and payment handling
   * When false, all requests bypass Sapiom completely
   * Default: true
   */
  enabled?: boolean;

  /**
   * Behavior when Sapiom API fails (network errors, 5xx, timeouts, SDK bugs)
   * - 'open': Allow requests to proceed (default, prioritizes availability)
   * - 'closed': Block requests (prioritizes security)
   * Default: 'open'
   */
  failureMode?: FailureMode;

  /**
   * Sapiom API base URL (for testing or private environments)
   * @internal
   */
  baseURL?: string;

  /**
   * Sapiom services domain used for gateway subdomains such as Vault.
   * @internal
   */
  servicesDomain?: string;

  /** Exact Vault base URL, overriding the services domain. */
  vaultBaseURL?: string;

  /**
   * Request timeout in milliseconds
   * @internal
   */
  timeout?: number;

  /**
   * Custom headers to include with all requests
   * @internal
   */
  headers?: Record<string, string>;

  /**
   * Default agent name for transactions
   */
  agentName?: string;

  /**
   * Default agent ID for transactions
   */
  agentId?: string;

  /**
   * Default service name for transactions
   */
  serviceName?: string;

  /**
   * Default trace ID for transactions
   */
  traceId?: string;

  /**
   * Default external trace ID for transactions
   */
  traceExternalId?: string;

  /**
   * Integration identity — included in request facts to identify
   * the higher-level tool or framework driving this SDK instance.
   *
   * @example { name: "@sapiom/mcp", version: "0.1.0" }
   */
  integration?: {
    name: string;
    version: string;
  };

  /**
   * Retry configuration for transient failures (5xx, network errors).
   * Default: 3 attempts with 200ms base delay (exponential backoff).
   */
  retry?: RetryConfig;

  vaultReadRetry?: SapiomClientConfig["vaultReadRetry"];

  /**
   * Enable proactive timer-based identity token refresh for long-running servers.
   * When true, the SDK periodically refreshes the identity token before it expires.
   * Default: false (optimistic refresh triggered by requests near token expiry)
   */
  backgroundRefresh?: boolean;
}

/**
 * Helper to initialize SapiomClient from config or environment
 * Used internally by all integration functions
 *
 * @param config - Optional configuration object
 * @returns Initialized SapiomClient instance
 * @throws Error if SAPIOM_API_KEY is not found in environment or config
 *
 * @example
 * ```typescript
 * // Initialize from environment (requires SAPIOM_API_KEY)
 * const client1 = initializeSapiomClient();
 *
 * // Initialize with explicit config
 * const client2 = initializeSapiomClient({
 *   apiKey: 'sk_...'
 * });
 *
 * // Use existing client instance
 * const existingClient = new SapiomClient({ apiKey: 'sk_...' });
 * const client3 = initializeSapiomClient({
 *   sapiomClient: existingClient
 * });
 * ```
 */
export function initializeSapiomClient(
  config?: BaseSapiomIntegrationConfig,
): SapiomClient {
  if (config?.sapiomClient) {
    return config.sapiomClient;
  }

  const apiKey = config?.apiKey ?? process.env.SAPIOM_API_KEY;
  if (!apiKey) {
    throw new Error(
      "SAPIOM_API_KEY environment variable is required when no config is provided. " +
        "Set it in your environment or pass config.apiKey explicitly.",
    );
  }

  return new SapiomClient({
    apiKey,
    baseURL:
      config?.baseURL ??
      process.env.SAPIOM_BASE_URL ??
      process.env.SAPIOM_API_URL,
    servicesDomain:
      config?.servicesDomain ?? process.env.SAPIOM_SERVICES_DOMAIN,
    timeout:
      config?.timeout ??
      (process.env.SAPIOM_TIMEOUT
        ? parseInt(process.env.SAPIOM_TIMEOUT)
        : undefined),
    headers: config?.headers,
    retry: config?.retry,
    vaultReadRetry: config?.vaultReadRetry,
    vaultBaseURL: config?.vaultBaseURL,
    backgroundRefresh: config?.backgroundRefresh,
  });
}
