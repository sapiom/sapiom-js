import { createClient } from "../client.js";
import { createStubClient } from "../stub/index.js";
import { Transport } from "../_client/index.js";
import { managedBrowserApi, managedSessionLifecycle } from "./managed.js";
import { BrowserAutomationHttpError } from "./errors.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
/** Answer every request with the `{ data }` envelope of a successful response. */
const reply =
  (data: unknown, status = 200): typeof globalThis.fetch =>
  async () =>
    json({ data }, status);
/** The three hosts: the router opens sessions; each later call goes to the host its ID names. */
const HOSTS = {
  automation: "https://fixture.test",
  sessions: "https://sessions.fixture.test",
  core: "https://core.fixture.test",
};
/** Fail every request with the gateway's error body: top-level fields, no `{ data }` envelope. */
const fail =
  (status: number, body: Record<string, unknown>): typeof globalThis.fetch =>
  async () =>
    json({ statusCode: status, ...body, requestId: "request-1" }, status);

function fixture(
  impl: typeof globalThis.fetch = reply({
    taskId: "task-1",
    sessionId: "session-1",
    status: "running",
  }),
) {
  const fetch = jest.fn(impl);
  const transport = new Transport({ apiKey: "test-key", fetch });
  /** Each request the mock received, with its headers and parsed JSON body. */
  const sent = () =>
    fetch.mock.calls.map(([url, init]) => ({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      body:
        init?.body === undefined ? undefined : JSON.parse(init.body as string),
      signal: init?.signal,
    }));
  return {
    fetch,
    sent,
    transport,
    api: managedBrowserApi(HOSTS, transport),
  };
}
const input = {
  sessionId: "session-1",
  instructions: "Open the fixture",
  maxSteps: 5,
  outputSchema: { type: "object" },
  idempotencyKey: "task-key",
};

it("uses the public task contract and preserves one key across retries", async () => {
  const { fetch, sent, api } = fixture();
  await api.tasks.start(input);
  await api.tasks.start(input);
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const request of sent()) {
    expect(request.url).toBe("https://fixture.test/v1/browser/tasks");
    expect(request.headers.get("idempotency-key")).toBe("task-key");
    expect(request.headers.get("x-idempotency-key")).toBeNull();
    expect(request.headers.get("x-sapiom-api-key")).toBe("test-key");
    expect(request.body).toEqual({
      sessionId: "session-1",
      instructions: input.instructions,
      maxSteps: 5,
      outputSchema: input.outputSchema,
    });
  }
});

it("opens a managed session through the router, with the key and declared features in the body", async () => {
  const { sent, api } = fixture(async () =>
    json({ sessionId: "session-1", cdpUrl: "wss://fixture.test" }, 201),
  );
  expect(
    await api.sessions.createManaged({
      recording: false,
      profileId: "secret-profile-id",
      features: ["ai_tasks"],
      idempotencyKey: "create-key",
    }),
  ).toEqual({ sessionId: "session-1", cdpUrl: "wss://fixture.test" });
  const [request] = sent();
  expect(request.method).toBe("POST");
  expect(request.url).toBe(
    "https://core.fixture.test/v1/capabilities/browser.session.create",
  );
  expect(request.headers.get("x-api-key")).toBe("test-key");
  expect(request.headers.get("idempotency-key")).toBeNull();
  expect(request.body).toEqual({
    idempotencyKey: "create-key",
    recording: false,
    profileId: "secret-profile-id",
    features: ["ai_tasks"],
  });
});

