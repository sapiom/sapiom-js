import type {
  SetVaultSecretsRequest,
  VaultSecretInput,
  VaultSecretResponse,
} from "../types/vault.js";
import type { HttpClient } from "./HttpClient.js";
import {
  readVault,
  type VaultReadOptions,
  type VaultReadRetryConfig,
  validateVaultReadRetry,
} from "./vault-read-retry.js";

export class VaultResponseError extends Error {
  constructor() {
    super("Invalid Vault response shape");
    this.name = "VaultResponseError";
  }
}

export class VaultAPI {
  constructor(
    private readonly httpClient: HttpClient,
    private readonly readRetry: VaultReadRetryConfig | false = {
      budgetMs: 120_000,
    },
  ) {
    validateVaultReadRetry(readRetry);
  }

  /**
   * Get all secrets stored under a ref.
   *
   * @param ref - External ref for the secret set
   * @returns A flat map of secret key to value
   */
  async getAll(
    ref: string,
    options?: VaultReadOptions,
  ): Promise<Record<string, string>> {
    const response = await readVault<Record<string, string>>(
      this.httpClient,
      this.readRetry,
      options,
      {
        method: "GET",
        url: `/v2/secrets/${encodeURIComponent(ref)}`,
      },
    );
    if (
      response === null ||
      typeof response !== "object" ||
      Array.isArray(response) ||
      !Object.values(response).every((value) => typeof value === "string")
    ) {
      throw new VaultResponseError();
    }
    return response;
  }

  /**
   * Get a subset of secrets stored under a ref.
   *
   * Passing an empty keys array sends `keys=` and returns the API's empty subset.
   *
   * @param ref - External ref for the secret set
   * @param keys - Secret keys to retrieve
   * @returns A flat map of secret key to value
   */
  async getMany(
    ref: string,
    keys: string[],
    options?: VaultReadOptions,
  ): Promise<Record<string, string>> {
    const response = await readVault<Record<string, string>>(
      this.httpClient,
      this.readRetry,
      options,
      {
        method: "GET",
        url: `/v2/secrets/${encodeURIComponent(ref)}`,
        params: { keys: keys.join(",") },
      },
    );
    if (
      response === null ||
      typeof response !== "object" ||
      Array.isArray(response) ||
      !Object.values(response).every((value) => typeof value === "string")
    ) {
      throw new VaultResponseError();
    }
    return response;
  }

  /**
   * Get one secret value by ref and key.
   *
   * @param ref - External ref for the secret set
   * @param key - Secret key to retrieve
   * @returns The secret value, or null when the key is absent
   */
  async get(
    ref: string,
    key: string,
    options?: VaultReadOptions,
  ): Promise<string | null> {
    try {
      const response = await readVault<VaultSecretResponse>(
        this.httpClient,
        this.readRetry,
        options,
        {
          method: "GET",
          url: `/v2/secrets/${encodeURIComponent(ref)}/${encodeURIComponent(key)}`,
        },
      );
      if (
        response === null ||
        typeof response !== "object" ||
        typeof response.value !== "string"
      ) {
        throw new VaultResponseError();
      }
      return response.value;
    } catch (error) {
      options?.signal?.throwIfAborted();
      if (this.isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Merge a batch of secrets into the set stored under a ref.
   *
   * @param ref - External ref for the secret set
   * @param entries - Secret entries to create or overwrite
   */
  async setMany(
    ref: string,
    entries: Record<string, VaultSecretInput>,
  ): Promise<void> {
    const body: SetVaultSecretsRequest = { entries };
    await this.httpClient.request<void>({
      method: "POST",
      url: `/v2/secrets/${encodeURIComponent(ref)}`,
      body,
    });
  }

  /**
   * Set or overwrite one secret value.
   *
   * @param ref - External ref for the secret set
   * @param key - Secret key to set
   * @param input - Secret value to store
   */
  async set(ref: string, key: string, input: VaultSecretInput): Promise<void> {
    await this.httpClient.request<void>({
      method: "PUT",
      url: `/v2/secrets/${encodeURIComponent(ref)}/${encodeURIComponent(key)}`,
      body: input,
    });
  }

  /**
   * Delete one secret key. The API treats missing keys as a successful no-op.
   *
   * @param ref - External ref for the secret set
   * @param key - Secret key to delete
   */
  async deleteKey(ref: string, key: string): Promise<void> {
    await this.httpClient.request<void>({
      method: "DELETE",
      url: `/v2/secrets/${encodeURIComponent(ref)}/${encodeURIComponent(key)}`,
    });
  }

  private isNotFoundError(error: unknown): boolean {
    return (
      error instanceof Error &&
      /Request failed with status 404\b/.test(error.message)
    );
  }
}
