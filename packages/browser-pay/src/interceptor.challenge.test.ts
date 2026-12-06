import { setTimeout as pause } from "node:timers/promises";
import {
  startCdpStub,
  NO_REPLY,
  type CdpStub,
  type CdpCommand,
} from "../test/cdp-stub";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";

const SENTINEL = "OPAQUE_CHALLENGE_SENTINEL";
const ACS = "https://acs.example:8443";
const MERCHANT = "https://merchant.example";
const PATH = "/PRIVATE_CHALLENGE_PATH?PRIVATE_QUERY=hidden";
const realNow = Date.now;
async function waitFor(predicate: () => boolean, label: string) {
  const deadline = realNow() + 3000;
  while (!predicate()) {
    if (realNow() > deadline) throw new Error(`timed out waiting for ${label}`);
    await pause(10);
  }
}

describe("passive 3-D Secure challenge handoff", () => {
  let stub: CdpStub;
  let handle: InterceptorHandle;
  let events: InterceptorEvent[];
  let relay: jest.Mock;
  let warn: jest.Mock;
  let fetchedBody: string | undefined;
  let bodyError: boolean;
  let continueReply: ((command: CdpCommand) => unknown) | undefined;
  let evaluateReply: ((command: CdpCommand) => unknown) | undefined;
  let bodyReply: ((command: CdpCommand) => unknown) | undefined;

  beforeEach(async () => {
    events = [];
    relay = jest.fn();
    warn = jest.fn();
    bodyError = false;
    continueReply = undefined;
    bodyReply = undefined;
    evaluateReply = undefined;
    fetchedBody = undefined;
    stub = await startCdpStub((command) => {
      if (command.method === "Runtime.evaluate")
        return evaluateReply?.(command);
      if (command.method === "Fetch.continueRequest")
        return continueReply?.(command);
      if (command.method === "Network.getRequestPostData") {
        if (bodyReply) return bodyReply(command);
        if (bodyError) throw new Error(SENTINEL);
        return { postData: fetchedBody };
      }
    });
    handle = await attachInterceptor(stub.url, {
      relay: { relay },
      placeholder: {
        number: "4242424242424242",
        injectionRef: "inj_challenge",
      },
      logger: { warn },
      challengeTimeoutMs: 180,
    });
    handle.on((event) => events.push(event));
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "iframe-session",
        targetInfo: { targetId: "acs-frame", type: "iframe", url: ACS },
        waitingForDebugger: false,
      },
    });
    await waitFor(
      () => stub.commands.some((c) => c.method === "Fetch.enable"),
      "iframe interception",
    );
  });

  afterEach(async () => {
    await handle?.detach();
    await stub?.close();
    jest.useRealTimers();
  });

  async function post(
    id: string,
    body: string | undefined,
    url = ACS + PATH,
    headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    extra: Record<string, unknown> = {},
    method = "POST",
    sessionId = "iframe-session",
  ) {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId,
      params: {
        requestId: id,
        networkId: "network-" + id,
        request: {
          url,
          method,
          headers,
          ...(body === undefined ? { hasPostData: true } : { postData: body }),
          ...extra,
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) =>
            ["Fetch.continueRequest", "Fetch.failRequest"].includes(c.method) &&
            c.params.requestId === id,
        ),
      "request settlement",
    );
  }

  function correlatedForm(field: string, end: boolean, id: string) {
    if (field === "MD") {
      return new URLSearchParams({
        [end ? "PaRes" : "PaReq"]: SENTINEL,
        MD: id,
      }).toString();
    }
    return new URLSearchParams({
      [end ? "cres" : "creq"]: Buffer.from(
        JSON.stringify({ [field]: id }),
      ).toString("base64url"),
    }).toString();
  }

  async function attachPage(page: string) {
    for (const [sessionId, type, parent] of [
      [page, "page", undefined],
      [`${page}-frame`, "iframe", page],
    ]) {
      stub.emit({
        method: "Target.attachedToTarget",
        ...(parent ? { sessionId: parent } : {}),
        params: {
          sessionId,
          targetInfo: { targetId: `${sessionId}-target`, type, url: MERCHANT },
          waitingForDebugger: false,
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) => c.method === "Fetch.enable" && c.sessionId === sessionId,
          ),
        "page/frame interception",
      );
    }
  }

  async function pagePost(page: string, id: string, field: string) {
    await post(
      id,
      `${field}=${SENTINEL}`,
      field === "cres" ? MERCHANT + PATH : ACS + PATH,
      {},
      {},
      "POST",
      `${page}-frame`,
    );
  }

  test.each(["before-reply", "after-reply"] as const)(
    "recovered iframe completes in its owning tab with announcement %s",
    async (announcement) => {
      await handle.detach();
      await stub.close();
      let announced = false;
      const announce = () => {
        announced = true;
        stub.emit({
          method: "Target.attachedToTarget",
          params: {
            sessionId: "A-frame",
            targetInfo: { targetId: "payment-frame", type: "iframe", url: ACS },
            waitingForDebugger: false,
          },
        });
      };
      stub = await startCdpStub((command) => {
        if (command.method === "Target.getTargets") {
          for (const page of ["A", "B"]) {
            stub.emit({
              method: "Target.attachedToTarget",
              params: {
                sessionId: page,
                targetInfo: {
                  targetId: `${page}-target`,
                  type: "page",
                  url: MERCHANT,
                },
                waitingForDebugger: false,
              },
            });
          }
          return {
            targetInfos: [
              { targetId: "payment-frame", type: "iframe", url: ACS },
            ],
          };
        }
        if (command.method === "Page.getFrameTree") {
          return {
            frameTree: {
              frame: { id: `${command.sessionId}-root` },
              childFrames:
                command.sessionId === "A"
                  ? [{ frame: { id: "payment-frame" } }]
                  : [],
            },
          };
        }
        if (command.method === "Target.attachToTarget") {
          if (announcement === "before-reply") announce();
          return { sessionId: "A-frame" };
        }
        if (
          command.method === "Target.setAutoAttach" &&
          command.sessionId === "A-frame" &&
          announcement === "after-reply" &&
          !announced
        ) {
          announce();
        }
        if (command.method === "Target.detachFromTarget") {
          stub.emit({
            method: "Target.detachedFromTarget",
            params: { sessionId: command.params.sessionId },
          });
        }
      });
      handle = await attachInterceptor(stub.url, {
        relay: { relay },
        placeholder: {
          number: "4242424242424242",
          injectionRef: "inj_challenge",
        },
        logger: { warn },
        challengeTimeoutMs: 180,
      });
      handle.on((event) => events.push(event));
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await post("B-start", `creq=${SENTINEL}`, ACS, {}, {}, "POST", "B");
      await waitFor(() => events.length === 1, "B challenge");
      jest.advanceTimersByTime(60);
      await pagePost("A", "A-start", "creq");
      await post("A-end", `cres=${SENTINEL}`, MERCHANT, {}, {}, "POST", "A");
      await waitFor(() => events.length >= 2, "A challenge delivery");
      await pause(20);
      jest.advanceTimersByTime(120);
      await waitFor(() => events.length >= 3, "B original deadline");
      jest.advanceTimersByTime(60);
      await pause(20);
      expect(events).toEqual([
        { type: "challenge", origin: ACS, pageId: "B-target" },
        { type: "challenge", origin: ACS, pageId: "A-target" },
        { type: "challenge_ended", origin: MERCHANT, pageId: "A-target" },
        { type: "challenge_timeout", origin: ACS, pageId: "B-target" },
      ]);
      jest.advanceTimersByTime(180);
      await pause(20);
      expect(events).toHaveLength(4);
      expect(relay).not.toHaveBeenCalled();
    },
  );

  test("two pages keep interleaved challenge lifecycles independent", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await attachPage("A");
    await attachPage("B");
    await pagePost("A", "A-start", "creq");
    await pagePost("B", "B-start", "creq");
    await pagePost("B", "B-end", "cres");
    await waitFor(
      () => events.length === 3,
      "both challenges and B completion",
    );
    await waitFor(() => events.length >= 3, "lifecycle delivery");
    expect(events).toEqual([
      { type: "challenge", origin: ACS, pageId: "A-target" },
      { type: "challenge", origin: ACS, pageId: "B-target" },
      { type: "challenge_ended", origin: MERCHANT, pageId: "B-target" },
    ]);
    await pagePost("A", "A-duplicate", "creq");
    await pagePost("A", "A-end", "cres");
    await waitFor(() => events.length === 4, "A completion");
    expect(events[3]).toEqual({
      type: "challenge_ended",
      origin: MERCHANT,
      pageId: "A-target",
    });
    jest.advanceTimersByTime(240);
    await pause(20);
    expect(events).toHaveLength(4);
    expect(relay).not.toHaveBeenCalled();
  });

  test("ending B leaves A's original deadline running", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await attachPage("A");
    await attachPage("B");
    await pagePost("A", "A-start", "creq");
    jest.advanceTimersByTime(100);
    await pagePost("B", "B-start", "creq");
    await pagePost("B", "B-end", "cres");
    await waitFor(() => events.length === 3, "B completion");
    jest.advanceTimersByTime(80);
    await waitFor(() => events.length === 4, "A deadline");
    expect(events[3]).toEqual({
      type: "challenge_timeout",
      origin: ACS,
      pageId: "A-target",
    });
    await pagePost("A", "A-late-end", "cres");
    jest.advanceTimersByTime(180);
    await pause(20);
    expect(events).toHaveLength(4);
  });

  test("one FIFO holds B's lifecycle behind A's pending acknowledgement", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await attachPage("A");
    await attachPage("B");
    const held = holdContinuation("A-start");
    try {
      await pagePost("A", "A-start", "creq");
      await pagePost("B", "B-start", "creq");
      await pagePost("B", "B-end", "cres");
      expect(events).toEqual([]);
      held.acknowledge();
      await waitFor(() => events.length === 3, "ordered page lifecycles");
      expect(events).toEqual([
        { type: "challenge", origin: ACS, pageId: "A-target" },
        { type: "challenge", origin: ACS, pageId: "B-target" },
        { type: "challenge_ended", origin: MERCHANT, pageId: "B-target" },
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("failed older end cannot cancel a newer challenge's deadline", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "first challenge delivery");
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      jest.advanceTimersByTime(100);
      await post("next", `creq=${SENTINEL}`);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () => events.length === 2,
        "new challenge after failed end",
      );
      jest.advanceTimersByTime(80);
      await waitFor(() => events.length === 3, "old challenge timeout");
      jest.advanceTimersByTime(100);
      await waitFor(() => events.length === 4, "new challenge timeout");
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge",
        "challenge_timeout",
        "challenge_timeout",
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("page ownership survives frame detachment before body resolution", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await attachPage("A");
    await attachPage("B");
    const held = holdBody("start");
    const start = post(
      "start",
      undefined,
      ACS + PATH,
      {},
      {},
      "POST",
      "A-frame",
    );
    try {
      await held.requested();
      stub.emit({
        method: "Target.detachedFromTarget",
        params: { sessionId: "A-frame" },
      });
      held.release(`creq=${SENTINEL}`);
      await start;
      await waitFor(() => events.length === 1, "captured page owner");
      expect(events[0]).toEqual({
        type: "challenge",
        origin: ACS,
        pageId: "A-target",
      });
    } finally {
      held.release("");
      await start;
    }
  });

  test("challenge deadlines are unreferenced", async () => {
    const timerSpy = jest.spyOn(global, "setTimeout");
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start delivery");
      const index = timerSpy.mock.calls.findIndex((call) => call[1] === 180);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(timerSpy.mock.results[index].value.hasRef()).toBe(false);
    } finally {
      timerSpy.mockRestore();
    }
  });

  test("CDP close clears open and unresolved deadlines without more lifecycle events", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 1, "start delivery");
    bodyReply = () => NO_REPLY;
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "iframe-session",
      params: {
        requestId: "unresolved",
        networkId: "network-unresolved",
        request: {
          url: ACS + PATH,
          method: "POST",
          headers: {},
          hasPostData: true,
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some((c) => c.method === "Network.getRequestPostData"),
      "unresolved body",
    );
    await stub.close();
    await waitFor(() => jest.getTimerCount() === 0, "CDP close timer cleanup");
    jest.advanceTimersByTime(600_000);
    await pause(20);
    expect(events.filter((event) => "origin" in event)).toEqual([
      { type: "challenge", origin: ACS },
    ]);
  });

  test("CDP close clears an ending challenge's retained deadline and pending delivery", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start delivery");
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      await stub.close();
      await waitFor(
        () => jest.getTimerCount() === 0,
        "ending deadline cleanup",
      );
      held.acknowledge();
      jest.advanceTimersByTime(600_000);
      await pause(20);
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    } finally {
      held.acknowledge();
    }
  });

  test.each([
    ["creq", "cres"],
    ["PaReq", "PaRes"],
    ["CrEq", "CrEs"],
  ])("%s from an iframe starts handoff; %s ends it", async (start, end) => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `${start}=${SENTINEL}`);
    await post("end", `${end}=${SENTINEL}`, MERCHANT + PATH);
    await waitFor(() => events.length >= 2, "lifecycle delivery");
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_ended", origin: MERCHANT },
    ]);
    expect(
      stub.commands.filter((c) => c.method === "Fetch.continueRequest"),
    ).toEqual([
      {
        method: "Fetch.continueRequest",
        sessionId: "iframe-session",
        params: { requestId: "start" },
      },
      {
        method: "Fetch.continueRequest",
        sessionId: "iframe-session",
        params: { requestId: "end" },
      },
    ]);
    expect(relay).not.toHaveBeenCalled();
    const output = JSON.stringify({ events, logs: warn.mock.calls });
    for (const secret of [
      SENTINEL,
      "PRIVATE_CHALLENGE_PATH",
      "PRIVATE_QUERY",
    ]) {
      expect(output).not.toContain(secret);
    }
  });

  test.each([
    ["creq", "cres"],
    ["PaReq", "PaRes"],
  ])("%s plus %s ends an open challenge", async (start, end) => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `${start}=${SENTINEL}`);
    await post(
      "end",
      `${start}=${SENTINEL}&${end}=${SENTINEL}`,
      MERCHANT + PATH,
    );
    await waitFor(() => events.length >= 2, "lifecycle delivery");
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_ended", origin: MERCHANT },
    ]);
    jest.advanceTimersByTime(240);
    await pause(20);
    expect(events).toHaveLength(2);
  });

  test.each([
    ["creq", "cres"],
    ["PaReq", "PaRes"],
  ])("%s plus %s while idle opens nothing", async (start, end) => {
    await post("mixed", `${start}=${SENTINEL}&${end}=${SENTINEL}`);
    await pause(240);
    expect(events).toEqual([]);
  });

  test("detach inside the challenge listener preserves ACS continuation", async () => {
    let detached: Promise<void> | undefined;
    handle.on((event) => {
      if (event.type === "challenge") detached = handle.detach();
    });
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => detached !== undefined, "challenge listener");
    await detached;
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    expect(
      stub.commands.filter((c) =>
        ["Fetch.continueRequest", "Fetch.failRequest"].includes(c.method),
      ),
    ).toEqual([
      {
        method: "Fetch.continueRequest",
        sessionId: "iframe-session",
        params: { requestId: "start" },
      },
    ]);
    expect(relay).not.toHaveBeenCalled();
  });

  test("challenge waits for continuation acknowledgement", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    let acknowledge!: () => void;
    const pending = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    continueReply = () => pending;
    try {
      await post("start", `creq=${SENTINEL}`);
      expect(events).toEqual([]);
      acknowledge();
      await waitFor(
        () => events.length === 1,
        "challenge after acknowledgement",
      );
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    } finally {
      acknowledge();
    }
  });

  test("failed continuation emits no challenge and preserves fallback failure", async () => {
    continueReply = () => {
      throw new Error("continuation refused");
    };
    await post("start", `creq=${SENTINEL}`);
    await waitFor(
      () => stub.commands.some((c) => c.method === "Fetch.failRequest"),
      "fallback failure",
    );
    expect(events).toEqual([]);
    expect(relay).not.toHaveBeenCalled();
  });

  function holdContinuation(id: string) {
    let acknowledge!: () => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((resolve, fail) => {
      acknowledge = resolve;
      reject = fail;
    });
    continueReply = (command) =>
      command.params.requestId === id ? pending : undefined;
    return { acknowledge, reject };
  }

  function holdBody(id: string) {
    let release!: (body: string) => void;
    const pending = new Promise<{ postData: string }>((resolve) => {
      release = (postData) => resolve({ postData });
    });
    bodyReply = (command) =>
      command.params.requestId === `network-${id}`
        ? pending
        : { postData: fetchedBody };
    const requested = () =>
      waitFor(
        () =>
          stub.commands.some(
            (command) =>
              command.method === "Network.getRequestPostData" &&
              command.params.requestId === `network-${id}`,
          ),
        "held body request",
      );
    return { release, requested };
  }

  test("queued handoff cannot detach an unrelated request before its continuation", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("analytics");
    const analytics = post("analytics", undefined);
    let detached: Promise<void> | undefined;
    handle.on((event) => {
      if (event.type === "challenge") detached = handle.detach();
    });
    try {
      await held.requested();
      await post("start", `creq=${SENTINEL}`);
      expect(events).toEqual([]);
      held.release("event=synthetic");
      await analytics;
      await waitFor(() => detached !== undefined, "queued handoff");
      await detached;
      expect(
        stub.commands
          .filter((c) => c.method.startsWith("Fetch.") && c.params.requestId)
          .map((c) => [c.method, c.params.requestId]),
      ).toEqual([
        ["Fetch.continueRequest", "start"],
        ["Fetch.continueRequest", "analytics"],
      ]);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      expect(relay).not.toHaveBeenCalled();
    } finally {
      held.release("");
      await analytics;
    }
  });

  test("queued handoff waits through another request's asynchronous decision", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("payment");
    let releaseOrigin!: () => void;
    evaluateReply = () =>
      new Promise<void>((resolve) => {
        releaseOrigin = resolve;
      });
    const payment = post("payment", undefined);
    let detached: Promise<void> | undefined;
    handle.on((event) => {
      if (event.type === "challenge") detached = handle.detach();
    });
    try {
      await held.requested();
      await post("start", `creq=${SENTINEL}`);
      held.release("card=4242424242424242");
      await waitFor(() => releaseOrigin !== undefined, "page origin decision");
      jest.advanceTimersByTime(180);
      await pause(20);
      expect(events.filter((e) => "origin" in e)).toEqual([]);
      expect(detached).toBeUndefined();
      releaseOrigin();
      await payment;
      await waitFor(
        () => detached !== undefined,
        "handoff after decision failure",
      );
      await detached;
      expect(
        stub.commands
          .filter((c) => c.method === "Fetch.failRequest")
          .map((c) => c.params.requestId),
      ).toEqual(["payment"]);
      expect(events).toContainEqual({
        type: "failed",
        url: ACS,
        reason: "page_origin",
      });
      expect(relay).not.toHaveBeenCalled();
    } finally {
      releaseOrigin?.();
      held.release("");
      await payment;
    }
  });

  test.each<[string, Record<string, string>]>([
    ["POST", { "content-type": "application/json" }],
    ["POST", { "Content-Type": "Application/JSON; charset=UTF-8" }],
    ["POST", { "content-type": "multipart/form-data; boundary=synthetic" }],
    ["POST", { "content-type": "text/plain" }],
    ["GET", {}],
    ["HEAD", {}],
  ])(
    "held non-candidate %s %j cannot delay handoff or its receipt deadline",
    async (method, headers) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      const held = holdBody("noise");
      const noise = post("noise", undefined, ACS + PATH, headers, {}, method);
      try {
        await held.requested();
        await post("start", `creq=${SENTINEL}`);
        await pause(20);
        await waitFor(() => events.length >= 1, "lifecycle delivery");
        expect(events).toEqual([{ type: "challenge", origin: ACS }]);
        jest.advanceTimersByTime(179);
        await pause(20);
        await waitFor(() => events.length >= 1, "lifecycle delivery");
        expect(events).toEqual([{ type: "challenge", origin: ACS }]);
        jest.advanceTimersByTime(1);
        await waitFor(
          () => events.length === 2,
          "receipt deadline before unrelated body",
        );
        await waitFor(() => events.length >= 2, "lifecycle delivery");
        expect(events).toEqual([
          { type: "challenge", origin: ACS },
          { type: "challenge_timeout", origin: ACS },
        ]);
        expect(stub.commands.some((c) => c.params.requestId === "noise")).toBe(
          false,
        );
        held.release("event=synthetic");
        await noise;
        expect(events).toHaveLength(2);
        expect(relay).not.toHaveBeenCalled();
      } finally {
        held.release("");
        await noise;
      }
    },
  );

  test("never-answering JSON body cannot delay handoff or timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    bodyReply = () => NO_REPLY;
    const noise = post("noise", undefined, ACS + PATH, {
      "content-type": "application/json",
    });
    await waitFor(
      () =>
        stub.commands.some((c) => c.method === "Network.getRequestPostData"),
      "JSON body request",
    );
    await post("start", `creq=${SENTINEL}`);
    await pause(20);
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    jest.advanceTimersByTime(180);
    await waitFor(
      () => events.length === 2,
      "timeout while JSON never answers",
    );
    await waitFor(() => events.length >= 2, "lifecycle delivery");
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_timeout", origin: ACS },
    ]);
    jest.advanceTimersByTime(15_000);
    await noise;
    await waitFor(
      () =>
        events.some(
          (e) =>
            e.type === "failed" &&
            e.url === ACS &&
            e.reason === "unreadable_body",
        ),
      "unreadable body failure event",
    );
    expect(events).toContainEqual({
      type: "failed",
      url: ACS,
      reason: "unreadable_body",
    });
    expect(relay).not.toHaveBeenCalled();
  });

  test("never-answering urlencoded body bounds observation blocking at the 15s CDP timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    bodyReply = () => NO_REPLY;
    const noise = post("noise", undefined);
    await waitFor(
      () =>
        stub.commands.some((c) => c.method === "Network.getRequestPostData"),
      "form body request",
    );
    await post("start", `creq=${SENTINEL}`);
    jest.advanceTimersByTime(14_999);
    await pause(20);
    expect(events).toEqual([]);
    jest.advanceTimersByTime(1);
    await noise;
    await waitFor(
      () => events.filter((e) => "origin" in e).length === 2,
      "handoff after bounded body failure",
    );
    expect(events.filter((e) => "origin" in e)).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_timeout", origin: ACS },
    ]);
    await waitFor(
      () =>
        events.some(
          (e) =>
            e.type === "failed" &&
            e.url === ACS &&
            e.reason === "unreadable_body",
        ),
      "unreadable body failure event",
    );
    expect(events).toContainEqual({
      type: "failed",
      url: ACS,
      reason: "unreadable_body",
    });
    expect(relay).not.toHaveBeenCalled();
  });

  test("duplicate body resolved after end cannot reopen the completed challenge", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    const held = holdBody("duplicate");
    const duplicate = post("duplicate", undefined);
    try {
      await held.requested();
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      held.release(`creq=${SENTINEL}`);
      await duplicate;
      await waitFor(() => events.length >= 2, "ordered end");
      jest.advanceTimersByTime(240);
      await waitFor(() => events.length >= 2, "lifecycle delivery");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
    } finally {
      held.release("");
      await duplicate;
    }
  });

  test("end body resolved after deadline wins when received before timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 1, "start before clock advance");
    jest.advanceTimersByTime(100);
    const held = holdBody("end");
    const end = post("end", undefined, MERCHANT + PATH);
    try {
      await held.requested();
      jest.advanceTimersByTime(140);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      held.release(`cres=${SENTINEL}`);
      await end;
      await waitFor(() => events.length >= 2, "ordered end");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
    } finally {
      held.release("");
      await end;
    }
  });

  test("failed start after timeout drops both its handoff and queued timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      jest.advanceTimersByTime(180);
      expect(events).toEqual([]);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () => stub.commands.some((c) => c.method === "Fetch.failRequest"),
        "fallback failure",
      );
      await pause(20);
      expect(events).toEqual([]);
      expect(relay).not.toHaveBeenCalled();
      await post("next", `creq=${SENTINEL}`);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    } finally {
      held.acknowledge();
    }
  });

  test("start body overtaken by an acknowledged end preserves receipt order", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("start");
    const start = post("start", undefined);
    try {
      await held.requested();
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      expect(events).toEqual([]);
      held.release(`creq=${SENTINEL}`);
      await start;
      await waitFor(() => events.length >= 2, "ordered lifecycle");
      jest.advanceTimersByTime(240);
      await waitFor(() => events.length >= 2, "lifecycle delivery");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
    } finally {
      held.release("");
      await start;
    }
  });

  test("held earlier body never delays a later request continuation", async () => {
    const held = holdBody("start");
    const start = post("start", undefined);
    try {
      await held.requested();
      await post("independent", "note=ordinary");
      expect(
        stub.commands
          .filter((c) => c.method === "Fetch.continueRequest")
          .map((c) => c.params.requestId),
      ).toEqual(["independent"]);
      expect(relay).not.toHaveBeenCalled();
    } finally {
      held.release(`creq=${SENTINEL}`);
      await start;
    }
  });

  test("start deadline includes time spent waiting for its body", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("start");
    const start = post("start", undefined);
    try {
      await held.requested();
      jest.advanceTimersByTime(100);
      held.release(`creq=${SENTINEL}`);
      await start;
      await waitFor(() => events.length === 1, "acknowledged start");
      jest.advanceTimersByTime(80);
      await waitFor(() => events.length === 2, "scheduled timeout");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_timeout", origin: ACS },
      ]);
    } finally {
      held.release("");
      await start;
    }
  });

  test("end received after held start deadline cannot overtake its timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("start");
    const start = post("start", undefined);
    try {
      await held.requested();
      jest.advanceTimersByTime(180);
      await post("late-end", `cres=${SENTINEL}`, MERCHANT + PATH);
      expect(events).toEqual([]);
      held.release(`creq=${SENTINEL}`);
      await start;
      await waitFor(() => events.length >= 2, "receipt deadline timeout");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_timeout", origin: ACS },
      ]);
    } finally {
      held.release("");
      await start;
    }
  });

  test.each([false, true])(
    "end body crossing both provisional deadlines has one terminal event, continued = %s",
    async (continued) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start delivery");
      jest.advanceTimersByTime(100);
      const body = holdBody("end");
      const ack = holdContinuation("end");
      const end = post("end", undefined, MERCHANT + PATH);
      try {
        await body.requested();
        jest.advanceTimersByTime(280);
        body.release(`cres=${SENTINEL}`);
        await end;
        if (continued) ack.acknowledge();
        else ack.reject(new Error("continuation refused"));
        await waitFor(() => events.length === 2, "one terminal outcome");
        jest.advanceTimersByTime(600_000);
        await pause(20);
        expect(events).toEqual([
          { type: "challenge", origin: ACS },
          continued
            ? { type: "challenge_ended", origin: MERCHANT }
            : { type: "challenge_timeout", origin: ACS },
        ]);
      } finally {
        body.release("");
        ack.acknowledge();
        await end;
      }
    },
  );

  test("body reads finishing after detach cannot deliver lifecycle events", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdBody("start");
    const start = post("start", undefined);
    try {
      await held.requested();
      await handle.detach();
      held.release(`creq=${SENTINEL}`);
      await start;
      await pause(20);
      jest.advanceTimersByTime(240);
      await pause(20);
      expect(events.filter((event) => "origin" in event)).toEqual([]);
      expect(relay).not.toHaveBeenCalled();
    } finally {
      held.release("");
      await start;
    }
  });

  test("pending duplicate cannot reopen a challenge completed before its acknowledgement", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("duplicate");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("duplicate", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      await waitFor(() => events.length >= 2, "lifecycle delivery");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
      held.acknowledge();
      await pause(20);
      jest.advanceTimersByTime(240);
      await pause(20);
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_ended",
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("end received before the deadline cancels timeout before its acknowledgement", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start before clock advance");
      jest.advanceTimersByTime(100);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      jest.advanceTimersByTime(140);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      held.acknowledge();
      await waitFor(() => events.length === 2, "acknowledged end");
      expect(events[1]).toEqual({ type: "challenge_ended", origin: MERCHANT });
    } finally {
      held.acknowledge();
    }
  });

  test("end acknowledged before start waits and preserves the received lifecycle", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      jest.advanceTimersByTime(240);
      expect(events).toEqual([]);
      held.acknowledge();
      await waitFor(() => events.length === 2, "received lifecycle");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("FIFO delivery holds a later lifecycle behind an earlier pending end", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      await post("next", `PaReq=${SENTINEL}`);
      await post("next-end", `PaRes=${SENTINEL}`, MERCHANT + PATH);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      held.acknowledge();
      await waitFor(() => events.length === 4, "FIFO lifecycle delivery");
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("timeout starts at receipt and queues behind the pending start", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      jest.advanceTimersByTime(180);
      expect(events).toEqual([]);
      held.acknowledge();
      await waitFor(
        () => events.length === 2,
        "acknowledged start and timeout",
      );
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_timeout", origin: ACS },
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test("failed start clears its timer and permits a new challenge", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () => stub.commands.some((c) => c.method === "Fetch.failRequest"),
        "fallback failure",
      );
      await pause(20);
      jest.advanceTimersByTime(180);
      expect(events).toEqual([]);
      await post("next", `creq=${SENTINEL}`);
      await waitFor(() => events.length >= 1, "lifecycle delivery");
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    } finally {
      held.acknowledge();
    }
  });

  test("failed older start preserves a newer challenge and releases FIFO delivery", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      await post("next", `creq=${SENTINEL}`);
      held.reject(new Error("continuation refused"));
      await waitFor(() => events.length >= 2, "delivery after failed start");
      jest.advanceTimersByTime(180);
      await waitFor(() => events.length === 3, "newer challenge timeout");
      expect(events).toEqual([
        { type: "challenge_ended", origin: MERCHANT },
        { type: "challenge", origin: ACS },
        { type: "challenge_timeout", origin: ACS },
      ]);
    } finally {
      held.acknowledge();
    }
  });

  test.each([false, true])(
    "failed end retains exactly one timeout, failure after deadline = %s",
    async (afterDeadline) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      const held = holdContinuation("end");
      try {
        await post("start", `creq=${SENTINEL}`);
        await waitFor(() => events.length === 1, "start delivery");
        await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
        if (afterDeadline) jest.advanceTimersByTime(180);
        held.reject(new Error("continuation refused"));
        await waitFor(
          () => stub.commands.some((c) => c.method === "Fetch.failRequest"),
          "fallback failure",
        );
        await pause(20);
        if (!afterDeadline) jest.advanceTimersByTime(180);
        await waitFor(() => events.length === 2, "failed end timeout");
        await post("late-end", `cres=${SENTINEL}`, MERCHANT + PATH);
        jest.advanceTimersByTime(600_000);
        await pause(20);
        await waitFor(() => events.length >= 2, "lifecycle delivery");
        expect(events).toEqual([
          { type: "challenge", origin: ACS },
          { type: "challenge_timeout", origin: ACS },
        ]);
      } finally {
        held.acknowledge();
      }
    },
  );

  test("detach clears pending deliveries even when their acknowledgements arrive later", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("start");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      const detached = handle.detach();
      held.acknowledge();
      await detached;
      jest.advanceTimersByTime(240);
      expect(events).toEqual([]);
      expect(stub.commands.some((c) => c.method === "Fetch.failRequest")).toBe(
        false,
      );
    } finally {
      held.acknowledge();
    }
  });

  test("lifecycle events follow their continue command", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const ordering: boolean[] = [];
    handle.on((event) => {
      const id = event.type === "challenge" ? "start" : "end";
      ordering.push(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" && c.params.requestId === id,
        ),
      );
    });
    await post("start", `creq=${SENTINEL}`);
    await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
    await waitFor(() => ordering.length === 2, "lifecycle events");
    expect(ordering).toEqual([true, true]);
  });

  test("duplicate starts neither emit nor reset the deadline; late response is ignored", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 1, "start before clock advance");
    jest.advanceTimersByTime(100);
    await post("duplicate", `PaReq=${SENTINEL}`);
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    jest.advanceTimersByTime(80);
    await waitFor(() => events.length === 2, "scheduled timeout");
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_timeout", origin: ACS },
    ]);
    await post("late", `cres=${SENTINEL}`, MERCHANT + PATH);
    await pause(20);
    expect(events).toHaveLength(2);
  });

  test.each(["threeDSServerTransID", "acsTransID", "MD"])(
    "late response for timed-out A cannot end B on the same page: %s",
    async (field) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await attachPage("P");
      const send = (id: string, end: boolean, challenge: string) =>
        post(
          id,
          correlatedForm(field, end, challenge),
          (end ? MERCHANT : ACS) + PATH,
          {},
          {},
          "POST",
          "P-frame",
        );
      await send("start-A", false, "A");
      await waitFor(() => events.length === 1, "A start");
      jest.advanceTimersByTime(180);
      await waitFor(() => events.length === 2, "A timeout");
      expect(events[1]).toEqual({
        type: "challenge_timeout",
        origin: ACS,
        pageId: "P-target",
      });
      await send("start-B", false, "B");
      await waitFor(() => events.length === 3, "B start");
      await send("late-A", true, "A");
      await pause(20);
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_timeout",
        "challenge",
      ]);
      await send("end-B", true, "B");
      await waitFor(() => events.length === 4, "B end");
      expect(events[3]).toEqual({
        type: "challenge_ended",
        origin: MERCHANT,
        pageId: "P-target",
      });
      jest.advanceTimersByTime(240);
      await pause(20);
      expect(events).toHaveLength(4);
    },
  );

  test.each(["threeDSServerTransID", "acsTransID", "MD"])(
    "response without identity retains identified challenge until timeout: %s",
    async (field) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await post("start", correlatedForm(field, false, "A"));
      await waitFor(() => events.length === 1, "identified start");
      await post(
        "unidentified-end",
        `${field === "MD" ? "PaRes" : "cres"}=${SENTINEL}`,
        MERCHANT + PATH,
      );
      await pause(20);
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      jest.advanceTimersByTime(180);
      await waitFor(() => events.length === 2, "original deadline");
      expect(events[1]).toEqual({ type: "challenge_timeout", origin: ACS });
    },
  );

  test.each([
    [{ threeDSServerTransID: "server" }, true],
    [{ acsTransID: "acs" }, true],
    [{ threeDSServerTransID: "server", acsTransID: "acs" }, true],
    [{ threeDSServerTransID: "server", acsTransID: "other" }, false],
    [{ threeDSServerTransID: "other", acsTransID: "acs" }, false],
    [{ unrelated: "server" }, false],
    [{ threeDSServerTransID: 123 }, false],
  ])("3DS2 response %j ends challenge = %s", async (response, matches) => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const form = (field: string, payload: unknown) =>
      new URLSearchParams({
        [field]: Buffer.from(JSON.stringify(payload)).toString("base64url"),
      }).toString();
    await post(
      "start",
      form("creq", { threeDSServerTransID: "server", acsTransID: "acs" }),
    );
    await waitFor(() => events.length === 1, "identified start");
    await post("end", form("cres", response), MERCHANT + PATH);
    await pause(20);
    expect(events).toHaveLength(matches ? 2 : 1);
    jest.advanceTimersByTime(180);
    await waitFor(() => events.length === 2, "terminal event");
    expect(events[1]).toEqual({
      type: matches ? "challenge_ended" : "challenge_timeout",
      origin: matches ? MERCHANT : ACS,
    });
    expect(JSON.stringify({ events, logs: warn.mock.calls })).not.toMatch(
      /server|acsTransID|threeDSServerTransID/,
    );
  });

  test("detach clears the timer", async () => {
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 1, "start before detach");
    await handle.detach();
    await pause(240);
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
  });

  test("response clears the timer and a later challenge can open", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
    await waitFor(() => events.length === 2, "completed lifecycle delivery");
    jest.advanceTimersByTime(240);
    await pause(20);
    expect(events).toHaveLength(2);
    await post("next", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 3, "next challenge delivery");
    expect(events[2]).toEqual({ type: "challenge", origin: ACS });
  });

  test("a response while idle emits nothing", async () => {
    await post("missed", `cres=${SENTINEL}`, MERCHANT + PATH);
    await pause(20);
    expect(events).toEqual([]);
  });

  test.each([
    ["note=creq", {}],
    ["nested%5Bcreq%5D=value", {}],
    ['{"creq":"value"}', { "content-type": "application/json" }],
    ['{"note":"value&creq=hidden"}', {}],
    ['"note&creq=hidden"', {}],
    ["creq=value", { "content-type": "text/plain" }],
  ])("ignores non-protocol body %s", async (body, headers) => {
    await post("miss", body, ACS + PATH, headers);
    await pause(20);
    expect(events).toEqual([]);
    expect(relay).not.toHaveBeenCalled();
  });

  test("a GET with protocol-looking data emits nothing", async () => {
    await post("get", `creq=${SENTINEL}`, ACS + PATH, {}, {}, "GET");
    await pause(20);
    expect(events).toEqual([]);
  });

  test("accepts urlencoded forms without content-type and encoded field names", async () => {
    await post("start", `c%72eq=${SENTINEL}`, ACS + PATH, {});
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
  });

  test("reuses Network.getRequestPostData once", async () => {
    fetchedBody = `creq=${SENTINEL}`;
    await post("fetched", undefined);
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    expect(
      stub.commands.filter((c) => c.method === "Network.getRequestPostData"),
    ).toEqual([
      {
        method: "Network.getRequestPostData",
        sessionId: "iframe-session",
        params: { requestId: "network-fetched" },
      },
    ]);
    expect(relay).not.toHaveBeenCalled();
  });

  test("observes postDataEntries without a second body read", async () => {
    await post(
      "entries",
      "",
      ACS + PATH,
      {},
      {
        postDataEntries: [
          { bytes: Buffer.from(`creq=${SENTINEL}`).toString("base64") },
        ],
      },
    );
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    expect(
      stub.commands.some((c) => c.method === "Network.getRequestPostData"),
    ).toBe(false);
    expect(relay).not.toHaveBeenCalled();
  });

  test("unreadable bodies emit no challenge and preserve existing failure behavior", async () => {
    bodyError = true;
    await post("unreadable", undefined);
    await waitFor(() => events.length >= 1, "lifecycle delivery");
    expect(events).toEqual([
      { type: "failed", url: ACS, reason: "unreadable_body" },
    ]);
    expect(relay).not.toHaveBeenCalled();
    expect(JSON.stringify({ events, logs: warn.mock.calls })).not.toContain(
      SENTINEL,
    );
  });
});
