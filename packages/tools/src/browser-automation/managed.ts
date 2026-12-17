import { randomUUID } from "node:crypto";
import {
  Transport,
  capabilityCall,
  defaultTransport,
} from "../_client/index.js";
import { BrowserAutomationHttpError, ensureOk } from "./errors.js";

/** Reuse this key for retries of the same mutation and input. */
export interface BrowserMutation {
  idempotencyKey: string;
}
/**
 * A capability a managed session must support beyond a CDP client driving it.
 * `ai_tasks`: the session will run `browserAutomation.tasks`.
 */
export type ManagedSessionFeature = "ai_tasks";
export interface ManagedSessionInput extends BrowserMutation {
  recording: boolean;
  tags?: string[];
  profileId?: string;
  idleTimeoutMinutes?: number;
  maxDurationMinutes?: number;
  headless?: false;
  adblock?: true;
  stealth?: true;
  captchaSolver?: true;
  proxy?: true;
  /** Declare every feature you will use on the session; a session opened without `ai_tasks` may refuse tasks. */
  features?: ManagedSessionFeature[];
}
/** A session accessed with its secret sessionId. Both a CDP client and a managed task can control it, at separate times. */
export interface ManagedBrowserSession {
  sessionId: string;
  cdpUrl: string;
  liveViewUrl?: string;
}
export interface BrowserSessionInfo {
  sessionId: string;
  status: string;
  tags: string[];
}
export interface BrowserCreationRecovery {
  status: "completed" | "cleanup_only" | "unknown";
  sessions: BrowserSessionInfo[];
}
export interface ManagedSessionSettlement {
  status: "terminated";
  settlement: "completed" | "pending";
}
export type BrowserTaskStatus =
  | "queued"
  | "running"
  | "paused"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "canceled";
export interface BrowserTask {
  taskId: string;
  sessionId: string;
  status: BrowserTaskStatus;
  result?: unknown;
  error?: unknown;
}
export interface BrowserTaskInput extends BrowserMutation {
  sessionId: string;
  instructions: string;
  url?: string;
  protectedValues?: Record<string, string>;
  /** Maximum task steps, from 1 to 80. */
  maxSteps: number;
  outputSchema: Record<string, unknown>;
}
export interface BrowserTaskControl extends BrowserMutation {
  taskId: string;
}
export interface BrowserTaskResponse extends BrowserTaskControl {
  requestId: string;
  response: string | boolean | Record<string, unknown>;
}
export interface BrowserTaskControlResult {
  taskId: string;
  sessionId: string;
  status: "success";
}
export interface BrowserInterventions {
  status: string;
  requests: Array<{ requestId: string; message?: string; inputType?: string }>;
}

/** Save browser state from a session. The profile becomes ready after the session closes. */
export interface BrowserProfileInput extends BrowserMutation {
  sessionId: string;
}
export interface BrowserProfile {
  profileId: string;
  /** Poll until ready before restoring this profile in another session. */
  status: string;
}
export interface BrowserProfileDelete extends BrowserMutation {
  profileId: string;
}
export interface BrowserRecordingControl extends BrowserMutation {
  sessionId: string;
}
export interface BrowserRecordings {
  items: Array<{ id: string; isPrimary: boolean }>;
}
export interface BrowserRecordingDelete {
  sessionId: string;
  /** A listed recording ID, or primary for the session's primary recording. */
  recordingId: string;
}
export interface BrowserRecordingFetch {
  sessionId: string;
  /** A single byte range, for example bytes=0-1023. */
  range?: string;
  /** Cancels the request and reading its response body. */
  signal?: AbortSignal;
}
export interface BrowserRecordingControlResult {
  status: "success";
}
export interface BrowserRecordingDeleteResult {
  status: "deleted" | "success";
}

/** The `:name` segments of a route template. */
type RouteParams<T extends string> =
  T extends `${string}:${infer P}/${infer Rest}`
    ? P | RouteParams<Rest>
    : T extends `${string}:${infer P}`
      ? P
      : never;

/**
 * A route template and the IDs for its `:name` segments. Session, task, and profile IDs
 * and creation keys are secret handles, so only the unfilled template reaches usage analytics.
 */
interface Route {
  template: string;
  ids: object;
}