it("keeps a router error's body out of its message and keeps its code", async () => {
  const { api, fetch } = fixture(
    fail(409, {
      code: "operation_completed_usage_unconfirmed",
      message: "private upstream detail",
      retryable: false,
    }),
  );
  const error = await api.sessions
    .createManaged({ recording: false, idempotencyKey: "create-key" })
    .catch((error: BrowserAutomationHttpError) => error);
  expect(error).toBeInstanceOf(BrowserAutomationHttpError);
  expect(error).toMatchObject({
    status: 409,
    code: "operation_completed_usage_unconfirmed",
  });
  expect((error as BrowserAutomationHttpError).message).toBe(
    "Browser request failed: HTTP 409",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("refuses an invalid creation key before asking the router", async () => {
  const { api, fetch } = fixture();
  await expect(
    api.sessions.createManaged({ recording: false, idempotencyKey: "bad key" }),
  ).rejects.toMatchObject({ status: 400, body: { error: "invalid_key" } });
  expect(fetch).not.toHaveBeenCalled();
});

it("sends each session call to the host that serves the session", async () => {
  const { sent, api } = fixture(reply({ status: "success" }));
  for (const sessionId of ["kb_session-1", "session-1"]) {
    await api.sessions.get(sessionId);
    await api.recordings.list(sessionId);
    await api.recordings.pause({ sessionId, idempotencyKey: "pause-key" });
    await api.recordings.resume({ sessionId, idempotencyKey: "resume-key" });
    await api.recordings.delete({ sessionId, recordingId: "primary" });
    await api.recordings.fetch({ sessionId });
    await api.tasks.start({ ...input, sessionId });
    await api.profiles.save({ sessionId, idempotencyKey: "save-key" });
    await api.sessions.closeManaged(sessionId);
  }
  const hosts = sent().map(({ url }) => new URL(url).host);
  expect(hosts).toEqual([
    ...Array(9).fill("sessions.fixture.test"),
    ...Array(9).fill("fixture.test"),
  ]);
});

it("sends profile reads and deletes to the host that saved the profile", async () => {
  const { sent, api } = fixture(reply({ profileId: "kp_1", status: "ready" }));
  for (const profileId of ["kp_profile-1", "profile-1"]) {
    await api.profiles.get(profileId);
    await api.profiles.delete({ profileId, idempotencyKey: "delete-key" });
  }
  expect(sent().map(({ url }) => url)).toEqual([
    "https://sessions.fixture.test/v1/browser/profiles/kp_profile-1",
    "https://sessions.fixture.test/v1/browser/profiles/kp_profile-1",
    "https://fixture.test/v1/browser/profiles/profile-1",
    "https://fixture.test/v1/browser/profiles/profile-1",
  ]);
});

it("keeps task-ID calls on the host that runs tasks", async () => {
  const { sent, api } = fixture();
  await api.tasks.get("task-1");
  await api.tasks.interventions("task-1");
  await api.tasks.pause({ taskId: "task-1", idempotencyKey: "pause-key" });
  await api.tasks.resume({ taskId: "task-1", idempotencyKey: "resume-key" });
  await api.tasks.respond({
    taskId: "task-1",
    idempotencyKey: "respond-key",
    requestId: "input-1",
    response: "yes",
  });
  expect(new Set(sent().map(({ url }) => new URL(url).host))).toEqual(
    new Set(["fixture.test"]),
  );
});

it("binds controls to task IDs and sends only response fields", async () => {
  const { sent, api } = fixture();
  await api.tasks.pause({ taskId: "task/1", idempotencyKey: "pause-key" });
  await api.tasks.resume({ taskId: "task/1", idempotencyKey: "resume-key" });
  await api.tasks.respond({
    taskId: "task/1",
    idempotencyKey: "respond-key",
    requestId: "input-1",
    response: "yes",
  });
  const requests = sent();
  expect(requests.map(({ url }) => url)).toEqual(
    ["pause", "resume", "respond"].map(
      (op) => `https://fixture.test/v1/browser/tasks/task%2F1/${op}`,
    ),
  );
  expect(requests[2].body).toEqual({
    requestId: "input-1",
    response: "yes",
  });
});

it("recovers a creation read-only from both hosts with the original API key", async () => {
  const { sent, api } = fixture(
    reply({ status: "cleanup_only", sessions: [] }),
  );
  await api.sessions.recover("create-key");
  const requests = sent();
  expect(requests.map(({ url }) => url)).toEqual([
    "https://fixture.test/v1/browser/sessions/recovery/create-key",
    "https://sessions.fixture.test/v1/browser/sessions/recovery/create-key",
  ]);
  for (const request of requests) {
    expect(request.method).toBe("GET");
    expect(request.headers.get("x-sapiom-api-key")).toBe("test-key");
  }
});

describe("recovery across both hosts", () => {
  type HostAnswer =
    | Record<string, unknown>
    | number
    | Error
    | "hang"
    | "ignores-abort";
  /**
   * Answer each host's recovery with a `{ data }` body, an error status, a thrown
   * network error, or no answer until the request is aborted.
   */
  const recoveryFixture = (answers: {
    automation: HostAnswer;
    sessions: HostAnswer;
  }) =>
    fixture(async (url, init) => {
      const host =
        new URL(String(url)).host === "sessions.fixture.test"
          ? answers.sessions
          : answers.automation;
      if (host === "ignores-abort")
        return new Promise<Response>(() => undefined);
      if (host === "hang")
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            ),
          ),
        );
      if (host instanceof Error) throw host;
      if (typeof host === "number")
        return json({ statusCode: host, requestId: "request-1" }, host);
      return json({ data: host });
    });
  const lost = (sessionId: string) => ({
    sessionId,
    status: "active",
    tags: [],
  });

  it("returns the session the host that served the open confirms", async () => {
    const { api } = recoveryFixture({
      automation: 404,
      sessions: { status: "completed", sessions: [lost("kb_1")] },
    });
    await expect(api.sessions.recover("create-key")).resolves.toEqual({
      status: "completed",
      sessions: [lost("kb_1")],
    });
  });

  it("lists every session either host holds", async () => {
    const { api } = recoveryFixture({
      automation: { status: "cleanup_only", sessions: [lost("session-1")] },
      sessions: { status: "completed", sessions: [lost("kb_1")] },
    });
    await expect(api.sessions.recover("create-key")).resolves.toEqual({
      status: "completed",
      sessions: [lost("session-1"), lost("kb_1")],
    });
  });

  it("keeps a confirmed session when the other host fails", async () => {
    const { api } = recoveryFixture({
      automation: { status: "cleanup_only", sessions: [lost("session-1")] },
      sessions: 503,
    });
    await expect(api.sessions.recover("create-key")).resolves.toEqual({
      status: "cleanup_only",
      sessions: [lost("session-1")],
    });
  });

  it("returns a confirmed session shortly after it, cancelling a host that never answers", async () => {
    jest.useFakeTimers();
    try {
      const { api, sent } = recoveryFixture({
        automation: { status: "completed", sessions: [lost("session-1")] },
        sessions: "hang",
      });
      const recovered = api.sessions.recover("create-key");
      await jest.advanceTimersByTimeAsync(2_000);
      await expect(recovered).resolves.toEqual({
        status: "completed",
        sessions: [lost("session-1")],
      });
      const silent = sent().find(
        ({ url }) => new URL(url).host === "sessions.fixture.test",
      );
      expect(silent?.signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("returns a confirmed session as soon as the caller aborts, even when the other host ignores the abort", async () => {
    jest.useFakeTimers();
    try {
      const { transport } = recoveryFixture({
        automation: { status: "completed", sessions: [lost("session-1")] },
        sessions: "ignores-abort",
      });
      const controller = new AbortController();
      let outcome: unknown = "pending";
      void managedSessionLifecycle(HOSTS, transport)
        .recover("create-key", controller.signal)
        .then(
          (recovery) => (outcome = recovery),
          (error: unknown) => (outcome = error),
        );
      await jest.advanceTimersByTimeAsync(500);
      expect(outcome).toBe("pending");
      controller.abort();
      await jest.advanceTimersByTimeAsync(0);
      expect(outcome).toEqual({
        status: "completed",
        sessions: [lost("session-1")],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("returns a confirmation that arrives after the caller aborted without waiting out the grace", async () => {
    jest.useFakeTimers();
    try {
      let confirm!: () => void;
      const { transport } = fixture(async (url) => {
        if (new URL(String(url)).host === "sessions.fixture.test")
          return new Promise<Response>(() => undefined);
        // Answers only when told to, ignoring the abort like the other host.
        return new Promise<Response>((resolve) => {
          confirm = () =>
            resolve(
              json({
                data: { status: "completed", sessions: [lost("session-1")] },
              }),
            );
        });
      });
      const controller = new AbortController();
      let outcome: unknown = "pending";
      void managedSessionLifecycle(HOSTS, transport)
        .recover("create-key", controller.signal)
        .then(
          (recovery) => (outcome = recovery),
          (error: unknown) => (outcome = error),
        );
      await jest.advanceTimersByTimeAsync(0);
      controller.abort();
      confirm();
      await jest.advanceTimersByTimeAsync(0);
      expect(outcome).toEqual({
        status: "completed",
        sessions: [lost("session-1")],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("waits for a silent host until the caller's signal ends it, while no host has confirmed", async () => {
    jest.useFakeTimers();
    try {
      const { transport } = recoveryFixture({
        automation: 404,
        sessions: "hang",
      });
      const controller = new AbortController();
      let outcome: unknown = "pending";
      void managedSessionLifecycle(HOSTS, transport)
        .recover("create-key", controller.signal)
        .then(
          (recovery) => (outcome = recovery),
          (error: unknown) => (outcome = error),
        );
      await jest.advanceTimersByTimeAsync(60_000);
      expect(outcome).toBe("pending");
      controller.abort();
      await jest.advanceTimersByTimeAsync(0);
      expect(outcome).toMatchObject({ name: "AbortError" });
    } finally {
      jest.useRealTimers();
    }
  });

  it("answers unknown when one host is unsure and the other never saw the key", async () => {
    const { api } = recoveryFixture({
      automation: { status: "unknown", sessions: [] },
      sessions: 404,
    });
    await expect(api.sessions.recover("create-key")).resolves.toEqual({
      status: "unknown",
      sessions: [],
    });
  });

  it("fails while a host that might hold the session can't answer", async () => {
    const { api } = recoveryFixture({
      automation: 404,
      sessions: new TypeError("fetch failed"),
    });
    await expect(api.sessions.recover("create-key")).rejects.toThrow(
      "fetch failed",
    );
  });

  it("stays a 404 when neither host saw the key", async () => {
    const { api } = recoveryFixture({ automation: 404, sessions: 404 });
    await expect(api.sessions.recover("create-key")).rejects.toMatchObject({
      status: 404,
    });
  });
});

it("exposes the new methods through the explicit client and the local stub", async () => {
  const fetch = jest.fn(
    reply({ taskId: "task-1", sessionId: "session-1", status: "completed" }),
  );
  const client = createClient({ apiKey: "test-key", fetch });
  expect((await client.browserAutomation.tasks.get("task-1")).status).toBe(
    "completed",
  );
  await client.shutdown();
  const stub = createStubClient();
  const session = await stub.browserAutomation.sessions.createManaged({
    recording: false,
    features: ["ai_tasks"],
    idempotencyKey: "create-key",
  });
  expect(
    (
      await stub.browserAutomation.tasks.start({
        ...input,
        sessionId: session.sessionId,
      })
    ).status,
  ).toBe("completed");
  expect(
    (await stub.browserAutomation.sessions.closeManaged(session.sessionId))
      .settlement,
  ).toBe("completed");
});

it("saves and deletes secret profiles with stable mutation keys", async () => {
  const { sent, api } = fixture(
    reply({ profileId: "profile-1", status: "scheduled" }),
  );
  await api.profiles.save({
    sessionId: "session-1",
    idempotencyKey: "save-key",
  });
  await api.profiles.get("profile/1");
  await api.profiles.delete({
    profileId: "profile/1",
    idempotencyKey: "delete-key",
  });
  const requests = sent();
  expect(requests.map(({ url }) => url)).toEqual([
    "https://fixture.test/v1/browser/profiles",
    "https://fixture.test/v1/browser/profiles/profile%2F1",
    "https://fixture.test/v1/browser/profiles/profile%2F1",
  ]);
  expect(requests[0].body).toEqual({ sessionId: "session-1" });
  expect(requests[0].headers.get("idempotency-key")).toBe("save-key");
  expect(requests[2].method).toBe("DELETE");
  expect(requests[2].body).toBeUndefined();
  expect(requests[2].headers.get("idempotency-key")).toBe("delete-key");
});

it("controls recordings under their session and sends the same key on retry", async () => {
  const { sent, api } = fixture(reply({ status: "success" }));
  const control = { sessionId: "session/1", idempotencyKey: "record-key" };
  await api.recordings.pause(control);
  await api.recordings.pause(control);
  await api.recordings.resume({ ...control, idempotencyKey: "resume-key" });
  await api.recordings.list(control.sessionId);
  await api.recordings.delete({
    sessionId: control.sessionId,
    recordingId: "record/1",
  });
  const requests = sent();
  expect(requests.map(({ url }) => url)).toEqual(
    ["pause", "pause", "resume", "", "record%2F1"].map(
      (op) =>
        `https://fixture.test/v1/browser/sessions/session%2F1/recordings${op ? "/" + op : ""}`,
    ),
  );
  expect(requests[0].headers.get("idempotency-key")).toBe("record-key");
  expect(requests[1].headers.get("idempotency-key")).toBe("record-key");
  expect(requests[4].method).toBe("DELETE");
});

it("streams video bytes with range metadata, authentication, and cancellation", async () => {
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const { sent, api } = fixture(
    async () =>
      new Response(bytes, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 0-7/100",
          "accept-ranges": "bytes",
        },
      }),
  );
  const controller = new AbortController();
  const response = await api.recordings.fetch({
    sessionId: "session/1",
    range: "bytes=0-7",
    signal: controller.signal,
  });
  expect(response.status).toBe(206);
  expect(response.headers.get("content-range")).toBe("bytes 0-7/100");
  expect(response.headers.get("content-type")).toBe("video/mp4");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  const [request] = sent();
  expect(request.url).toBe(
    "https://fixture.test/v1/browser/sessions/session%2F1/recordings/primary/fetch",
  );
  expect(request.headers.get("range")).toBe("bytes=0-7");
  expect(request.headers.get("x-sapiom-api-key")).toBe("test-key");
  expect(request.signal).toBe(controller.signal);
});

it("propagates an uncertain mutation once, keeping error details out of the message", async () => {
  const { api, fetch } = fixture(
    fail(409, {
      code: "browser_outcome_unknown",
      message: "private upstream detail",
    }),
  );
  const error = await api.tasks
    .start(input)
    .catch((error: BrowserAutomationHttpError) => error);
  expect(error).toBeInstanceOf(BrowserAutomationHttpError);
  expect(error).toMatchObject({
    status: 409,
    code: "browser_outcome_unknown",
    body: {
      code: "browser_outcome_unknown",
      message: "private upstream detail",
    },
  });
  expect((error as BrowserAutomationHttpError).message).toBe(
    "Browser request failed: HTTP 409",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("retains a supplied top-level Sapiom code without inferring codes", async () => {
  const { api } = fixture(fail(409, { code: "browser_outcome_unknown" }));
  await expect(api.tasks.start(input)).rejects.toMatchObject({
    status: 409,
    code: "browser_outcome_unknown",
  });
});

it("does not retry a failed video request or parse it as successful media", async () => {
  const { api, fetch } = fixture(
    fail(502, { code: "upstream_unavailable", message: "Video not available" }),
  );
  await expect(
    api.recordings.fetch({ sessionId: "session-1" }),
  ).rejects.toMatchObject({ status: 502 });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("rejects invalid mutation keys before sending a profile or recording change", async () => {
  const { api, fetch } = fixture();
  await expect(
    api.profiles.save({ sessionId: "session-1", idempotencyKey: "bad key" }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    api.recordings.pause({ sessionId: "session-1", idempotencyKey: "" }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects a missing or dot-segment ID before sending a request", async () => {
  const { api, fetch } = fixture();
  // fetch resolves `..`, so this recording delete would otherwise close the session.
  await expect(
    api.recordings.delete({ sessionId: "session-1", recordingId: ".." }),
  ).rejects.toMatchObject({ status: 400, body: { error: "invalid_id" } });
  await expect(api.tasks.get("")).rejects.toMatchObject({ status: 400 });
  await expect(api.sessions.recover(".")).rejects.toMatchObject({
    status: 400,
  });
  await expect(
    api.tasks.pause({
      taskId: undefined as unknown as string,
      idempotencyKey: "pause-key",
    }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetch).not.toHaveBeenCalled();
});

it("lists recordings from the session ID or from { sessionId }, as the other recording calls take it", async () => {
  const { sent, api } = fixture(reply({ items: [] }));
  for (const sessionId of ["kb_session-1", "session/1"]) {
    await api.recordings.list(sessionId);
    await api.recordings.list({ sessionId });
  }
  expect(sent().map(({ method, url }) => `${method} ${url}`)).toEqual([
    "GET https://sessions.fixture.test/v1/browser/sessions/kb_session-1/recordings",
    "GET https://sessions.fixture.test/v1/browser/sessions/kb_session-1/recordings",
    "GET https://fixture.test/v1/browser/sessions/session%2F1/recordings",
    "GET https://fixture.test/v1/browser/sessions/session%2F1/recordings",
  ]);
  // The local stub takes the method's type from the same place, so it accepts both too.
  const stub = createStubClient();
  expect(
    (
      await stub.browserAutomation.recordings.list({
        sessionId: "stub-session",
      })
    ).items,
  ).toHaveLength(1);
});

it("refuses a recordings list without a session ID with invalid_id, not a TypeError", async () => {
  const { api, fetch } = fixture();
  for (const session of [undefined, null, {}]) {
    await expect(
      api.recordings.list(session as unknown as string),
    ).rejects.toMatchObject({
      status: 400,
      body: { error: "invalid_id" },
      message:
        "sessionId is required and must be a non-empty string other than . or ..",
    });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("says when a call that takes an ID gets an object, and that nothing was sent", async () => {
  const { api, fetch } = fixture();
  // What an untyped caller sends when it gives these calls an object, as the others take.
  const asId = (ids: object) => ids as unknown as string;
  const calls: Array<[name: string, call: () => Promise<unknown>]> = [
    ["sessionId", () => api.sessions.get(asId({ sessionId: "kb_session-1" }))],
    [
      "sessionId",
      () => api.sessions.closeManaged(asId({ sessionId: "session-1" })),
    ],
    [
      "idempotencyKey",
      () => api.sessions.recover(asId({ idempotencyKey: "open-key" })),
    ],
    ["profileId", () => api.profiles.get(asId({ profileId: "kp_profile-1" }))],
    ["taskId", () => api.tasks.get(asId({ taskId: "task-1" }))],
    ["taskId", () => api.tasks.interventions(asId({ taskId: "task-1" }))],
  ];
  for (const [name, call] of calls) {
    const error = await call().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BrowserAutomationHttpError);
    expect(error).toMatchObject({
      status: 400,
      body: { error: "invalid_id" },
      message: `${name} must be a string, not an object. Nothing was sent.`,
    });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("binds profile and recording methods to the explicit client and Local Run overrides", async () => {
  const fetch = jest.fn(reply({ profileId: "profile-1", status: "ready" }));
  const client = createClient({ apiKey: "test-key", fetch });
  expect(
    (await client.browserAutomation.profiles.get("profile-1")).profileId,
  ).toBe("profile-1");
  await client.shutdown();
  const stub = createStubClient();
  expect(
    (
      await stub.browserAutomation.profiles.save({
        sessionId: "stub-session",
        idempotencyKey: "save-key",
      })
    ).profileId,
  ).toBe("stub-profile");
  expect(
    (await stub.browserAutomation.profiles.get("stub-profile")).status,
  ).toBe("ready");
  expect(
    (
      await stub.browserAutomation.profiles.delete({
        profileId: "stub-profile",
        idempotencyKey: "delete-key",
      })
    ).status,
  ).toBe("deleted");
  expect(
    (await stub.browserAutomation.recordings.list("stub-session")).items[0]
      .isPrimary,
  ).toBe(true);
  expect(
    (
      await stub.browserAutomation.recordings.pause({
        sessionId: "stub-session",
        idempotencyKey: "pause-key",
      })
    ).status,
  ).toBe("success");
  expect(
    (
      await stub.browserAutomation.recordings.resume({
        sessionId: "stub-session",
        idempotencyKey: "resume-key",
      })
    ).status,
  ).toBe("success");
  expect(
    (
      await stub.browserAutomation.recordings.delete({
        sessionId: "stub-session",
        recordingId: "primary",
      })
    ).status,
  ).toBe("deleted");
  const video = await stub.browserAutomation.recordings.fetch({
    sessionId: "stub-session",
  });
  expect(video.headers.get("content-type")).toBe("video/mp4");
  expect((await video.arrayBuffer()).byteLength).toBe(0);
});

it("uses Local Run overrides for profile readiness and streamed video", async () => {
  const stub = createStubClient({
    overrides: {
      "browserAutomation.profiles.get": {
        profileId: "profile-1",
        status: "scheduled",
      },
      "browserAutomation.recordings.fetch": () =>
        new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-range": "bytes 0-1/2",
          },
        }),
    },
  });
  expect((await stub.browserAutomation.profiles.get("profile-1")).status).toBe(
    "scheduled",
  );
  const response = await stub.browserAutomation.recordings.fetch({
    sessionId: "session-1",
    range: "bytes=0-1",
  });
  expect(response.status).toBe(206);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(
    new Uint8Array([1, 2]),
  );
});
