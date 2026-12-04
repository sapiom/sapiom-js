import { createClient } from "../client.js";
import { createStubClient, type StubCallRecord } from "../stub/index.js";
import { Transport } from "../_client/index.js";
import {
  managedSessionLifecycle,
  runManagedSession,
  type ManagedBrowserSession,
  type ManagedSessionLifecycle,
} from "./managed.js";
import { BrowserAutomationHttpError } from "./errors.js";

const HANG = Symbol("hang");
/** Never answers, and ignores the abort signal too. */
const DEAF = Symbol("deaf");
/** Answers after `after` milliseconds, or fails with an abort error if aborted first. */
interface Delayed {
  after: number;
  response: Response;
}
type FixtureResponse = Response | typeof HANG | typeof DEAF | Delayed;

const createPath = "/v1/capabilities/browser.session.create";
const SESSIONS_HOST = "sessions.fixture.test";
const recoveryPath = (key: string) =>
  `/v1/browser/sessions/recovery/${encodeURIComponent(key)}`;
const closePath = (sessionId: string) =>
  `/v1/browser/sessions/${encodeURIComponent(sessionId)}`;

/** The router's open answers with the session itself, not a `{ data }` envelope. */
const opened = (data: unknown) =>
  new Response(JSON.stringify(data), { status: 201 });
const success = (data: unknown) =>
  new Response(JSON.stringify({ data }), { status: 200 });
const failure = (status: number, body: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({ statusCode: status, requestId: "request-1", ...body }),
    { status },
  );

function fixture(routes: Record<string, FixtureResponse[]>) {
  const queues = Object.fromEntries(
    Object.entries(routes).map(([key, responses]) => [key, [...responses]]),
  );
  const requests: Array<{
    method: string;
    host: string;
    path: string;
    headers: Headers;
    signal?: AbortSignal | null;
    body?: unknown;
  }> = [];
  const fetch = jest.fn(
    async (
      url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const requestUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const method = init?.method ?? "GET";
      const { host, pathname: path } = new URL(requestUrl);
      requests.push({
        method,
        host,
        path,
        headers: new Headers(init?.headers),
        signal: init?.signal,
        body:
          init?.body === undefined
            ? undefined
            : JSON.parse(init.body as string),
      });
      const key =
        host === SESSIONS_HOST
          ? `${method} sessions:${path}`
          : `${method} ${path}`;
      const queue = queues[key];
      // The second browser host never saw a creation key unless a test says so.
      if (!queue?.length && host === SESSIONS_HOST)
        return failure(404, { code: "not_found" });
      if (!queue?.length) throw new Error(`Unexpected request: ${key}`);
      const response = queue.length === 1 ? queue[0] : queue.shift()!;
      if (response === DEAF) return new Promise<Response>(() => undefined);
      if (response === HANG || !(response instanceof Response)) {
        return new Promise<Response>((resolve, reject) => {
          const signal = init?.signal;
          const timer =
            response === HANG
              ? undefined
              : setTimeout(
                  () => resolve(response.response.clone()),
                  response.after,
                );
          if (!signal) return;
          const abort = () => {
            clearTimeout(timer);
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          };
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });
      }
      return response.clone();
    },
  );
  const transport = new Transport({ apiKey: "test-key", fetch });
  const sessions = managedSessionLifecycle(
    {
      automation: "https://fixture.test",
      sessions: `https://${SESSIONS_HOST}`,
      core: "https://core.fixture.test",
    },
    transport,
  );
  return { fetch, requests, sessions };
}

const session: ManagedBrowserSession = {
  sessionId: "session-1",
  cdpUrl: "ws://fixture.test/session-1",
};
const completedClose = () =>
  success({ status: "terminated", settlement: "completed" });
const pendingClose = () =>
  success({ status: "terminated", settlement: "pending" });
const sessionCreated = () => opened(session);
const keyOf = (request: { body?: unknown }) =>
  (request.body as { idempotencyKey?: string } | undefined)?.idempotencyKey;
