import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Transport } from "../_client/index.js";
import { BrowserAutomationHttpError } from "./errors.js";
import {
  managedBrowserApi,
  managedSessionLifecycle,
  runManagedSession,
} from "./managed.js";

/**
 * The managed client against recorded responses: the router's open and every route
 * each browser host serves today, captured from the services' own HTTP test harnesses
 * (each fixture's `source` says from where). Re-capture them when a host's responses
 * change; a shape the client no longer reads then fails here.
 */
type Role = "router" | "automation" | "sessions";
interface Exchange {
  name: string;
  method: string;
  route: string;
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}
const load = (role: Role): { exchanges: Exchange[] } =>
  JSON.parse(
    readFileSync(join(__dirname, "__fixtures__", `${role}.json`), "utf8"),
  ) as { exchanges: Exchange[] };
const fixtures: Record<Role, { exchanges: Exchange[] }> = {
  router: load("router"),
  automation: load("automation"),
  sessions: load("sessions"),
};
const exchange = (role: Role, name: string): Exchange => {
  const found = fixtures[role].exchanges.find(
    (candidate) => candidate.name === name,
  );
  if (!found) throw new Error(`No ${role} exchange named ${name}`);
  return found;
};
/** The `data` a recorded gateway response carries. */
const data = (role: Role, name: string) =>
  (exchange(role, name).body as { data: unknown }).data;

const HOSTS = {
  automation: "https://automation.test",
  sessions: "https://sessions.test",
  core: "https://core.test",
};
const roleOf = (url: URL): Role =>
  url.host === "core.test"
    ? "router"
    : url.host === "sessions.test"
      ? "sessions"
      : "automation";
const matches = (route: string, path: string) =>
  new RegExp(`^${route.replace(/:[A-Za-z]+/g, "[^/]+")}$`).test(path);

/**
 * Answer each request with the first expected exchange of the host it reached whose
 * method and route match, so parallel requests may arrive in either order.
 */
function replay(expected: Array<[Role, string]>) {
  const pending = expected.map(([role, name]) => ({
    role,
    ...exchange(role, name),
  }));
  const fetch = jest.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      const method = init?.method ?? "GET";
      const index = pending.findIndex(
        (candidate) =>
          candidate.role === roleOf(url) &&
          candidate.method === method &&
          matches(candidate.route, url.pathname),
      );
      if (index < 0) throw new Error(`Unexpected ${method} ${url.href}`);
      const [answer] = pending.splice(index, 1);
      return answer.headers
        ? new Response(new Uint8Array([0, 0, 0, 24]), {
            status: answer.status,
            headers: answer.headers,
          })
        : new Response(JSON.stringify(answer.body), {
            status: answer.status,
            headers: { "content-type": "application/json" },
          });
    },
  );
  return { pending, transport: new Transport({ apiKey: "test-key", fetch }) };
}

it("runs a session the router opens on the automation host through every route", async () => {
  const { pending, transport } = replay([
    ["router", "open, served by the automation host"],
    ["automation", "sessions.get"],
    ["automation", "recordings.list"],
    ["automation", "recordings.pause"],
    ["automation", "recordings.resume"],
    ["automation", "recordings.fetch"],
    ["automation", "tasks.start"],
    ["automation", "tasks.get"],
    ["automation", "tasks.pause"],
    ["automation", "tasks.interventions"],
    ["automation", "tasks.respond"],
    ["automation", "tasks.resume"],
    ["automation", "recordings.delete"],
    ["automation", "profiles.save"],
    ["automation", "profiles.get"],
    ["automation", "profiles.delete"],
    ["automation", "sessions.closeManaged"],
  ]);
  const api = managedBrowserApi(HOSTS, transport);

  const session = await api.sessions.createManaged({
    idempotencyKey: "contract-key",
    recording: true,
    tags: ["contract"],
    features: ["ai_tasks"],
  });
  expect(session).toEqual(
    exchange("router", "open, served by the automation host").body,
  );
  const { sessionId } = session;
  expect(await api.sessions.get(sessionId)).toEqual(
    data("automation", "sessions.get"),
  );
  const recordings = await api.recordings.list(sessionId);
  expect(recordings).toEqual(data("automation", "recordings.list"));
  expect(
    await api.recordings.pause({ sessionId, idempotencyKey: "pause-key" }),
  ).toEqual(data("automation", "recordings.pause"));
  expect(
    await api.recordings.resume({ sessionId, idempotencyKey: "resume-key" }),
  ).toEqual(data("automation", "recordings.resume"));
  const video = await api.recordings.fetch({ sessionId });
  expect(video.headers.get("content-type")).toBe("video/mp4");

  const task = await api.tasks.start({
    sessionId,
    instructions: "Open the public fixture and choose a time",
    maxSteps: 80,
    outputSchema: { type: "object" },
    idempotencyKey: "task-key",
  });
  expect(task).toEqual(data("automation", "tasks.start"));
  const { taskId } = task;
  expect(await api.tasks.get(taskId)).toEqual(data("automation", "tasks.get"));
  expect(
    await api.tasks.pause({ taskId, idempotencyKey: "task-pause-key" }),
  ).toEqual(data("automation", "tasks.pause"));
  expect(await api.tasks.interventions(taskId)).toEqual(
    data("automation", "tasks.interventions"),
  );
  expect(
    await api.tasks.respond({
      taskId,
      idempotencyKey: "respond-key",
      requestId: "input-1",
      response: "yes",
    }),
  ).toEqual(data("automation", "tasks.respond"));
  expect(
    await api.tasks.resume({ taskId, idempotencyKey: "task-resume-key" }),
  ).toEqual(data("automation", "tasks.resume"));
  expect(
    await api.recordings.delete({
      sessionId,
      recordingId: recordings.items[0].id,
    }),
  ).toEqual(data("automation", "recordings.delete"));

  const profile = await api.profiles.save({
    sessionId,
    idempotencyKey: "save-key",
  });
  expect(profile).toEqual(data("automation", "profiles.save"));
  expect(await api.profiles.get(profile.profileId)).toEqual(
    data("automation", "profiles.get"),
  );
  expect(
    await api.profiles.delete({
      profileId: profile.profileId,
      idempotencyKey: "delete-key",
    }),
  ).toEqual(data("automation", "profiles.delete"));
  expect(await api.sessions.closeManaged(sessionId)).toEqual(
    data("automation", "sessions.closeManaged"),
  );
  expect(pending).toEqual([]);
});