const route = <T extends string>(
  template: T,
  ids: Record<RouteParams<T>, string>,
): Route => ({ template, ids });

/**
 * Fill each `:name` segment from the route's IDs. An ID must be a non-empty string and
 * not `.` or `..`: fetch resolves dot segments, which would send the request to another route.
 */
function pathOf({ template, ids }: Route): string {
  return template.replace(/:(\w+)/g, (_, name: string) => {
    const id = (ids as Record<string, unknown>)[name];
    if (typeof id !== "string" || id === "" || id === "." || id === "..")
      throw new BrowserAutomationHttpError(
        // Usually `{ sessionId }` given to a call that takes the ID itself. Say so, and that
        // nothing was sent, so the 400 isn't read as the server's answer.
        typeof id === "object" && id !== null
          ? `${name} must be a string, not an object. Nothing was sent.`
          : `${name} is required and must be a non-empty string other than . or ..`,
        400,
        { error: "invalid_id" },
      );
    return encodeURIComponent(id);
  });
}

/** Refuse a key the browser API would reject, before anything is sent. */
function assertIdempotencyKey(key: string): void {
  if (!/^[a-zA-Z0-9_.:-]{1,512}$/.test(key) || key === "." || key === "..")
    throw new BrowserAutomationHttpError(
      "Invalid browser idempotency key",
      400,
      { error: "invalid_key" },
    );
}

function browserRequests(baseUrl: string, transport?: Transport) {
  const send = async (path: Route, init: RequestInit, errorPrefix: string) =>
    ensureOk(
      await (transport ?? defaultTransport()).fetch(
        `${baseUrl}/v1/browser${pathOf(path)}`,
        init,
        { analyticsUrl: `${baseUrl}/v1/browser${path.template}` },
      ),
      errorPrefix,
    );
  async function call<T>(
    method: string,
    path: Route,
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    if (key !== undefined) assertIdempotencyKey(key);
    const response = await send(
      path,
      {
        method,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(key !== undefined ? { "idempotency-key": key } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal !== undefined ? { signal } : {}),
      },
      "Browser request failed",
    );
    return ((await response.json()) as { data: T }).data;
  }
  return { send, call };
}

type BrowserRequests = ReturnType<typeof browserRequests>;

/**
 * Where managed browser requests go. A session opens through the Sapiom API's
 * capability router, which chooses the browser; every later request goes to the
 * host that serves that session or profile, which its ID names.
 */
export interface ManagedBrowserHosts {
  /** Serves every session, profile, and task whose ID carries no `sessions` prefix. */
  automation: string;
  /** Serves the sessions and profiles whose IDs carry its prefixes. */
  sessions: string;
  /** Sapiom API base URL for the routed open. Omitted: the transport's, then the environment's. */
  core?: string;
}

// The `sessions` host issues IDs with these prefixes.
const SESSIONS_HOST_SESSION_PREFIX = "kb_";
const SESSIONS_HOST_PROFILE_PREFIX = "kp_";

function managedRequests(hosts: ManagedBrowserHosts, transport?: Transport) {
  const automation = browserRequests(hosts.automation, transport);
  const sessions = browserRequests(hosts.sessions, transport);
  const byPrefix = (id: unknown, prefix: string) =>
    typeof id === "string" && id.startsWith(prefix) ? sessions : automation;
  return {
    automation,
    sessions,
    /** The host serving this session. */
    forSession: (sessionId: unknown) =>
      byPrefix(sessionId, SESSIONS_HOST_SESSION_PREFIX),
    /** The host that saved this profile: a profile reopens only there. */
    forProfile: (profileId: unknown) =>
      byPrefix(profileId, SESSIONS_HOST_PROFILE_PREFIX),
  };
}