const defaultRoutes = () => ({
  [`POST ${createPath}`]: [sessionCreated()],
  [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
});

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

it("returns the callback result and closes the session once", async () => {
  const { requests, sessions } = fixture(defaultRoutes());
  const result = await runManagedSession(
    sessions,
    { recording: false },
    async () => "page title",
  );
  expect(result).toBe("page title");
  expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
  expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
  expect(requests.at(-1)).toMatchObject({
    method: "DELETE",
    path: closePath("session-1"),
  });
});

it("runs through the explicit client", async () => {
  const { fetch } = fixture(defaultRoutes());
  const client = createClient({ apiKey: "test-key", fetch });
  const result = await client.browserAutomation.withManagedSession(
    { recording: false },
    async () => "client result",
  );
  expect(result).toBe("client result");
  expect(fetch).toHaveBeenCalledTimes(2);
  await client.shutdown();
});

it("closes after the callback throws and preserves its error", async () => {
  const { requests, sessions } = fixture(defaultRoutes());
  const error = new Error("callback failed");
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => {
      throw error;
    },
  );
  await expect(promise).rejects.toBe(error);
  expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
});

it("retries uncertain creation with the same key and input", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [
      failure(502, { code: "temporarily_unavailable" }),
      sessionCreated(),
    ],
    [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
  });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "retried",
  );
  await jest.advanceTimersByTimeAsync(2_000);
  expect(await promise).toBe("retried");
  const creates = requests.filter(
    ({ method, path }) => method === "POST" && path === createPath,
  );
  expect(creates).toHaveLength(2);
  expect(creates[0].body).toEqual(creates[1].body);
  expect(keyOf(creates[0])).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
});

it("times out a hanging close request and reports the pending close", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [HANG],
  });
  const onPendingClose = jest.fn();
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "result",
    { onPendingClose },
  );
  await jest.advanceTimersByTimeAsync(100_000);
  expect(await promise).toBe("result");
  const deletes = requests.filter(({ method }) => method === "DELETE");
  expect(deletes.length).toBeGreaterThan(1);
  expect(deletes.every(({ signal }) => signal instanceof AbortSignal)).toBe(
    true,
  );
  expect(onPendingClose).toHaveBeenCalledTimes(1);
  expect(onPendingClose).toHaveBeenCalledWith(session.sessionId);
});

it("races close timeouts against lifecycle methods that ignore their signal", async () => {
  const closeManaged = jest.fn(
    (_sessionId: string, _signal?: AbortSignal) =>
      new Promise<never>(() => undefined),
  );
  const sessions: ManagedSessionLifecycle = {
    createManaged: async () => session,
    recover: async () => ({ status: "unknown", sessions: [] }),
    closeManaged,
  };
  const onPendingClose = jest.fn();
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "result",
    { onPendingClose },
  );
  await jest.advanceTimersByTimeAsync(100_000);
  expect(await promise).toBe("result");
  expect(closeManaged).toHaveBeenCalledTimes(3);
  expect(onPendingClose).toHaveBeenCalledTimes(1);
  expect(onPendingClose).toHaveBeenCalledWith(session.sessionId);
});

it("times out and retries a hanging creation request", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [HANG, sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
  });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "created",
  );
  await jest.advanceTimersByTimeAsync(32_000);
  expect(await promise).toBe("created");
  const creates = requests.filter(
    ({ method, path }) => method === "POST" && path === createPath,
  );
  expect(creates).toHaveLength(2);
  expect(creates[0].body).toEqual(creates[1].body);
  expect(keyOf(creates[0])).toBeDefined();
  expect(creates[0].signal).toBeInstanceOf(AbortSignal);
});

