import { SapiomClient } from "./SapiomClient";
import { HttpClient } from "./HttpClient";

// Mock randomUUID for deterministic idempotency key tests
const mockRandomUUID = jest.fn(() => "test-uuid-1234-5678-9abc-def012345678");
jest.mock("node:crypto", () => ({
  randomUUID: () => mockRandomUUID(),
}));

// Mock global fetch
const mockFetch = jest.fn();
global.fetch = mockFetch as any;

describe("SapiomClient", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  describe("initialization", () => {
    it("should initialize with required config", () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
      });

      expect(client).toBeDefined();
      expect(client.transactions).toBeDefined();
      expect(client.vault).toBeDefined();
    });

    it("should throw error when API key is missing", () => {
      expect(() => {
        new SapiomClient({
          apiKey: "",
        });
      }).toThrow("API key is required");
    });

    it("should use default baseURL when not provided", () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
      });

      const httpClient = client.getHttpClient();
      expect(httpClient.defaults.baseURL).toBe("https://api.sapiom.ai");
    });

    it("should update API key", () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
      });

      client.setApiKey("new-api-key");
      const httpClient = client.getHttpClient();
      expect(httpClient.defaults.credential).toEqual({
        header: "x-api-key",
        value: "new-api-key",
      });
    });
  });

  describe("vault API", () => {
    function mockJsonResponse(data: any) {
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue(data),
        text: jest.fn().mockResolvedValue(JSON.stringify(data)),
      };
    }

    it("uses an exact Vault URL without changing the API URL or tenant key", async () => {
      const client = new SapiomClient({
        apiKey: "tenant-key",
        vaultBaseURL: "https://secrets.example.test/proxy/",
        vaultReadRetry: false,
      });
      mockFetch.mockResolvedValueOnce(mockJsonResponse({ KEY: "value" }));
      await expect(client.vault.getAll("tenant:7")).resolves.toEqual({
        KEY: "value",
      });
      expect(mockFetch).toHaveBeenCalledWith(
        "https://secrets.example.test/proxy/v2/secrets/tenant%3A7",
        expect.objectContaining({
          headers: expect.objectContaining({
            "x-sapiom-api-key": "tenant-key",
          }),
        }),
      );
      expect(client.getHttpClient().defaults.baseURL).toBe(
        "https://api.sapiom.ai",
      );
    });

    it("rejects malformed Vault JSON rather than returning an empty secret set", async () => {
      const client = new SapiomClient({
        apiKey: "tenant-key",
        vaultReadRetry: false,
      });
      mockFetch.mockResolvedValueOnce(
        new Response('{"secret":', {
          headers: { "content-type": "application/json" },
        }),
      );
      await expect(client.vault.getAll("ref")).rejects.toMatchObject({
        name: "SyntaxError",
      });
    });

    it.each([null, {}, { value: null }, { value: 123 }])(
      "rejects a malformed single-secret response: %p",
      async (body) => {
        const client = new SapiomClient({
          apiKey: "tenant-key",
          vaultReadRetry: false,
        });
        mockFetch.mockResolvedValueOnce(mockJsonResponse(body));
        await expect(client.vault.get("ref", "key")).rejects.toMatchObject({
          name: "VaultResponseError",
        });
      },
    );

    it.each([null, [], "text", 42, { A: 1 }])(
      "rejects malformed maps from both Vault read methods: %p",
      async (body) => {
        const client = new SapiomClient({
          apiKey: "tenant-key",
          vaultReadRetry: false,
        });
        mockFetch.mockImplementation(async () => mockJsonResponse(body));
        await expect(client.vault.getAll("ref")).rejects.toMatchObject({
          name: "VaultResponseError",
        });
        await expect(client.vault.getMany("ref", ["A"])).rejects.toMatchObject({
          name: "VaultResponseError",
        });
      },
    );

    it.each([
      "",
      "vault.example.test",
      "/vault",
      "ftp://vault.example.test",
      "mailto:a@example.test",
      "https://secrets.example.test/proxy?tenant=7",
      "https://secrets.example.test/proxy#part",
      "https://secrets.example.test/proxy?",
    ])("rejects an invalid Vault URL immediately: %s", (vaultBaseURL) => {
      expect(
        () => new SapiomClient({ apiKey: "tenant-key", vaultBaseURL }),
      ).toThrow("vaultBaseURL must be an absolute http(s) URL");
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("should send vault requests to the default vault service with the vault API key header", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
      mockFetch.mockResolvedValueOnce(mockJsonResponse({ KEY: "value" }));

      await client.vault.getAll("demo");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://vault.services.sapiom.ai/v2/secrets/demo",
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            "x-sapiom-api-key": "test-api-key",
          }),
        }),
      );
      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["x-api-key"]).toBeUndefined();
    });

    it("should use a custom services domain for vault requests", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        servicesDomain: "services.test",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
      mockFetch.mockResolvedValueOnce(mockJsonResponse({ KEY: "value" }));

      await client.vault.getAll("demo");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://vault.services.test/v2/secrets/demo",
        expect.any(Object),
      );
    });

    it("should update the vault API key header", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
      client.setApiKey("new-api-key");
      mockFetch.mockResolvedValueOnce(mockJsonResponse({ KEY: "value" }));

      await client.vault.getAll("demo");

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["x-sapiom-api-key"]).toBe("new-api-key");
    });
  });

  describe("request method - response parsing", () => {
    let client: SapiomClient;

    beforeEach(() => {
      client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
    });

    it("should parse JSON responses with application/json content-type", async () => {
      const mockData = { message: "success", count: 42 };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue(mockData),
        text: jest.fn().mockResolvedValue(JSON.stringify(mockData)),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toEqual(mockData);
      expect(typeof result).toBe("object");
    });

    it("should parse text responses with text/plain content-type", async () => {
      const mockText = "Hello, World!";
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "text/plain" : null,
        },
        json: jest.fn().mockRejectedValue(new Error("Not JSON")),
        text: jest.fn().mockResolvedValue(mockText),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toBe(mockText);
      expect(typeof result).toBe("string");
    });

    it("should parse text responses with text/html content-type", async () => {
      const mockHtml = "<html><body>Test</body></html>";
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name === "content-type" ? "text/html" : null),
        },
        json: jest.fn().mockRejectedValue(new Error("Not JSON")),
        text: jest.fn().mockResolvedValue(mockHtml),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toBe(mockHtml);
      expect(typeof result).toBe("string");
    });

    it("should handle empty responses", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
        headers: {
          get: () => null,
        },
        json: jest.fn().mockRejectedValue(new Error("No content")),
        text: jest.fn().mockResolvedValue(""),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toBeNull();
    });

    it("should parse JSON-like responses without content-type", async () => {
      const mockData = { success: true };
      const mockText = JSON.stringify(mockData);
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: () => null,
        },
        json: jest.fn().mockResolvedValue(mockData),
        text: jest.fn().mockResolvedValue(mockText),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toEqual(mockData);
    });

    it("should handle invalid JSON in application/json response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockRejectedValue(new Error("Invalid JSON")),
        text: jest.fn().mockResolvedValue("not valid json"),
      });

      const result = await client.request({ url: "/test" });

      // Should return empty object for invalid JSON with JSON content-type
      expect(result).toEqual({});
    });

    it("should handle plain text without content-type", async () => {
      const mockText = "plain text response";
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: () => null,
        },
        json: jest.fn().mockRejectedValue(new Error("Not JSON")),
        text: jest.fn().mockResolvedValue(mockText),
      });

      const result = await client.request({ url: "/test" });

      expect(result).toBe(mockText);
      expect(typeof result).toBe("string");
    });

    it("should handle error responses with JSON content", async () => {
      const errorData = { error: "Bad Request", message: "Invalid input" };
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue(errorData),
        text: jest.fn().mockResolvedValue(JSON.stringify(errorData)),
      });

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        /Request failed with status 400/,
      );
    });

    it("should handle error responses with text content", async () => {
      const errorText = "Internal Server Error";
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "text/plain" : null,
        },
        json: jest.fn().mockRejectedValue(new Error("Not JSON")),
        text: jest.fn().mockResolvedValue(errorText),
      });

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        /Request failed with status 500/,
      );
    });

    it("should handle timeout", async () => {
      jest.useFakeTimers();

      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        timeout: 100,
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });

      // Mock fetch that respects AbortController
      mockFetch.mockImplementation(
        (url, options) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve({
                ok: true,
                status: 200,
                headers: {
                  get: (name: string) =>
                    name === "content-type" ? "application/json" : null,
                },
                json: jest.fn().mockResolvedValue({}),
              });
            }, 200);

            // Listen for abort signal
            if (options?.signal) {
              options.signal.addEventListener("abort", () => {
                clearTimeout(timer);
                const error: any = new Error("The operation was aborted");
                error.name = "AbortError";
                reject(error);
              });
            }
          }),
      );

      const requestPromise = client.request({ url: "/test" });

      // Fast-forward time past timeout
      jest.advanceTimersByTime(101);

      await expect(requestPromise).rejects.toThrow(/Request timeout/);

      jest.useRealTimers();
    });

    it("should handle network errors", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        "Network error",
      );
    });

    it("should build URLs with query parameters", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({
        url: "/test",
        params: { foo: "bar", num: 123 },
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/test?foo=bar&num=123",
        expect.any(Object),
      );
    });

    it("should handle POST requests with body", async () => {
      const mockBody = { name: "test", value: 42 };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ id: "123" }),
        text: jest.fn().mockResolvedValue('{"id":"123"}'),
      });

      await client.request({
        url: "/test",
        method: "POST",
        body: mockBody,
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/test",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify(mockBody),
        }),
      );
    });

    it("should merge custom headers with defaults", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({}),
        text: jest.fn().mockResolvedValue("{}"),
      });

      await client.request({
        url: "/test",
        headers: { "X-Custom-Header": "custom-value" },
      });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            "x-api-key": "test-api-key",
            "Content-Type": "application/json",
            "X-Custom-Header": "custom-value",
          }),
        }),
      );
    });
  });

  describe("URL versioning", () => {
    let client: SapiomClient;

    beforeEach(() => {
      client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
    });

    it("should automatically prefix paths with /v1/", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({ url: "/transactions" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/transactions",
        expect.any(Object),
      );
    });

    it("should not prefix paths when versionPrefix is null", async () => {
      const httpClient = new HttpClient({
        baseURL: "https://vault.test",
        timeout: 30000,
        headers: {},
        retry: { maxAttempts: 1, baseDelayMs: 0 },
        versionPrefix: null,
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await httpClient.request({ url: "/v2/secrets/demo" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://vault.test/v2/secrets/demo",
        expect.any(Object),
      );
    });

    it("should not double-prefix paths that already have /v1/", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({ url: "/v1/transactions" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/transactions",
        expect.any(Object),
      );
    });

    it("should handle paths without leading slash", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({ url: "transactions" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/transactions",
        expect.any(Object),
      );
    });

    it("should prefix nested paths correctly", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({ url: "/transactions/123/costs" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.test.com/v1/transactions/123/costs",
        expect.any(Object),
      );
    });
  });

  describe("request body handling", () => {
    let client: SapiomClient;

    beforeEach(() => {
      client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: { maxAttempts: 1, baseDelayMs: 0 },
      });
    });

    it("should stringify object bodies", async () => {
      const mockBody = { name: "test", value: 42 };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ id: "123" }),
        text: jest.fn().mockResolvedValue('{"id":"123"}'),
      });

      await client.request({
        url: "/test",
        method: "POST",
        body: mockBody,
      });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify(mockBody),
        }),
      );
    });

    it("should not double-encode pre-stringified JSON", async () => {
      const mockData = { name: "test", value: 42 };
      const prestringified = JSON.stringify(mockData);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ id: "123" }),
        text: jest.fn().mockResolvedValue('{"id":"123"}'),
      });

      await client.request({
        url: "/test",
        method: "POST",
        body: prestringified,
      });

      // Should pass string as-is, not stringify it again
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: prestringified,
        }),
      );
    });

    it("should handle FormData bodies without stringifying", async () => {
      const formData = new FormData();
      formData.append("file", "test-content");
      formData.append("name", "test-file");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({
        url: "/upload",
        method: "POST",
        body: formData,
      });

      // Should pass FormData as-is
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: formData,
        }),
      );
    });

    it("should handle URLSearchParams bodies without stringifying", async () => {
      const params = new URLSearchParams();
      params.append("key1", "value1");
      params.append("key2", "value2");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({
        url: "/form",
        method: "POST",
        body: params,
      });

      // Should pass URLSearchParams as-is
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: params,
        }),
      );
    });

    it("should handle Blob bodies without stringifying", async () => {
      const blob = new Blob(["test content"], { type: "text/plain" });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({
        url: "/upload",
        method: "POST",
        body: blob,
      });

      // Should pass Blob as-is
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: blob,
        }),
      );
    });

    it("should handle ArrayBuffer bodies without stringifying", async () => {
      const buffer = new ArrayBuffer(8);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      });

      await client.request({
        url: "/binary",
        method: "POST",
        body: buffer,
      });

      // Should pass ArrayBuffer as-is
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: buffer,
        }),
      );
    });

    it("should handle null body", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({}),
        text: jest.fn().mockResolvedValue("{}"),
      });

      await client.request({
        url: "/test",
        method: "POST",
        body: null,
      });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: undefined,
        }),
      );
    });

    it("should handle undefined body", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({}),
        text: jest.fn().mockResolvedValue("{}"),
      });

      await client.request({
        url: "/test",
        method: "GET",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: undefined,
        }),
      );
    });
  });

  describe("retry logic", () => {
    const FAST_RETRY = { maxAttempts: 3, baseDelayMs: 1 };

    function mockOkResponse() {
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ success: true }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      };
    }

    function mock500Response() {
      return {
        ok: false,
        status: 500,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ error: "Internal Server Error" }),
        text: jest.fn().mockResolvedValue('{"error":"Internal Server Error"}'),
      };
    }

    function mock400Response(status = 400) {
      return {
        ok: false,
        status,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "application/json" : null,
        },
        json: jest.fn().mockResolvedValue({ error: "Bad Request" }),
        text: jest.fn().mockResolvedValue('{"error":"Bad Request"}'),
      };
    }

    it("should retry on 5xx and succeed on 2nd attempt", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch
        .mockResolvedValueOnce(mock500Response())
        .mockResolvedValueOnce(mockOkResponse());

      const result = await client.request({ url: "/test" });
      expect(result).toEqual({ success: true });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("should retry on network TypeError", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce(mockOkResponse());

      const result = await client.request({ url: "/test" });
      expect(result).toEqual({ success: true });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("should NOT retry 4xx errors (throws immediately)", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch.mockResolvedValueOnce(mock400Response(422));

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        /Request failed with status 422/,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should NOT retry timeout (throws immediately)", async () => {
      jest.useFakeTimers();

      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        timeout: 100,
        retry: FAST_RETRY,
      });

      mockFetch.mockImplementation(
        (_url: any, options: any) =>
          new Promise((_resolve, reject) => {
            const timer = setTimeout(() => {
              _resolve(mockOkResponse());
            }, 200);
            if (options?.signal) {
              options.signal.addEventListener("abort", () => {
                clearTimeout(timer);
                const error: any = new Error("The operation was aborted");
                error.name = "AbortError";
                reject(error);
              });
            }
          }),
      );

      const requestPromise = client.request({ url: "/test" });
      jest.advanceTimersByTime(101);

      await expect(requestPromise).rejects.toThrow(/Request timeout/);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      jest.useRealTimers();
    });

    it("should exhaust maxAttempts then throw", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch
        .mockResolvedValueOnce(mock500Response())
        .mockResolvedValueOnce(mock500Response())
        .mockResolvedValueOnce(mock500Response());

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        /Request failed with status 500/,
      );
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("should send same Idempotency-Key across retries for POST", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch
        .mockResolvedValueOnce(mock500Response())
        .mockResolvedValueOnce(mockOkResponse());

      await client.request({ url: "/test", method: "POST", body: { a: 1 } });

      expect(mockFetch).toHaveBeenCalledTimes(2);
      const headers1 = mockFetch.mock.calls[0][1].headers;
      const headers2 = mockFetch.mock.calls[1][1].headers;
      expect(headers1["Idempotency-Key"]).toBeDefined();
      expect(headers1["Idempotency-Key"]).toBe(headers2["Idempotency-Key"]);
      // One header: the older spelling is never sent alongside it.
      expect(headers1["X-Idempotency-Key"]).toBeUndefined();
    });

    it("should NOT add Idempotency-Key for GET", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({ url: "/test", method: "GET" });

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["Idempotency-Key"]).toBeUndefined();
    });

    it("should respect caller-provided idempotency key", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({
        url: "/test",
        method: "POST",
        body: { a: 1 },
        headers: { "Idempotency-Key": "my-custom-key" },
      });

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["Idempotency-Key"]).toBe("my-custom-key");
    });

    it("should treat a caller's key under the older X-Idempotency-Key as the key", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({
        url: "/test",
        method: "POST",
        body: { a: 1 },
        headers: { "X-Idempotency-Key": "my-older-key" },
      });

      const headers = mockFetch.mock.calls[0][1].headers;
      // Should not add a second, different key
      expect(headers["Idempotency-Key"]).toBeUndefined();
      expect(headers["X-Idempotency-Key"]).toBe("my-older-key");
    });

    it("should respect caller-provided idempotency key in lowercase", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({
        url: "/test",
        method: "POST",
        body: { a: 1 },
        headers: { "idempotency-key": "my-lowercase-key" },
      });

      const headers = mockFetch.mock.calls[0][1].headers;
      // Should not add a second key
      expect(headers["Idempotency-Key"]).toBeUndefined();
      expect(headers["idempotency-key"]).toBe("my-lowercase-key");
    });

    it("should send only the generated key when a default header sets X-Idempotency-Key", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
        headers: { "X-Idempotency-Key": "default-key" },
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({ url: "/test", method: "POST", body: { a: 1 } });

      const headers = mockFetch.mock.calls[0][1].headers;
      // The API refuses two different keys, so the default is dropped
      expect(headers["Idempotency-Key"]).toBeDefined();
      expect(headers["X-Idempotency-Key"]).toBeUndefined();
    });

    it("should send only the caller's key when a default header sets the other spelling", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: FAST_RETRY,
        headers: { "Idempotency-Key": "default-key" },
      });

      mockFetch.mockResolvedValueOnce(mockOkResponse());

      await client.request({
        url: "/test",
        method: "POST",
        body: { a: 1 },
        headers: { "X-Idempotency-Key": "my-older-key" },
      });

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["X-Idempotency-Key"]).toBe("my-older-key");
      expect(headers["Idempotency-Key"]).toBeUndefined();
    });

    it("maxAttempts: 1 means no retries", async () => {
      const client = new SapiomClient({
        apiKey: "test-api-key",
        baseURL: "https://api.test.com",
        retry: { maxAttempts: 1, baseDelayMs: 1 },
      });

      mockFetch.mockResolvedValueOnce(mock500Response());

      await expect(client.request({ url: "/test" })).rejects.toThrow(
        /Request failed with status 500/,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});