/** Internal binding shared by the named namespace and an explicit client. */
export function managedBrowserApi(
  hosts: ManagedBrowserHosts,
  transport?: Transport,
) {
  const requests = managedRequests(hosts, transport);
  const { automation } = requests;
  const lifecycle = lifecycleOf(hosts, requests, transport);
  /** POST the input as the body, sending its idempotency key as a header. */
  const post = <T>(
    host: BrowserRequests,
    path: "/profiles" | "/tasks",
    { idempotencyKey, ...body }: BrowserMutation,
  ) => host.call<T>("POST", route(path, {}), body, idempotencyKey);
  // Only one host runs tasks, so a task ID needs no routing.
  const taskControl = (
    operation: "pause" | "resume" | "respond",
    input: BrowserTaskControl,
    body: unknown = {},
  ) =>
    automation.call<BrowserTaskControlResult>(
      "POST",
      route(`/tasks/:taskId/${operation}`, input),
      body,
      input.idempotencyKey,
    );
  const recordingControl = (
    operation: "pause" | "resume",
    input: BrowserRecordingControl,
  ) =>
    requests
      .forSession(input.sessionId)
      .call<BrowserRecordingControlResult>(
        "POST",
        route(`/sessions/:sessionId/recordings/${operation}`, input),
        {},
        input.idempotencyKey,
      );
  return {
    sessions: {
      /** Create a session for CDP control or managed tasks. Defaults: idle 5 minutes, maximum 20 minutes. Existing sessions.create remains unchanged. */
      createManaged: (input: ManagedSessionInput) =>
        lifecycle.createManaged(input),
      get: (sessionId: string) =>
        requests
          .forSession(sessionId)
          .call<BrowserSessionInfo>(
            "GET",
            route("/sessions/:sessionId", { sessionId }),
          ),
      /** Recover with the original API key and creation key. Never creates or pays again. */
      recover: (idempotencyKey: string) => lifecycle.recover(idempotencyKey),
      /** Close only sessions created with createManaged. Retry when settlement is pending. */
      closeManaged: (sessionId: string) => lifecycle.closeManaged(sessionId),
    },
    profiles: {
      /** Save an unrecorded session without protected inputs. Close it to finish the save. */
      save: (input: BrowserProfileInput) =>
        post<BrowserProfile>(
          requests.forSession(input.sessionId),
          "/profiles",
          input,
        ),
      get: (profileId: string) =>
        requests
          .forProfile(profileId)
          .call<BrowserProfile>(
            "GET",
            route("/profiles/:profileId", { profileId }),
          ),
      /** Reuse the original key if deletion needs reconciliation. */
      delete: (input: BrowserProfileDelete) =>
        requests.forProfile(input.profileId).call<{
          status: "deleted";
        }>("DELETE", route("/profiles/:profileId", input), undefined, input.idempotencyKey),
    },
    recordings: {
      /** Takes the session ID, or `{ sessionId }` as the other recording calls do. */
      list: (session: string | { sessionId: string }) => {
        // `?.`: a missing session still gets pathOf's invalid_id error, not a TypeError.
        const sessionId =
          typeof session === "string" ? session : session?.sessionId;
        return requests
          .forSession(sessionId)
          .call<BrowserRecordings>(
            "GET",
            route("/sessions/:sessionId/recordings", { sessionId }),
          );
      },
      pause: (input: BrowserRecordingControl) =>
        recordingControl("pause", input),
      resume: (input: BrowserRecordingControl) =>
        recordingControl("resume", input),
      delete: (input: BrowserRecordingDelete) =>
        requests
          .forSession(input.sessionId)
          .call<BrowserRecordingDeleteResult>(
            "DELETE",
            route("/sessions/:sessionId/recordings/:recordingId", input),
          ),
      /** Stream the primary video through Sapiom. The response retains range headers and HTTP 206. */
      fetch: (input: BrowserRecordingFetch) =>
        requests.forSession(input.sessionId).send(
          route("/sessions/:sessionId/recordings/primary/fetch", input),
          {
            method: "GET",
            headers: {
              accept: "video/mp4",
              ...(input.range ? { range: input.range } : {}),
            },
            signal: input.signal,
          },
          "Browser recording request failed",
        ),
    },
    tasks: {
      /** Start one task using its secret sessionId. Stop client CDP actions before this call. */
      start: (input: BrowserTaskInput) =>
        post<BrowserTask>(
          requests.forSession(input.sessionId),
          "/tasks",
          input,
        ),
      get: (taskId: string) =>
        automation.call<BrowserTask>(
          "GET",
          route("/tasks/:taskId", { taskId }),
        ),
      /** Request pause. Confirm paused state before a CDP client or person acts. */
      pause: (input: BrowserTaskControl) => taskControl("pause", input),
      /** Stop client CDP actions before resuming the task. */
      resume: (input: BrowserTaskControl) => taskControl("resume", input),
      interventions: (taskId: string) =>
        automation.call<BrowserInterventions>(
          "GET",
          route("/tasks/:taskId/interventions", { taskId }),
        ),
      respond: (input: BrowserTaskResponse) =>
        taskControl("respond", input, {
          requestId: input.requestId,
          response: input.response,
        }),
    },
  };
}

