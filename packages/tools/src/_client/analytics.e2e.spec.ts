/**
 * End-to-end tests for `capability.call` usage analytics: capability calls made
 * through the Transport must emit real events to a real (in-process) collector —
 * and must be BYTE-IDENTICAL in behavior whether telemetry is on, off, dark, or
 * the collector is down/slow/broken.
 *
 * The collector is `startMockCollector()` from `@sapiom/analytics-core/testing`
 * (a real HTTP server on loopback), wired via the `SAPIOM_ANALYTICS_ENDPOINT`
 * env override. The capability endpoints themselves are an injected transport
 * fetch — analytics delivery uses the real global fetch, so the full path
 * (envelope → batch → HTTP → contract response) is exercised.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { SapiomAnalytics } from "@sapiom/analytics-core";
import {
  startMockCollector,
  type MockCollector,
} from "@sapiom/analytics-core/testing";

import { Transport, type TransportConfig } from "./index.js";
import type { AnalyticsHolder } from "./analytics.js";
import { createClient } from "../client.js";
import { ExecutionClient } from "../executions/client.js";
import { scrape, SearchHttpError, type ScrapeResult } from "../search/index.js";
import { Sandbox } from "../sandboxes/index.js";
import { Repository } from "../repositories/index.js";
import { managedBrowserApi } from "../browser-automation/managed.js";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** Env every test starts from a clean slate on (saved/restored around each). */
const ENV_KEYS = [
  "SAPIOM_ANALYTICS_ENDPOINT",
  "SAPIOM_TELEMETRY_DISABLED",
  "DO_NOT_TRACK",
  "HOME",
  "USERPROFILE",
] as const;

/** Pre-seeded machine id so envelopes are assertable and no first-run notice prints. */
const SEEDED_ANONYMOUS_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

/** The transport's lazily-created emitter, if any (test-only internal access). */
function analyticsOf(transport: Transport): SapiomAnalytics | undefined {
  return (transport as unknown as { analyticsHolder: AnalyticsHolder })
    .analyticsHolder.instance;
}