it("recovers after an uncertain create followed by a definite error", async () => {
  const key = "create-key";
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(502), failure(409)],
    [`GET ${recoveryPath(key)}`]: [
      success({
        status: "cleanup_only",
        sessions: [{ sessionId: "lost-1", status: "active", tags: [] }],
      }),
    ],
    [`DELETE ${closePath("lost-1")}`]: [completedClose()],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(
    sessions,
    { recording: false, idempotencyKey: key },
    fn,
  );
  const rejected = expect(promise).rejects.toMatchObject({ status: 409 });
  await jest.advanceTimersByTimeAsync(2_000);
  await rejected;
  expect(
    requests.filter(
      ({ method, path }) => method === "POST" && path === createPath,
    ),
  ).toHaveLength(2);
  expect(
    requests.filter(
      ({ method, host, path }) =>
        method === "GET" &&
        host === "fixture.test" &&
        path === recoveryPath(key),
    ),
  ).toHaveLength(1);
  expect(
    requests.filter(
      ({ method, path }) => method === "DELETE" && path === closePath("lost-1"),
    ),
  ).toHaveLength(1);
  expect(fn).not.toHaveBeenCalled();
});

it("recovers and closes a session after creation remains uncertain, then rethrows the creation error", async () => {
  const key = "create-key";
  const recovered = {
    status: "cleanup_only",
    sessions: [{ sessionId: "lost-1", status: "active", tags: [] }],
  };
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(502, { code: "temporarily_unavailable" })],
    [`GET ${recoveryPath(key)}`]: [
      success({ status: "unknown", sessions: [] }),
      success({ status: "unknown", sessions: [] }),
      success(recovered),
    ],
    [`DELETE ${closePath("lost-1")}`]: [completedClose()],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(
    sessions,
    { recording: false, idempotencyKey: key },
    fn,
  );
  const rejected = expect(promise).rejects.toMatchObject({ status: 502 });
  await jest.advanceTimersByTimeAsync(210_000);
  await rejected;
  expect(fn).not.toHaveBeenCalled();
  expect(
    requests.filter(
      ({ method, host, path }) =>
        method === "GET" &&
        host === "fixture.test" &&
        path === recoveryPath(key),
    ),
  ).toHaveLength(3);
  // Each round also asked the second host, which never saw the key.
  expect(
    requests.filter(
      ({ method, host }) => method === "GET" && host === SESSIONS_HOST,
    ),
  ).toHaveLength(3);
  expect(
    requests.filter(
      ({ method, path }) => method === "DELETE" && path === closePath("lost-1"),
    ),
  ).toHaveLength(1);
});

it("closes a session one host confirms while the other host never answers recovery", async () => {
  const key = "create-key";
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(502), failure(409)],
    [`GET ${recoveryPath(key)}`]: [
      success({
        status: "cleanup_only",
        sessions: [{ sessionId: "lost-1", status: "active", tags: [] }],
      }),
    ],
    [`GET sessions:${recoveryPath(key)}`]: [HANG],
    [`DELETE ${closePath("lost-1")}`]: [completedClose()],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(
    sessions,
    { recording: false, idempotencyKey: key },
    fn,
  );
  const rejected = expect(promise).rejects.toMatchObject({ status: 409 });
  await jest.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(
    requests.filter(
      ({ method, path }) => method === "DELETE" && path === closePath("lost-1"),
    ),
  ).toHaveLength(1);
  // The answer came after a short wait, not after the request timeout.
  expect(
    requests.filter(
      ({ method, host }) => method === "GET" && host === "fixture.test",
    ),
  ).toHaveLength(1);
  expect(fn).not.toHaveBeenCalled();
});

it("closes a session a host confirms just before the request timeout while the other hangs", async () => {
  const key = "create-key";
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(502), failure(409)],
    [`GET ${recoveryPath(key)}`]: [
      {
        after: 29_500,
        response: success({
          status: "cleanup_only",
          sessions: [{ sessionId: "lost-1", status: "active", tags: [] }],
        }),
      },
    ],
    [`GET sessions:${recoveryPath(key)}`]: [HANG],
    [`DELETE ${closePath("lost-1")}`]: [completedClose()],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(
    sessions,
    { recording: false, idempotencyKey: key },
    fn,
  );
  const rejected = expect(promise).rejects.toMatchObject({ status: 409 });
  await jest.advanceTimersByTimeAsync(40_000);
  await rejected;
  expect(
    requests.filter(
      ({ method, path }) => method === "DELETE" && path === closePath("lost-1"),
    ),
  ).toHaveLength(1);
  // The confirmation from the first recovery request was kept, not timed out and asked again.
  expect(
    requests.filter(
      ({ method, host }) => method === "GET" && host === "fixture.test",
    ),
  ).toHaveLength(1);
  expect(fn).not.toHaveBeenCalled();
});

