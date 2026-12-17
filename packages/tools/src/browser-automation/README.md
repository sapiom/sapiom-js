# browserAutomation

Hosted browser sessions, screenshots, and identity management.

## Start with a managed session

A managed session is a hosted browser for your own agent or Playwright, or for
tasks you submit to Sapiom. It needs no balance: the session counts against your
plan's browser usage instead of authorizing a payment.

```typescript
import { chromium } from "playwright";
import { createClient } from "@sapiom/tools";

const sapiom = createClient({ apiKey: process.env.SAPIOM_API_KEY });
const title = await sapiom.browserAutomation.withManagedSession(
  { recording: false },
  async (session) => {
    const driver = await chromium.connectOverCDP(session.cdpUrl);
    try {
      const page = driver.contexts()[0].pages()[0];
      await page.goto("https://example.com");
      return await page.title();
    } finally {
      await driver.close();
    }
  },
);
```

[Managed sessions and tasks](#managed-sessions-and-tasks) covers the whole API:
retries, recovery, tasks, profiles, and recordings.

## Paid methods: screenshots and sessions

`screenshot`, `withSession`, `sessions.create`, and `sessions.createWithIdentity`
are the same browser automation tools your agents call over MCP, callable directly
from your code. Each one authorizes a payment from your Sapiom balance, so it fails
with HTTP 402 when the balance can't cover it; see [Billing](#billing).

```typescript
import { createClient } from "@sapiom/tools";
const sapiom = createClient({ apiKey: process.env.SAPIOM_API_KEY });

// One-shot screenshot — no session required:
const shot = await sapiom.browserAutomation.screenshot({
  url: "https://example.com",
});
shot.url; // absolute hosted image URL
shot.expiresAt; // ISO-8601 expiry (~1 hour)
```

Ambient import works too:

```typescript
import { browserAutomation } from "@sapiom/tools";
const shot = await browserAutomation.screenshot({ url: "https://example.com" });
```

## Sessions

A session gives you a CDP WebSocket (`cdpUrl`) that you can connect to with
Playwright or Puppeteer. Screenshots taken inside a session carry no per-call
charge — billing settles when you close the session.

```typescript
// Option A — withSession: opens + attempts close in a finally block.
const result = await sapiom.browserAutomation.withSession(async (session) => {
  session.cdpUrl; // pass to Playwright's browser.connectOverCDP(...)
  session.expiresAt; // payment-context expiry, including a settlement buffer
  session.maxDurationSec; // browser maximum duration in seconds
  session.liveViewUrl; // interactive view of the same browser, for a person to watch or take over
  session.liveViewMode; // "persistent" (whole session), or absent on older gateways

  // session-bound screenshot — sessionId injected automatically:
  const shot = await session.screenshot({ url: "https://example.com" });
  return shot.url;
});

// Option B — manual open/close:
const session = await sapiom.browserAutomation.sessions.create();
try {
  const shot = await sapiom.browserAutomation.screenshot({
    url: "https://example.com",
    sessionId: session.sessionId, // no per-call charge
  });
} finally {
  const settlement = await sapiom.browserAutomation.sessions.close(
    session.sessionId,
  );
  settlement.settled; // true on success
  settlement.capturedAmountUsd; // amount captured on successful settlement
}
```

`withSession` attempts to close the session in a `finally` block. It suppresses close errors
to preserve the callback result or error. Use `sessions.close` directly when your code must
check settlement success.

**Live view.** `session.liveViewUrl` opens an interactive view of the same browser in any web
browser, on any device. Use it to hand a step the agent should not do itself — a sign-in, a
one-time code, a payment confirmation — to a person: they act inside the same session, and your
code resumes over `cdpUrl` with cookies intact. Anyone holding the link can act in the browser, so
treat it like a credential: send it to one person over a channel you trust, and close the session
when the step is done. Current gateways return `session.liveViewMode: "persistent"`: the link
lasts for the whole session and can be reopened after a viewer disconnects. Single-use live
views are not supported. Older gateways omit `liveViewMode`. Local Run stub sessions do not
include `liveViewUrl`.

## Sessions with identity

When you have a stored identity, open a session pre-authenticated:

```typescript
const result = await sapiom.browserAutomation.withSession(
  async (session) => {
    // browser starts logged in to the identity's site
    const shot = await session.screenshot({
      url: "https://app.example.com/dashboard",
    });
    return shot;
  },
  { identityId: "id_abc123" },
);
```

## Session lifetime

Pass integer-minute timeout options to `sessions.create`, `sessions.createWithIdentity`, or
`withSession`:

```typescript
const session = await sapiom.browserAutomation.sessions.create({
  idleTimeoutMinutes: 30,
  maxDurationMinutes: 180,
});
```

`idleTimeoutMinutes` defaults to 5 and accepts 1–60; `maxDurationMinutes` defaults to 20 and
accepts 1–240. Values outside those ranges are rejected by the gateway with HTTP 400. The idle
timer starts only when all CDP/live-view clients disconnect. Reconnecting resets idle but never
extends maximum duration, so idle 30 / max 20 still ends at 20 minutes. Always close sessions
when finished to request settlement of actual usage.

`maxDurationSec` reports the configured browser maximum. `expiresAt` reports the gateway
payment-context expiry, which includes a settlement buffer. It does not prove the browser is
still active; the browser can end earlier due to the idle timeout or explicit close.

The gateway must support configurable session timeouts before you use these options. The
180-minute example above authorizes $3. The default 20-minute duration authorizes $1; see
[Billing](#billing) for the authorization policy and settlement limits.

## Screenshot options

```typescript
const shot = await sapiom.browserAutomation.screenshot({
  url: "https://example.com",
  width: 1280, // viewport width in pixels
  height: 800, // viewport height in pixels
  fullPage: true, // capture full scrollable height
  format: "jpeg", // "png" (default) or "jpeg"
  imageQuality: 85, // JPEG quality 0–100 (only for format: "jpeg")
  waitMs: 1000, // wait 1 s after load before capturing
});
```

## Identities

Store credentials once; reuse them across sessions:

```typescript
const identity = await sapiom.browserAutomation.identities.create({
  source: "https://app.example.com/login", // login page URL (required)
  name: "My App Account", // optional label
  credentials: [
    {
      type: "username_password",
      username: "user@example.com",
      password: "secret",
    },
  ],
  shouldCache: true,
});

identity.id; // pass as identityId to sessions.createWithIdentity / withSession
identity.status; // lifecycle status
```

Supported credential types: `"profile"`, `"username_password"`, `"authenticator"`,
`"custom"`.

## Error handling

Failed requests throw `BrowserAutomationHttpError` (carries `status` + parsed
`body`), exported from `@sapiom/tools`.

```typescript
import { BrowserAutomationHttpError } from "@sapiom/tools";

try {
  await sapiom.browserAutomation.screenshot({ url: "https://example.com" });
} catch (err) {
  if (err instanceof BrowserAutomationHttpError) {
    console.error(err.status, err.body);
    // 401 — missing or invalid API key
    // 402 — the balance can't cover a paid method
    // 400 — bad parameters
    // 404 — session not found or expired
  }
}
```

## Billing

| Operation                                         | Charge                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `sessions.create` / `sessions.createWithIdentity` | Authorizes $1 per started hour of the requested maximum duration; $1 by default, up to $4 |
| `sessions.close`                                  | Requests settlement of actual usage against the authorization                             |
| `screenshot` (one-shot)                           | `$0.01` per call                                                                          |
| `screenshot` (in-session)                         | No per-call charge                                                                        |
| `identities.create`                               | Free                                                                                      |
| `sessions.createManaged` / `withManagedSession`   | No payment authorization: the session's seconds count against your plan's browser usage   |

The authorization is `ceil(maxDurationMinutes / 60) × $1`, using 20 minutes when omitted.
For example, 60 minutes authorizes $1, 61 minutes authorizes $2, and 240 minutes authorizes $4.
This payment authorization does not impose a provider usage or traffic limit. Settlement
captures the reported usage, up to the authorized amount.

Sessions expire at the configured maximum duration, but expiry does not guarantee payment
settlement. Always close sessions when finished. `withSession` attempts to close the session;
use `sessions.close` directly and check `settled` when you must verify settlement success.

## Managed sessions and tasks

Use `browserAutomation.sessions.createManaged` to open a browser for either your own
model and CDP driver or a task submitted through `browserAutomation.tasks`. Sapiom
selects the task implementation internally. No provider credential or selection is
needed. Existing `sessions.create`, `createWithIdentity`, `close`, and `withSession`
keep their current API. Close managed sessions with `closeManaged`.

A managed session opens through the Sapiom API, which chooses the browser. Every
later call goes to the service that serves that session or profile, which the SDK
reads from its ID, so keep IDs exactly as returned. The session counts against
your plan's browser usage; it authorizes no payment.

Declare in `features` what you will use beyond driving the browser yourself.
Running tasks needs `features: ["ai_tasks"]`: a session opened without it can
answer `tasks.start` with HTTP 409 `unsupported_on_this_browser`. To reopen a
profile in a session that runs tasks, save it from a session that declared
`ai_tasks`. A request no browser can serve as declared, such as tasks on a profile
saved without `ai_tasks`, answers HTTP 422.

Supply `recording` explicitly. Omitted timeouts default to 5 minutes idle and 20
minutes maximum duration. The same timeout ranges and disconnect rules documented
above apply. A session that reopens a profile can't be recorded: `profileId` with
`recording: true` answers HTTP 400. Connection URLs are opaque: pass them to a CDP
driver or live viewer; do not parse their host, path, or query parameters.

Treat `sessionId`, `taskId`, `profileId`, and connection URLs as credentials. Your
application must enforce access for each user and conversation. Do not log them.
The SDK's usage analytics records route templates such as `/v1/browser/tasks/:taskId`,
never these IDs or creation keys.
Save returned IDs; there is no session-list endpoint. Tags are metadata, not a
session discovery or access mechanism.

### Run a session with automatic cleanup

```typescript
import { chromium } from "playwright";

const browser = sapiom.browserAutomation;
const title = await browser.withManagedSession(
  { recording: false },
  async (session) => {
    const driver = await chromium.connectOverCDP(session.cdpUrl);
    try {
      return await driver.contexts()[0].pages()[0].title();
    } finally {
      await driver.close();
    }
  },
  {
    onPendingClose: (sessionId) => {
      // Store a cleanup job to retry closeManaged.
    },
  },
);
```

If you omit `idempotencyKey`, the helper generates one. It retries uncertain
creation outcomes with the same key and input, and retries the close until
settlement completes. A plan's usage limit (HTTP 429 `capability_usage_limit`) is
retried only when its `reason` is `rate`. Each request has its own timeout; a request that never
answers is treated like a network failure. If creation remains uncertain, it
checks for and closes any session left behind before rethrowing the creation error.
It closes the session in `finally`, even when your callback throws; close problems
never replace the callback's result or error. `onPendingClose` receives the session
ID when a close has not completed. If creation never confirms and recovery still
reports no browser, `withManagedSession` throws. To reconcile later with
`sessions.recover`, pass your own `idempotencyKey` and store it first; recovery
accepts only the API key that sent the original request.

### Control with your own model and driver

```typescript
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { createClient } from "@sapiom/tools";

const sapiom = createClient({ apiKey: process.env.SAPIOM_API_KEY });
const browser = sapiom.browserAutomation;
// Store this key before sending, so a lost response can be retried with the same key.
const createKey = randomUUID();
const session = await browser.sessions.createManaged({
  idempotencyKey: createKey,
  recording: false,
});
try {
  const driver = await chromium.connectOverCDP(session.cdpUrl);
  try {
    const page = driver.contexts()[0].pages()[0];
    await page.goto("https://example.com");
    console.log(await page.title());
    // Your model can choose further actions for this driver.
  } finally {
    await driver.close();
  }
} finally {
  const closed = await browser.sessions.closeManaged(session.sessionId);
  if (closed.settlement === "pending") {
    // Store a cleanup job to retry closeManaged until settlement is completed.
    console.error("Browser settlement is pending");
  }
  await sapiom.shutdown();
}
```

### Submit instructions and handle human input

The following function accepts an application callback that asks the user for a
response. Put a deadline on that callback as well. Save each mutation key before
sending and retain it for retries of the same input. The function keeps each answer
with its key and resends both until the response is confirmed.

```typescript
import { randomUUID } from "node:crypto";
import { BrowserAutomationHttpError, createClient } from "@sapiom/tools";

async function readTitle(askUser: (message: string) => Promise<string>) {
  const sapiom = createClient({ apiKey: process.env.SAPIOM_API_KEY });
  const browser = sapiom.browserAutomation;
  const createKey = randomUUID();
  const taskKey = randomUUID();
  const session = await browser.sessions.createManaged({
    idempotencyKey: createKey,
    recording: false,
    features: ["ai_tasks"],
  });
  const deadline = Date.now() + 120_000;
  const answers = new Map<
    string,
    { key: string; response: string; confirmed: boolean }
  >();
  try {
    const task = await browser.tasks.start({
      idempotencyKey: taskKey,
      sessionId: session.sessionId,
      instructions: "Read the public page title.",
      url: "https://example.com",
      maxSteps: 10,
      outputSchema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
        additionalProperties: false,
      },
    });
    while (Date.now() < deadline) {
      const current = await browser.tasks.get(task.taskId);
      if (current.status === "completed") {
        // Inspect and validate the result before using it. Completion alone is not success.
        return current.result;
      }
      if (["failed", "canceled"].includes(current.status)) {
        throw new Error(`Browser task ${current.status}`);
      }
      if (current.status === "paused") {
        throw new Error("Browser task needs an explicit resume decision");
      }
      if (current.status === "waiting_for_input") {
        const pending = await browser.tasks.interventions(task.taskId);
        for (const request of pending.requests) {
          let answer = answers.get(request.requestId);
          if (!answer) {
            const response = await askUser(
              request.message ?? "Browser input required",
            );
            answer = { key: randomUUID(), response, confirmed: false };
            answers.set(request.requestId, answer);
          }
          // A confirmed response can stay visible for a while. Do not send it again.
          if (answer.confirmed) continue;
          try {
            await browser.tasks.respond({
              taskId: task.taskId,
              requestId: request.requestId,
              response: answer.response,
              idempotencyKey: answer.key,
            });
            answer.confirmed = true;
          } catch (error) {
            // Resend an uncertain outcome on the next poll with the same key and answer.
            const uncertain =
              !(error instanceof BrowserAutomationHttpError) ||
              error.code === "browser_outcome_unknown";
            if (!uncertain) throw error;
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error("Browser task wait limit reached");
  } finally {
    const closed = await browser.sessions.closeManaged(session.sessionId);
    if (closed.settlement === "pending") {
      // Store a cleanup job to retry closeManaged with this session ID.
      console.error("Browser settlement is pending");
    }
    await sapiom.shutdown();
  }
}
```

Task states are `queued`, `running`, `paused`, `waiting_for_input`, `completed`,
`failed`, and `canceled`. `result` and `error` are optional and are not assumed to
match your output schema automatically. Inspect the returned content and validate
it in your application. `maxSteps` accepts 1–80.

A session has no permanent driver mode. Stop CDP actions before starting or resuming
a task. To take control, call `tasks.pause({ taskId, idempotencyKey })`, then read
task state until pause is confirmed. `waiting_for_input` can remain visible after
pause; confirm the pause receipt before acting. An unconfirmed control returns
HTTP 409. The caller must prevent concurrent CDP actions. A stale task ID cannot
control a newer task.

### Profiles

Profiles save browser state for a later session. They use generated secret IDs,
not caller-chosen names. Save only from an unrecorded session without protected
inputs. Finish any task first. Close the source session to complete the save, then
poll `profiles.get` until its status is `ready` before restoring it. Bound the poll
and keep the ID for cleanup if readiness is delayed.

```typescript
const profile = await browser.profiles.save({
  sessionId: session.sessionId,
  idempotencyKey: savedProfileKey,
});
await browser.sessions.closeManaged(session.sessionId);
const state = await browser.profiles.get(profile.profileId);
if (state.status === "ready") {
  const restored = await browser.sessions.createManaged({
    idempotencyKey: savedRestoreKey,
    recording: false,
    profileId: profile.profileId,
  });
  // Use restored.cdpUrl or tasks, then close restored.sessionId.
}
await browser.profiles.delete({
  profileId: profile.profileId,
  idempotencyKey: savedDeleteKey,
});
```

### Recordings

Recording methods require a session created with `recording: true`. Pause and
resume apply while it is active. List, fetch, and delete use the same secret session
ID. `list` takes it as a string or as `{ sessionId }`. `fetch` streams the
primary video through Sapiom and returns a standard
`Response`, including HTTP 206 and range headers when requested. It does not return
a provider download URL. Consume or cancel the body; supply `signal` to abort.

```typescript
await browser.recordings.pause({ sessionId, idempotencyKey: savedPauseKey });
await browser.recordings.resume({ sessionId, idempotencyKey: savedResumeKey });
await browser.sessions.closeManaged(sessionId);
const recordings = await browser.recordings.list(sessionId);
const video = await browser.recordings.fetch({
  sessionId,
  range: "bytes=0-1023",
});
const bytes = await video.arrayBuffer();
await browser.recordings.delete({ sessionId, recordingId: "primary" });
```

A delete response acknowledges deletion. It does not prove physical file removal.
A later video read can return HTTP 502; do not use that response or a stale listing
as proof of deletion. Protected inputs and profile saves are not allowed on recorded
sessions. `protectedValues` and structured intervention responses require an
unrecorded session with no persistent profile.

### Retries, recovery, and billing

`createManaged` goes to the Sapiom API, with its key in the body as
`idempotencyKey`. Every other path is relative to the browser service that serves
the session or profile, which the SDK reads from its ID; task IDs go to the service
that runs tasks. `sessions.recover` asks every browser service, because a creation
key doesn't say which one served it.

| SDK method                           | HTTP request                                                       | Idempotency key |
| ------------------------------------ | ------------------------------------------------------------------ | --------------- |
| `sessions.createManaged`             | `POST /v1/capabilities/browser.session.create` (Sapiom API)        | Yes, in body    |
| `sessions.get`                       | `GET /v1/browser/sessions/:sessionId`                              | No              |
| `sessions.closeManaged`              | `DELETE /v1/browser/sessions/:sessionId`                           | No              |
| `sessions.recover`                   | `GET /v1/browser/sessions/recovery/:idempotencyKey`                | No              |
| `tasks.start`                        | `POST /v1/browser/tasks`                                           | Yes             |
| `tasks.get`                          | `GET /v1/browser/tasks/:taskId`                                    | No              |
| `tasks.interventions`                | `GET /v1/browser/tasks/:taskId/interventions`                      | No              |
| `tasks.pause` / `resume` / `respond` | `POST /v1/browser/tasks/:taskId/pause`, `/resume`, `/respond`      | Yes             |
| `profiles.save`                      | `POST /v1/browser/profiles`                                        | Yes             |
| `profiles.get`                       | `GET /v1/browser/profiles/:profileId`                              | No              |
| `profiles.delete`                    | `DELETE /v1/browser/profiles/:profileId`                           | Yes             |
| `recordings.list`                    | `GET /v1/browser/sessions/:sessionId/recordings`                   | No              |
| `recordings.pause` / `resume`        | `POST /v1/browser/sessions/:sessionId/recordings/pause`, `/resume` | Yes             |
| `recordings.fetch`                   | `GET /v1/browser/sessions/:sessionId/recordings/primary/fetch`     | No              |
| `recordings.delete`                  | `DELETE /v1/browser/sessions/:sessionId/recordings/:recordingId`   | No              |

Apart from `createManaged`, the SDK sends each key as `Idempotency-Key`, the API's
one idempotency header.
The API still accepts the older `X-Idempotency-Key` spelling with the same
meaning; a request that carries both with different values is refused.

After a lost response, retry the same operation with its original key and input.
Do not generate a new key for an uncertain operation. Apart from
`withManagedSession`, the SDK makes one request per call and does not automatically
repeat mutations. `BrowserAutomationHttpError` exposes HTTP `status`, an optional
Sapiom `code`, and `body` for inspection. Its message omits the response body. Do
not log the body: it can contain sensitive data.

What a resend can settle:

- `createManaged`: a resend with the same key and input returns the same session
  once creation completed, with no second charge. Otherwise use
  `sessions.recover(key)`. `withManagedSession` does both for you. HTTP 503 (the
  browser service failed) and 504 (the Sapiom API ran out of time) are safe to
  resend. 409 `operation_completed_usage_unconfirmed` means the session opened but
  its usage wasn't recorded: resend to get the session. 429 `capability_usage_limit`
  means your plan refused the session; unless its `reason` is `rate`, it holds until
  the plan's window resets.
- `profiles.delete`: a resend checks whether the earlier attempt already
  succeeded before deleting again.
- `profiles.save`: a resend returns the same `profileId` and its recorded status.
  Only `ready` from `profiles.get`, after the source session closes, confirms the save.
- `tasks.start`, `tasks.pause`/`resume`/`respond`, `recordings.pause`/`resume`: an
  attempt lost after it was sent is never confirmed later, and resends keep
  returning `browser_outcome_unknown`. Stop controlling the session and close it.
- 400, 403, and 404 mean the request did not run. A 409 without a code is a state
  conflict, so read the current state before retrying. `browser_termination_pending`
  means a close or another operation on the session is still in progress; retry later.

`sessions.recover(createKey)` uses the original Sapiom API key and returns session
IDs and states, not connection URLs. Retry the original creation to retrieve a
completed receipt. A rotated API key cannot recover an old creation.
Direct HTTP callers using a payment proof must retain the same proof for recovery.
`cleanup_only` permits cleanup, not tasks; `unknown` means no resource is confirmed.

A managed session authorizes no payment. Its seconds count against your plan's
browser usage once it ends. `closeManaged` answers `settlement: "completed"` once
the browser has stopped; when it answers `pending`, retry later and keep a cleanup
job for the session ID. A session you never close ends at its idle or maximum
duration.

Local Run has matching stub methods, including profiles and recordings. Default
tasks complete immediately and default video responses have an empty body. Use
stub overrides to test human input, delayed readiness, range responses, errors,
and pending settlement.