describe("capability.call analytics (e2e, mock collector)", () => {
  let collector: MockCollector;
  let tempHome: string;
  const savedEnv: Record<string, string | undefined> = {};
  const createdTransports: Transport[] = [];

  beforeAll(async () => {
    collector = await startMockCollector();
  });

  afterAll(async () => {
    await collector.close();
  });

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    // Sandbox the identity file into a temp HOME, pre-seeded so the identity is
    // deterministic and the one-time first-run notice never prints from tests.
    tempHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "sapiom-tools-analytics-"),
    );
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
    fs.mkdirSync(path.join(tempHome, ".sapiom"), { recursive: true });
    fs.writeFileSync(
      path.join(tempHome, ".sapiom", "analytics.json"),
      JSON.stringify({
        anonymous_id: SEEDED_ANONYMOUS_ID,
        first_run_notice_at: new Date().toISOString(),
      }),
    );
    collector.reset();
  });

  afterEach(async () => {
    // Shut every emitter down (flushes in-flight batches, detaches exit hooks)
    // BEFORE restoring env so nothing bleeds into the next test.
    await Promise.all(
      createdTransports
        .splice(0)
        .map((t) => analyticsOf(t)?.shutdown() ?? Promise.resolve()),
    );
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  function enableTelemetry(): void {
    process.env.SAPIOM_ANALYTICS_ENDPOINT = collector.url;
  }

  function makeTransport(
    response: (call: FetchCall) => Response | Promise<Response>,
    config: Omit<TransportConfig, "fetch"> = {},
  ): { transport: Transport; calls: FetchCall[] } {
    const calls: FetchCall[] = [];
    const fetchMock = (async (
      input: Parameters<typeof globalThis.fetch>[0],
      init: RequestInit = {},
    ): Promise<Response> => {
      const url = String(input);
      calls.push({ url, init });
      return response({ url, init });
    }) as typeof globalThis.fetch;
    const transport = new Transport({
      apiKey: "test-key",
      ...config,
      fetch: fetchMock,
    });
    createdTransports.push(transport);
    return { transport, calls };
  }

  /** Flush the transport's emitter and return every event the collector holds. */
  async function flushedEvents(transport: Transport) {
    await analyticsOf(transport)?.flush();
    return collector.events();
  }

  // Canonical capability responses used across the identical-results matrix.
  const SCRAPE_RAW = {
    url: "https://example.com",
    markdown: "# Example",
    metadata: { title: "Example", statusCode: 200 },
  };

  async function scrapeOnce(): Promise<{
    result: ScrapeResult;
    transport: Transport;
  }> {
    const { transport } = makeTransport(() => jsonResponse(SCRAPE_RAW));
    const result = await scrape(
      { url: "https://example.com" },
      transport,
      "https://api.test",
    );
    return { result, transport };
  }

  // -------------------------------------------------------------------------
  // Event emission
  // -------------------------------------------------------------------------

  it("labels a prefixed Core execution with its canonical capability", async () => {
    enableTelemetry();
    const state = {
      version: 1,
      id: "11111111-1111-4111-8111-111111111111",
      capabilityId: "fixture.echo",
      status: "succeeded",
      result: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    };
    const { transport } = makeTransport(() => jsonResponse(state), {
      coreBaseUrl: "https://core.test/proxy",
    });
    await new ExecutionClient(transport).get(state.id);
    const logical = (await flushedEvents(transport)).filter(
      (event) => event.event_type === "capability.call",
    );
    expect(logical).toHaveLength(1);
    expect(logical[0].data).toMatchObject({
      capability: "fixture.echo",
      url: "https://core.test/proxy/v1/capabilities/fixture.echo",
    });
  });

  it("does not observe or cache a mismatched handle result before a corrected direct get", async () => {
    enableTelemetry();
    const receipt = {
      version: 1 as const,
      id: "11111111-1111-4111-8111-111111111111",
      capabilityId: "fixture.echo",
      status: "queued" as const,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    };
    let capabilityId = "email.find";
    const { transport } = makeTransport(
      () =>
        jsonResponse({
          ...receipt,
          capabilityId,
          status: "succeeded",
          result: 42,
        }),
      { coreBaseUrl: "https://core.test" },
    );
    const client = new ExecutionClient(transport);
    await expect(
      client.wait({
        receipt,
        submissionKey: "saved-key",
        coreBaseUrl: "https://core.test",
      }),
    ).rejects.toMatchObject({
      name: "ExecutionProtocolError",
      executionId: receipt.id,
      submissionKey: "saved-key",
    });
    expect(
      (await flushedEvents(transport)).filter(
        (event) => event.event_type === "capability.call",
      ),
    ).toHaveLength(0);
    expect(
      (transport as unknown as { analyticsHolder: AnalyticsHolder })
        .analyticsHolder.executionCompletions?.size ?? 0,
    ).toBe(0);
    capabilityId = receipt.capabilityId;
    await expect(client.get(receipt.id)).resolves.toMatchObject({ result: 42 });
    const logical = (await flushedEvents(transport)).filter(
      (event) => event.event_type === "capability.call",
    );
    expect(logical).toHaveLength(1);
    expect(logical[0].data).toMatchObject({
      capability: "fixture.echo",
      ok: true,
    });
  });

  it("separates execution transport from one logical failed outcome across concurrent attributed waits", async () => {
    enableTelemetry();
    const receipt = {
      version: 1,
      id: "11111111-1111-4111-8111-111111111111",
      capabilityId: "fixture.echo",
      status: "queued",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    };
    const { transport } = makeTransport(
      ({ init }) =>
        jsonResponse(
          init.method === "POST"
            ? receipt
            : {
                ...receipt,
                status: "failed",
                error: { code: "execution_failed", message: "safe failure" },
              },
        ),
      { coreBaseUrl: "https://core.test" },
    );
    const client = new ExecutionClient(transport);
    const derived = new ExecutionClient(
      transport.withAttribution({ agentName: "derived" }),
    );
    const handle = await client.submit(
      client.prepare("fixture.echo", { secret: "never record me" }),
    );
    await Promise.all([
      client.wait(handle).catch(() => {}),
      derived.wait(handle).catch(() => {}),
    ]);
    await client.get(handle.receipt.id);
    const events = await flushedEvents(transport);
    const logical = events.filter(
      (event) => event.event_type === "capability.call",
    );
    expect(logical).toHaveLength(1);
    expect(logical[0].data).toMatchObject({
      ok: false,
      execution_status: "failed",
      execution_id: receipt.id,
    });
    expect(logical[0].data.status).toBeUndefined();
    expect(
      events.filter(
        (event) => event.event_type === "capability.execution.transport",
      ),
    ).toHaveLength(4);
    expect(JSON.stringify(events)).not.toContain("never record me");
  });

  it("reports interruption separately, observes a later result and bounds the shared completion cache", async () => {
    enableTelemetry();
    let done = false;
    const receipt = {
      version: 1 as const,
      id: "11111111-1111-4111-8111-111111111111",
      capabilityId: "fixture.echo",
      status: "queued" as const,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    };
    const { transport } = makeTransport(
      () =>
        jsonResponse(
          done ? { ...receipt, status: "succeeded", result: null } : receipt,
        ),
      { coreBaseUrl: "https://core.test" },
    );
    const client = new ExecutionClient(transport);
    await expect(
      client.wait(receipt.id, { waitTimeoutMs: 10 }),
    ).rejects.toMatchObject({ name: "ExecutionWaitInterruptedError" });
    let events = await flushedEvents(transport);
    expect(events.some((event) => event.event_type === "capability.call")).toBe(
      false,
    );
    expect(
      events.some(
        (event) => event.event_type === "capability.execution.wait_interrupted",
      ),
    ).toBe(true);
    done = true;
    await client.wait(receipt.id);
    events = await flushedEvents(transport);
    expect(
      events.filter((event) => event.event_type === "capability.call"),
    ).toHaveLength(1);
    const holder = (
      transport as unknown as { analyticsHolder: AnalyticsHolder }
    ).analyticsHolder;
    const cache = holder.executionCompletions!;
    for (let n = 0; n < 999; n++) cache.set(`other:${n}`, Date.now());
    transport.observeExecution("https://core.test", {
      ...receipt,
      id: "22222222-2222-4222-8222-222222222222",
      status: "succeeded",
      result: null,
    });
    expect(cache.size).toBeLessThanOrEqual(1000);
    expect(cache.has(`https://core.test:${receipt.id}`)).toBe(false);
    cache.set("expired", Date.now() - 3_600_001);
    transport.observeExecution("https://core.test", {
      ...receipt,
      status: "succeeded",
      result: null,
    });
    expect(cache.has("expired")).toBe(false);
  });

  it("a routed capability call emits one full capability.call envelope", async () => {
    enableTelemetry();
    const { result, transport } = await scrapeOnce();
    expect(result.markdown).toBe("# Example"); // the call itself worked

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    const event = events[0]!;

    expect(event.event_type).toBe("capability.call");
    expect(event.source).toBe("tools");
    expect(event.sdk_name).toBe("@sapiom/tools");
    expect(event.schema_version).toBe("1");
    expect(event.anonymous_id).toBe(SEEDED_ANONYMOUS_ID);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../package.json"), "utf8"),
    ) as { version: string };
    expect(event.sdk_version).toBe(manifest.version);

    expect(event.data.capability).toBe("web.scrape");
    expect(event.data.method).toBe("POST");
    expect(event.data.url).toBe("https://api.test/v1/capabilities/web.scrape");
    expect(event.data.status).toBe(200);
    expect(event.data.ok).toBe(true);
    expect(typeof event.data.duration_ms).toBe("number");
    expect(event.data.duration_ms as number).toBeGreaterThanOrEqual(0);
    expect(event.data.request_bytes).toBe(
      Buffer.byteLength(JSON.stringify({ url: "https://example.com" })),
    );
  });

  it("sends the transport's api key on collector batches for server enrichment", async () => {
    enableTelemetry();
    const { transport } = await scrapeOnce();
    await analyticsOf(transport)?.flush();

    expect(collector.requests).toHaveLength(1);
    expect(collector.requests[0]!.headers["x-sapiom-api-key"]).toBe("test-key");
  });

  it("handle methods emit events too — one per HTTP call (sandbox read/write)", async () => {
    enableTelemetry();
    const { transport } = makeTransport(({ init }) =>
      init.method === "PUT"
        ? jsonResponse({})
        : jsonResponse({ content: "hi" }),
    );

    const sandbox = Sandbox.attach(
      "demo",
      { baseUrl: "https://blaxel.test" },
      transport,
    );
    await sandbox.writeFile("notes.txt", "hello");
    await expect(sandbox.readFile("notes.txt")).resolves.toBe("hi");

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(2);
    expect(events.map((e) => [e.data.method, e.data.capability])).toEqual([
      ["PUT", "/v1/sandboxes/demo/filesystem/notes.txt"],
      ["GET", "/v1/sandboxes/demo/filesystem/notes.txt"],
    ]);
    expect(events.every((e) => e.event_type === "capability.call")).toBe(true);
  });

  it("transport.request() capability calls are counted exactly once", async () => {
    enableTelemetry();
    const { transport } = makeTransport(() =>
      jsonResponse({
        slug: "my-repo",
        cloneUrl: "https://git.test/my-repo.git",
      }),
    );

    // Repository.create goes through transport.request → transport.fetch.
    const repo = await Repository.create(
      "my-repo",
      transport,
      "https://git.test",
    );
    expect(repo.slug).toBe("my-repo");

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.capability).toBe("/v1/git/repositories");
    expect(events[0]!.data.method).toBe("POST");
  });

  it("a redirected call is counted once, under the URL the caller asked for", async () => {
    enableTelemetry();
    const { transport, calls } = makeTransport(({ url }) =>
      url.endsWith("/start")
        ? new Response(null, {
            status: 302,
            headers: { location: "https://cdn.test/object" },
          })
        : jsonResponse({ ok: true }),
    );

    const res = await transport.fetch("https://files.test/v1/start");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.url).toBe("https://files.test/v1/start");
    expect(events[0]!.data.status).toBe(200);
  });

  it("a call refused before sending (plaintext to a non-loopback host) is counted as failed", async () => {
    enableTelemetry();
    const { transport, calls } = makeTransport(() => jsonResponse({}));

    await expect(
      transport.fetch("http://files.internal/v1/start"),
    ).rejects.toThrow(/refusing plaintext HTTP/);
    expect(calls).toHaveLength(0);

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.ok).toBe(false);
    expect(events[0]!.data.error).toBe("TypeError");
  });

  it("never records query strings — a direct transport.fetch with a secret query stores a query-free url", async () => {
    enableTelemetry();
    const { transport } = makeTransport(() => jsonResponse({ ok: true }));

    const res = await transport.fetch(
      "https://files.test/v1/files?token=SECRET&prefix=logs/#frag",
    );
    expect(res.status).toBe(200);

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.url).toBe("https://files.test/v1/files");
    expect(events[0]!.data.capability).toBe("/v1/files");
    // Nothing anywhere in the envelope carries the query string.
    expect(JSON.stringify(events[0])).not.toContain("SECRET");
  });

  it("records route templates, not the secret IDs in managed browser paths", async () => {
    enableTelemetry();
    const { transport, calls } = makeTransport(({ url }) => {
      // A fetch error can repeat the request URL, secret ID included.
      if (url.includes("/profiles/"))
        throw new TypeError(`fetch failed: ${url}`);
      return jsonResponse({ data: { status: "success" } });
    });
    const api = managedBrowserApi(
      { automation: "https://browser.test", sessions: "https://sessions.test" },
      transport,
    );

    await api.tasks.pause({ taskId: "SECRET-TASK", idempotencyKey: "key-1" });
    // Recovery asks both hosts: a creation key doesn't name the browser.
    await api.sessions.recover("SECRET-CREATE-KEY");
    await api.recordings.delete({
      sessionId: "SECRET-SESSION",
      recordingId: "SECRET-RECORDING",
    });
    await api.sessions.get("kb_SECRET-SESSION");
    // The caller still receives the original error.
    await expect(api.profiles.get("SECRET-PROFILE")).rejects.toThrow(
      "fetch failed: https://browser.test/v1/browser/profiles/SECRET-PROFILE",
    );
    // The requests themselves still carry the real IDs.
    expect(calls[0]!.url).toBe(
      "https://browser.test/v1/browser/tasks/SECRET-TASK/pause",
    );

    const events = await flushedEvents(transport);
    expect(events.map((event) => event.data.capability)).toEqual([
      "/v1/browser/tasks/:taskId/pause",
      "/v1/browser/sessions/recovery/:idempotencyKey",
      "/v1/browser/sessions/recovery/:idempotencyKey",
      "/v1/browser/sessions/:sessionId/recordings/:recordingId",
      "/v1/browser/sessions/:sessionId",
      "/v1/browser/profiles/:profileId",
    ]);
    expect(events[0]!.data.url).toBe(
      "https://browser.test/v1/browser/tasks/:taskId/pause",
    );
    expect(events.slice(1, 3).map((event) => event.data.url)).toEqual([
      "https://browser.test/v1/browser/sessions/recovery/:idempotencyKey",
      "https://sessions.test/v1/browser/sessions/recovery/:idempotencyKey",
    ]);
    expect(events[4]!.data.url).toBe(
      "https://sessions.test/v1/browser/sessions/:sessionId",
    );
    expect(events[5]!.data.error).toBe("TypeError");
    expect(events[5]!.data.error_message).toBe("Request failed");
    expect(JSON.stringify(events)).not.toContain("SECRET");
  });

  it("captures the HTTP status on a failed call — and the typed error is unchanged", async () => {
    enableTelemetry();
    const { transport } = makeTransport(
      () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
    );

    await expect(
      scrape({ url: "https://example.com" }, transport, "https://api.test"),
    ).rejects.toMatchObject({
      name: "SearchHttpError",
      status: 500,
      body: { error: "boom" },
    });

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.status).toBe(500);
    expect(events[0]!.data.ok).toBe(false);
  });

  it("captures a network-level failure (no status) — and rethrows the original error", async () => {
    enableTelemetry();
    const failure = new TypeError("fetch failed");
    const { transport } = makeTransport(() => {
      throw failure;
    });

    await expect(
      scrape({ url: "https://example.com" }, transport, "https://api.test"),
    ).rejects.toBe(failure); // the exact thrown value, not a wrapper

    const events = await flushedEvents(transport);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.status).toBeUndefined();
    expect(events[0]!.data.ok).toBe(false);
    expect(events[0]!.data.error).toBe("TypeError");
    expect(events[0]!.data.error_message).toBe("fetch failed");
  });

  it("stamps the transport's attribution — including through withAttribution", async () => {
    enableTelemetry();
    const { transport } = makeTransport(() => jsonResponse(SCRAPE_RAW), {
      attribution: { agentName: "researcher", metadata: { runId: "r-1" } },
    });
    const derived = transport.withAttribution({ traceId: "tr_42" });

    await scrape({ url: "https://example.com" }, derived, "https://api.test");

    const events = await flushedEvents(transport); // shared emitter with `derived`
    expect(events).toHaveLength(1);
    expect(events[0]!.data.agent_name).toBe("researcher");
    expect(events[0]!.data.trace_id).toBe("tr_42");
    expect(events[0]!.data.attribution_metadata).toEqual({ runId: "r-1" });
  });

  // -------------------------------------------------------------------------
  // shutdown() — per-execution clients must not accumulate exit hooks
  // -------------------------------------------------------------------------

  it("N sequential clients with shutdown() leave process exit listeners at baseline", async () => {
    enableTelemetry();
    const baseline = process.listenerCount("beforeExit");

    // Above Node's default 10-listener warning threshold: without shutdown()
    // this loop would hit MaxListenersExceededWarning territory.
    for (let i = 0; i < 12; i++) {
      const client = createClient({
        apiKey: "test-key",
        fetch: (async () =>
          jsonResponse(SCRAPE_RAW)) as typeof globalThis.fetch,
      });
      await client.search.scrape({ url: "https://example.com" });
      // The lazily-created emitter registered exactly one exit hook…
      expect(process.listenerCount("beforeExit")).toBe(baseline + 1);
      await client.shutdown();
      // …and shutdown released it.
      expect(process.listenerCount("beforeExit")).toBe(baseline);
    }

    expect(process.listenerCount("beforeExit")).toBe(baseline);
  });

  // -------------------------------------------------------------------------
  // Consent + live-default
  // -------------------------------------------------------------------------

  it("SAPIOM_TELEMETRY_DISABLED=1 → zero collector requests, identical result", async () => {
    enableTelemetry();
    process.env.SAPIOM_TELEMETRY_DISABLED = "1";

    const { result, transport } = await scrapeOnce();
    await analyticsOf(transport)?.flush();

    expect(collector.requests).toHaveLength(0);
    expect(analyticsOf(transport)?.enabled).toBe(false);

    // Behavior is identical to telemetry-on.
    delete process.env.SAPIOM_TELEMETRY_DISABLED;
    const { result: withTelemetry } = await scrapeOnce();
    expect(result).toEqual(withTelemetry);
  });

  it("DO_NOT_TRACK=1 → zero collector requests", async () => {
    enableTelemetry();
    process.env.DO_NOT_TRACK = "1";

    const { transport } = await scrapeOnce();
    await analyticsOf(transport)?.flush();

    expect(collector.requests).toHaveLength(0);
  });

  it("live by default: with no explicit endpoint config, emitter is enabled and requests reach the collector", async () => {
    // No explicit `endpoint` on the analytics config, but the env override
    // (SAPIOM_ANALYTICS_ENDPOINT) points at the mock so nothing hits the
    // production URL. This exercises the live-default fall-through path:
    // resolveEndpoint() returns the hosted collector when no config/env is set,
    // and here the env override redirects that to the mock.
    process.env.SAPIOM_ANALYTICS_ENDPOINT = collector.url;

    const { result, transport } = await scrapeOnce();
    expect(result.markdown).toBe("# Example");
    await analyticsOf(transport)?.flush();

    expect(analyticsOf(transport)?.enabled).toBe(true);
    expect(collector.requests.length).toBeGreaterThan(0);
    // The identity file is written (first-run on a fresh HOME).
    expect(
      fs.existsSync(path.join(tempHome, ".sapiom", "analytics.json")),
    ).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Fault injection — capability behavior must be identical in every mode
  // -------------------------------------------------------------------------

  const failureModes = [
    ["down", () => collector.setMode({ kind: "down" })],
    [
      "responding 500",
      () => collector.setMode({ kind: "status", status: 500 }),
    ],
    ["slow (150ms)", () => collector.setMode({ kind: "slow", delayMs: 150 })],
  ] as const;

  for (const [label, applyMode] of failureModes) {
    it(`collector ${label} → capability result identical, nothing thrown`, async () => {
      // Baseline: telemetry on with a healthy mock collector.
      enableTelemetry();
      const { result: baseline } = await scrapeOnce();
      // Reset before applying the fault mode so the assertions below only
      // reflect the fault-mode scrape's delivery attempts.
      collector.reset();

      applyMode();
      const { result, transport } = await scrapeOnce();
      expect(result).toEqual(baseline);

      // Flush (delivery may fail — that must stay invisible) and prove the
      // emitter actually attempted/handled delivery in this mode.
      await expect(
        analyticsOf(transport)?.flush() ?? Promise.resolve(),
      ).resolves.toBeUndefined();
      expect(collector.requests.length).toBeGreaterThan(0);
      // The captured attempt is a genuine collector POST (headers arrive even
      // in `down` mode, where the socket is destroyed before any response) —
      // not a stray socket touch.
      const attempt = collector.requests[0]!;
      expect(attempt.headers["content-type"]).toBe("application/json");
      expect(attempt.headers["x-sapiom-api-key"]).toBe("test-key");
    });
  }

  it("a failing capability call throws identically whether telemetry is on (default-live) or disabled", async () => {
    const failingScrape = async (): Promise<SearchHttpError> => {
      const { transport } = makeTransport(
        () => new Response("upstream exploded", { status: 502 }),
      );
      try {
        await scrape(
          { url: "https://example.com" },
          transport,
          "https://api.test",
        );
      } catch (error) {
        return error as SearchHttpError;
      }
      throw new Error("scrape unexpectedly succeeded");
    };

    // Default-live: no explicit endpoint override — the emitter resolves to the
    // hosted collector, but here the env override redirects to the mock so
    // nothing hits production. The throw behavior is the baseline.
    process.env.SAPIOM_ANALYTICS_ENDPOINT = collector.url;
    const defaultLive = await failingScrape();

    // Explicit enableTelemetry (same endpoint, same behavior).
    enableTelemetry();
    const withTelemetry = await failingScrape();

    // Disabled: no sends at all, but the throw must be identical.
    process.env.SAPIOM_TELEMETRY_DISABLED = "1";
    const disabled = await failingScrape();

    for (const thrown of [withTelemetry, disabled]) {
      expect(thrown.name).toBe(defaultLive.name);
      expect(thrown.message).toBe(defaultLive.message);
      expect(thrown.status).toBe(defaultLive.status);
      expect(thrown.body).toEqual(defaultLive.body);
    }
  });
});