it("closes a session confirmed just before the request timeout while the other host ignores the abort", async () => {
  const key = "create-key";
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(502), failure(409)],
    [`GET ${recoveryPath(key)}`]: [
      {
        after: 29_500,
        response: success({
          status: "cleanup_only",
          sessions: [{ sessionId: "lost-1", status: "active", tags: [] }],
        }),
      },
    ],
    [`GET sessions:${recoveryPath(key)}`]: [DEAF],
    [`DELETE ${closePath("lost-1")}`]: [completedClose()],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(
    sessions,
    { recording: false, idempotencyKey: key },
    fn,
  );
  const rejected = expect(promise).rejects.toMatchObject({ status: 409 });
  await jest.advanceTimersByTimeAsync(40_000);
  await rejected;
  expect(
    requests.filter(
      ({ method, path }) => method === "DELETE" && path === closePath("lost-1"),
    ),
  ).toHaveLength(1);
  expect(
    requests.filter(
      ({ method, host }) => method === "GET" && host === "fixture.test",
    ),
  ).toHaveLength(1);
});

it("still reports a timeout when a request never answers", async () => {
  const { sessions } = fixture({ [`POST ${createPath}`]: [HANG] });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "unused",
    undefined,
  );
  const rejected = expect(promise).rejects.toMatchObject({
    name: "TimeoutError",
  });
  await jest.advanceTimersByTimeAsync(400_000);
  await rejected;
});

it("retries pending close results until they complete", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [
      pendingClose(),
      completedClose(),
    ],
  });
  const onPendingClose = jest.fn();
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "closed",
    { onPendingClose },
  );
  await jest.advanceTimersByTimeAsync(5_000);
  expect(await promise).toBe("closed");
  expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(2);
  expect(onPendingClose).not.toHaveBeenCalled();
});

it("notifies once when close remains pending and swallows notification errors", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [pendingClose()],
  });
  const onPendingClose = jest
    .fn()
    .mockRejectedValue(new Error("notification failed"));
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "callback result",
    { onPendingClose },
  );
  await jest.advanceTimersByTimeAsync(100_000);
  expect(await promise).toBe("callback result");
  expect(
    requests.filter(({ method }) => method === "DELETE").length,
  ).toBeGreaterThan(1);
  expect(onPendingClose).toHaveBeenCalledTimes(1);
  expect(onPendingClose).toHaveBeenCalledWith(session.sessionId);
});

it("treats a missing session on close as already closed", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [
      failure(404, { code: "not_found" }),
    ],
  });
  const onPendingClose = jest.fn();
  const result = await runManagedSession(
    sessions,
    { recording: false },
    async () => "result",
    { onPendingClose },
  );
  expect(result).toBe("result");
  expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
  expect(onPendingClose).not.toHaveBeenCalled();
});

it("uses a caller-supplied idempotency key", async () => {
  const { requests, sessions } = fixture(defaultRoutes());
  await runManagedSession(
    sessions,
    { recording: false, idempotencyKey: "caller-key" },
    async () => undefined,
  );
  expect(keyOf(requests.find(({ method }) => method === "POST")!)).toBe(
    "caller-key",
  );
});

it("does not retry or recover after a certain creation error", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(400, { code: "invalid_input" })],
  });
  const fn = jest.fn(async () => "unused");
  const promise = runManagedSession(sessions, { recording: false }, fn);
  await expect(promise).rejects.toBeInstanceOf(BrowserAutomationHttpError);
  expect(
    requests.filter(
      ({ method, path }) => method === "POST" && path === createPath,
    ),
  ).toHaveLength(1);
  expect(requests.filter(({ method }) => method === "GET")).toHaveLength(0);
  expect(fn).not.toHaveBeenCalled();
});