/** The managed sessions, tasks, profiles, and recordings API bound to one transport. */
export type ManagedBrowserApi = ReturnType<typeof managedBrowserApi>;

export interface ManagedSessionLifecycle {
  createManaged(
    input: ManagedSessionInput,
    signal?: AbortSignal,
  ): Promise<ManagedBrowserSession>;
  recover(
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<BrowserCreationRecovery>;
  closeManaged(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ManagedSessionSettlement>;
}

/**
 * Open a session through the Sapiom API's capability router, which chooses the
 * browser and counts the session against the plan. The router answers with the
 * session itself, not a `{ data }` envelope.
 */
async function openThroughRouter(
  hosts: ManagedBrowserHosts,
  transport: Transport | undefined,
  input: ManagedSessionInput,
  signal?: AbortSignal,
): Promise<ManagedBrowserSession> {
  assertIdempotencyKey(input.idempotencyKey);
  return capabilityCall<ManagedBrowserSession>(
    "browser.session.create",
    { ...input },
    {
      transport,
      baseUrl: hosts.core,
      errorPrefix: "Browser request failed",
      // The shared message carries the response body; this error keeps the body out of its message.
      makeError: (_message, status, body) =>
        new BrowserAutomationHttpError(
          `Browser request failed: HTTP ${status}`,
          status,
          body,
        ),
      signal,
    },
  );
}

type RecoveryAnswer =
  | { recovery: BrowserCreationRecovery }
  | { error: unknown };

const isNotFound = (error: unknown) =>
  error instanceof BrowserAutomationHttpError && error.status === 404;

const confirmsSession = (answer: RecoveryAnswer) =>
  "recovery" in answer &&
  (answer.recovery?.status === "completed" ||
    answer.recovery?.status === "cleanup_only");

/**
 * Once one host confirms a session, recovery waits this long for the other. A host
 * that never answers must not hide a session the caller has to close: without the
 * limit, the caller's request timeout would end recovery before it returned.
 */
const RECOVERY_PEER_GRACE_MS = 2_000;

/**
 * Ask both hosts, because a creation key doesn't say which browser served the open.
 * A 404 means that host never saw the key. A session either host confirms wins, with
 * every session both listed; a host still silent `RECOVERY_PEER_GRACE_MS` after the
 * other confirmed, or when the caller's signal aborts, is cancelled, and the confirmed
 * sessions are returned. Otherwise a host that failed with anything but a 404
 * fails the call, so the caller asks again; then any answer is `unknown`; and a 404
 * from both stays a 404.
 */
async function recoverFromEitherHost(
  requests: ReturnType<typeof managedRequests>,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<BrowserCreationRecovery> {
  const path = route("/sessions/recovery/:idempotencyKey", { idempotencyKey });
  const hosts = [requests.automation, requests.sessions];
  const settled: Array<RecoveryAnswer | undefined> = hosts.map(() => undefined);
  const confirmed = () =>
    settled.some((answer) => answer !== undefined && confirmsSession(answer));
  // Ends both requests: the caller's signal, or the grace running out.
  const requestsEnd = new AbortController();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  // The other host's request may ignore the abort, so a session already confirmed
  // is returned at once rather than after the grace.
  const onCallerAbort = () => {
    requestsEnd.abort();
    if (confirmed()) finish();
  };
  let grace: ReturnType<typeof setTimeout> | undefined;
  let unanswered = hosts.length;
  if (signal?.aborted) onCallerAbort();
  else signal?.addEventListener("abort", onCallerAbort, { once: true });
  hosts.forEach((host, index) => {
    void host
      .call<BrowserCreationRecovery>(
        "GET",
        path,
        undefined,
        undefined,
        requestsEnd.signal,
      )
      .then(
        (recovery): RecoveryAnswer => ({ recovery }),
        (error: unknown): RecoveryAnswer => ({ error }),
      )
      .then((answer) => {
        settled[index] = answer;
        if (--unanswered === 0) finish();
        else if (confirmsSession(answer)) {
          // Once the caller has given up, a confirmation can't wait for the grace.
          if (signal?.aborted) finish();
          else grace ??= setTimeout(finish, RECOVERY_PEER_GRACE_MS);
        }
      });
  });
  try {
    await finished;
  } finally {
    clearTimeout(grace);
    signal?.removeEventListener("abort", onCallerAbort);
    // Cancels a host still unanswered; a no-op once both answered.
    requestsEnd.abort();
  }
  const answers = settled.filter(
    (answer): answer is RecoveryAnswer => answer !== undefined,
  );
  const recoveries = answers.flatMap((answer) =>
    "recovery" in answer ? [answer.recovery] : [],
  );
  const sessions = recoveries.flatMap((recovery) =>
    Array.isArray(recovery?.sessions) ? recovery.sessions : [],
  );
  const reported = (status: BrowserCreationRecovery["status"]) =>
    recoveries.some((recovery) => recovery?.status === status);
  if (reported("completed")) return { status: "completed", sessions };
  if (reported("cleanup_only")) return { status: "cleanup_only", sessions };
  for (const answer of answers)
    if ("error" in answer && !isNotFound(answer.error)) throw answer.error;
  if (recoveries.length > 0) return { status: "unknown", sessions };
  throw (answers[0] as { error: unknown }).error;
}

function lifecycleOf(
  hosts: ManagedBrowserHosts,
  requests: ReturnType<typeof managedRequests>,
  transport?: Transport,
): ManagedSessionLifecycle {
  return {
    createManaged: (input, signal) =>
      openThroughRouter(hosts, transport, input, signal),
    recover: (idempotencyKey, signal) =>
      recoverFromEitherHost(requests, idempotencyKey, signal),
    closeManaged: (sessionId, signal) =>
      requests
        .forSession(sessionId)
        .call(
          "DELETE",
          route("/sessions/:sessionId", { sessionId }),
          undefined,
          undefined,
          signal,
        ),
  };
}

/** @internal Session lifecycle requests for withManagedSession; each accepts an abort signal. */
export function managedSessionLifecycle(
  hosts: ManagedBrowserHosts,
  transport?: Transport,
): ManagedSessionLifecycle {
  return lifecycleOf(hosts, managedRequests(hosts, transport), transport);
}

export type WithManagedSessionInput = Omit<
  ManagedSessionInput,
  "idempotencyKey"
> & { idempotencyKey?: string };

export interface WithManagedSessionOptions {
  /** Called when a close has not completed within the retry window, so the caller can retry closeManaged later. */
  onPendingClose?: (sessionId: string) => void | Promise<void>;
}

const CREATE_RETRY_WINDOW_MS = 90_000;
const CREATE_RETRY_INITIAL_DELAY_MS = 2_000;
const CREATE_RETRY_MAX_DELAY_MS = 10_000;
const RECOVERY_WINDOW_MS = 120_000;
const RECOVERY_INTERVAL_MS = 10_000;
const CLOSE_WINDOW_MS = 90_000;
const CLOSE_INTERVAL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** How long a timed-out request may take to settle on its own once aborted. */
const ABORT_SETTLE_MS = 100;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withRequestTimeout<T>(
  deadline: number,
  op: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  const timedOut = () => {
    const error = new Error("Browser request timed out");
    error.name = "TimeoutError";
    return error;
  };
  let rejectTimeout!: (error: Error) => void;
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  // An op that answers as soon as it is aborted wins over the timeout: recovery then
  // returns a session one host confirmed while the other never answered. An op that
  // ignores its signal still times out.
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    settleTimer = setTimeout(() => rejectTimeout(timedOut()), ABORT_SETTLE_MS);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()),
  );

  try {
    return await Promise.race([
      // A failure caused by the abort is still reported as the timeout.
      op(signal).catch((error: unknown) => {
        throw signal.aborted ? timedOut() : error;
      }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
    clearTimeout(settleTimer);
    signal.removeEventListener("abort", onAbort);
  }
}

function isUncertain(error: unknown): boolean {
  if (!(error instanceof BrowserAutomationHttpError)) return true;
  // A plan's quota, allocation, or overage limit holds until its window resets;
  // only a rate limit clears within seconds.
  if (error.code === "capability_usage_limit")
    return usageLimitReason(error.body) === "rate";
  return (
    error.status === 429 ||
    error.status >= 500 ||
    error.code === "browser_outcome_unknown" ||
    // The session opened but the router couldn't record its usage; the same key returns it.
    error.code === "operation_completed_usage_unconfirmed"
  );
}

function usageLimitReason(body: unknown): unknown {
  return typeof body === "object" && body !== null
    ? (body as { reason?: unknown }).reason
    : undefined;
}

async function closeWithRetry(
  sessions: ManagedSessionLifecycle,
  sessionId: string,
  options?: WithManagedSessionOptions,
): Promise<void> {
  const deadline = Date.now() + CLOSE_WINDOW_MS;
  while (Date.now() <= deadline) {
    try {
      const result = await withRequestTimeout(deadline, (signal) =>
        sessions.closeManaged(sessionId, signal),
      );
      if (result.settlement === "completed") return;
      if (Date.now() + CLOSE_INTERVAL_MS > deadline) break;
    } catch (error) {
      if (error instanceof BrowserAutomationHttpError && error.status === 404) {
        return;
      }
      const retryable =
        isUncertain(error) ||
        (error instanceof BrowserAutomationHttpError &&
          (error.status === 409 || error.status >= 500));
      if (!retryable || Date.now() + CLOSE_INTERVAL_MS > deadline) break;
    }
    await sleep(CLOSE_INTERVAL_MS);
  }

  try {
    await options?.onPendingClose?.(sessionId);
  } catch {
    /* swallow */
  }
}

export async function runManagedSession<T>(
  sessions: ManagedSessionLifecycle,
  input: WithManagedSessionInput,
  fn: (session: ManagedBrowserSession) => Promise<T>,
  options?: WithManagedSessionOptions,
): Promise<T> {
  const createInput: ManagedSessionInput = {
    ...input,
    idempotencyKey: input.idempotencyKey ?? randomUUID(),
  };
  const createDeadline = Date.now() + CREATE_RETRY_WINDOW_MS;
  let delay = CREATE_RETRY_INITIAL_DELAY_MS;
  let session: ManagedBrowserSession | undefined;
  let sawUncertain = false;
  let lastUncertain: unknown;
  let definiteError: unknown;

  while (session === undefined) {
    try {
      session = await withRequestTimeout(createDeadline, (signal) =>
        sessions.createManaged(createInput, signal),
      );
    } catch (error) {
      if (!isUncertain(error)) {
        if (!sawUncertain) throw error;
        definiteError = error;
        break;
      }
      sawUncertain = true;
      lastUncertain = error;
      if (Date.now() + delay > createDeadline) break;
      await sleep(delay);
      delay = Math.min(delay * 2, CREATE_RETRY_MAX_DELAY_MS);
    }
  }

  if (session === undefined) {
    const recoveryDeadline = Date.now() + RECOVERY_WINDOW_MS;
    try {
      while (Date.now() <= recoveryDeadline) {
        let recovery;
        try {
          recovery = await withRequestTimeout(recoveryDeadline, (signal) =>
            sessions.recover(createInput.idempotencyKey, signal),
          );
        } catch (error) {
          if (!isUncertain(error)) break;
          if (Date.now() + RECOVERY_INTERVAL_MS > recoveryDeadline) break;
          await sleep(RECOVERY_INTERVAL_MS);
          continue;
        }

        if (
          recovery.status === "completed" ||
          recovery.status === "cleanup_only"
        ) {
          for (const recoveredSession of recovery.sessions) {
            await closeWithRetry(sessions, recoveredSession.sessionId, options);
          }
          break;
        }
        if (recovery.status !== "unknown") break;
        if (Date.now() + RECOVERY_INTERVAL_MS > recoveryDeadline) break;
        await sleep(RECOVERY_INTERVAL_MS);
      }
    } catch {
      /* Preserve the creation error. */
    }
    throw definiteError ?? lastUncertain;
  }

  try {
    return await fn(session);
  } finally {
    await closeWithRetry(sessions, session.sessionId, options);
  }
}