it("runs a session the router opens on the sessions host", async () => {
  const { pending, transport } = replay([
    ["router", "open, served by the sessions host"],
    ["sessions", "sessions.get"],
    ["sessions", "sessions.closeManaged"],
  ]);
  const api = managedBrowserApi(HOSTS, transport);

  const session = await api.sessions.createManaged({
    idempotencyKey: "contract-key",
    recording: false,
    tags: ["contract"],
  });
  expect(session).toEqual(
    exchange("router", "open, served by the sessions host").body,
  );
  expect(await api.sessions.get(session.sessionId)).toEqual(
    data("sessions", "sessions.get"),
  );
  expect(await api.sessions.closeManaged(session.sessionId)).toEqual(
    data("sessions", "sessions.closeManaged"),
  );
  expect(pending).toEqual([]);
});

it.each([
  ["sessions", "automation"],
  ["automation", "sessions"],
] as const)(
  "recovers a creation the %s host served while the %s host never saw the key",
  async (served, other) => {
    const { pending, transport } = replay([
      [served, "sessions.recover.completed"],
      [other, "sessions.recover.not_found"],
    ]);
    const api = managedBrowserApi(HOSTS, transport);
    expect(await api.sessions.recover("contract-key")).toEqual(
      data(served, "sessions.recover.completed"),
    );
    expect(pending).toEqual([]);
  },
);

it("keeps a 404 when neither host saw the creation key", async () => {
  const { transport } = replay([
    ["automation", "sessions.recover.not_found"],
    ["sessions", "sessions.recover.not_found"],
  ]);
  const api = managedBrowserApi(HOSTS, transport);
  const error = await api.sessions
    .recover("contract-key")
    .catch((error: unknown) => error);
  expect(error).toBeInstanceOf(BrowserAutomationHttpError);
  expect(error).toMatchObject({ status: 404 });
});

it.each([
  ["automation", "00000000-0000-4000-8000-000000000000"],
  ["sessions", "kb_unknownsessionid0000000"],
] as const)(
  "reads the %s host's unknown session as a definite 404",
  async (role, sessionId) => {
    const { transport } = replay([[role, "sessions.get.not_found"]]);
    const api = managedBrowserApi(HOSTS, transport);
    await expect(api.sessions.get(sessionId)).rejects.toMatchObject({
      status: 404,
      message: "Browser request failed: HTTP 404",
    });
  },
);

it("runs withManagedSession end to end against the recorded responses", async () => {
  const { pending, transport } = replay([
    ["router", "open, served by the sessions host"],
    ["sessions", "sessions.closeManaged"],
  ]);
  const result = await runManagedSession(
    managedSessionLifecycle(HOSTS, transport),
    { recording: false, idempotencyKey: "contract-key" },
    async (session) => session.cdpUrl,
  );
  expect(result).toBe(
    (
      exchange("router", "open, served by the sessions host").body as {
        cdpUrl: string;
      }
    ).cdpUrl,
  );
  expect(pending).toEqual([]);
});