it("retries the router's 503 and 504 with the same key and input", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [failure(503), failure(504), sessionCreated()],
    [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
  });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "opened",
  );
  await jest.advanceTimersByTimeAsync(6_000);
  expect(await promise).toBe("opened");
  const creates = requests.filter(
    ({ method, path }) => method === "POST" && path === createPath,
  );
  expect(creates).toHaveLength(3);
  expect(new Set(creates.map(({ body }) => JSON.stringify(body))).size).toBe(1);
});

it("retries an open whose usage the router couldn't record, and gets the session", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [
      failure(409, {
        code: "operation_completed_usage_unconfirmed",
        retryable: false,
      }),
      sessionCreated(),
    ],
    [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
  });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async (opened) => opened.sessionId,
  );
  await jest.advanceTimersByTimeAsync(2_000);
  expect(await promise).toBe(session.sessionId);
  const creates = requests.filter(
    ({ method, path }) => method === "POST" && path === createPath,
  );
  expect(creates).toHaveLength(2);
  expect(keyOf(creates[1])).toBe(keyOf(creates[0]));
});

it("stops on a plan's usage limit without retrying or recovering", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [
      failure(429, {
        code: "capability_usage_limit",
        meter: "browser.session_seconds",
        grain: "*",
        reason: "quota",
      }),
    ],
  });
  const fn = jest.fn(async () => "unused");
  await expect(
    runManagedSession(sessions, { recording: false }, fn),
  ).rejects.toMatchObject({ status: 429, code: "capability_usage_limit" });
  expect(requests).toHaveLength(1);
  expect(fn).not.toHaveBeenCalled();
});

it("retries a plan's rate limit", async () => {
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [
      failure(429, { code: "capability_usage_limit", reason: "rate" }),
      sessionCreated(),
    ],
    [`DELETE ${closePath(session.sessionId)}`]: [completedClose()],
  });
  const promise = runManagedSession(
    sessions,
    { recording: false },
    async () => "opened",
  );
  await jest.advanceTimersByTimeAsync(2_000);
  expect(await promise).toBe("opened");
  expect(
    requests.filter(
      ({ method, path }) => method === "POST" && path === createPath,
    ),
  ).toHaveLength(2);
});

it("closes a session on the host its ID names", async () => {
  const served = { sessionId: "kb_session-1", cdpUrl: "wss://sessions.test" };
  const { requests, sessions } = fixture({
    [`POST ${createPath}`]: [opened(served)],
    [`DELETE sessions:${closePath(served.sessionId)}`]: [completedClose()],
  });
  await runManagedSession(
    sessions,
    { recording: false },
    async () => undefined,
  );
  expect(requests.at(-1)).toMatchObject({
    method: "DELETE",
    host: SESSIONS_HOST,
    path: closePath(served.sessionId),
  });
});

it("routes stub calls through the session lifecycle overrides", async () => {
  const calls: StubCallRecord[] = [];
  const closeManaged = jest.fn(() => ({
    status: "terminated",
    settlement: "completed",
  }));
  const client = createStubClient({
    overrides: {
      "browserAutomation.sessions.createManaged": () => ({
        sessionId: "override-session",
        cdpUrl: "ws://stub.local/x",
      }),
      "browserAutomation.sessions.closeManaged": closeManaged,
    },
    calls,
  });
  let receivedSessionId: string | undefined;
  await client.browserAutomation.withManagedSession(
    { recording: false },
    async (receivedSession) => {
      receivedSessionId = receivedSession.sessionId;
    },
  );
  expect(receivedSessionId).toBe("override-session");
  expect(closeManaged).toHaveBeenCalledWith("override-session");
  const createRecord = calls.find(
    ({ capability }) =>
      capability === "browserAutomation.sessions.createManaged",
  );
  expect(
    (createRecord?.args[0] as { idempotencyKey?: string }).idempotencyKey,
  ).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  expect(calls.map(({ capability }) => capability)).toEqual([
    "browserAutomation.sessions.createManaged",
    "browserAutomation.sessions.closeManaged",
  ]);
  expect(calls[1].args).toEqual(["override-session"]);
});
