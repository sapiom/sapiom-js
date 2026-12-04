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
  ) {
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "iframe-session",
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

  test.each([
    ["creq", "cres"],
    ["PaReq", "PaRes"],
    ["CrEq", "CrEs"],
  ])("%s from an iframe starts handoff; %s ends it", async (start, end) => {
    await post("start", `${start}=${SENTINEL}`);
    await post("end", `${end}=${SENTINEL}`, MERCHANT + PATH);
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
    await post("start", `${start}=${SENTINEL}`);
    await post(
      "end",
      `${start}=${SENTINEL}&${end}=${SENTINEL}`,
      MERCHANT + PATH,
    );
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_ended", origin: MERCHANT },
    ]);
    await pause(240);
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
        expect(events).toEqual([{ type: "challenge", origin: ACS }]);
        jest.advanceTimersByTime(179);
        await pause(20);
        expect(events).toEqual([{ type: "challenge", origin: ACS }]);
        jest.advanceTimersByTime(1);
        await waitFor(
          () => events.length === 2,
          "receipt deadline before unrelated body",
        );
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
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    jest.advanceTimersByTime(180);
    await waitFor(
      () => events.length === 2,
      "timeout while JSON never answers",
    );
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_timeout", origin: ACS },
    ]);
    jest.advanceTimersByTime(15_000);
    await noise;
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
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      held.release(`creq=${SENTINEL}`);
      await duplicate;
      await waitFor(() => events.length >= 2, "ordered end");
      jest.advanceTimersByTime(240);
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
    jest.advanceTimersByTime(100);
    const held = holdBody("end");
    const end = post("end", undefined, MERCHANT + PATH);
    try {
      await held.requested();
      jest.advanceTimersByTime(140);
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
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge_ended", origin: MERCHANT },
      ]);
      held.acknowledge();
      await pause(20);
      jest.advanceTimersByTime(240);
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
      jest.advanceTimersByTime(100);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      jest.advanceTimersByTime(140);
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
      await waitFor(() => events.length > 0, "acknowledged start");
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

  test("failed end drops its event and leaves the slot idle", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () => stub.commands.some((c) => c.method === "Fetch.failRequest"),
        "fallback failure",
      );
      await pause(20);
      jest.advanceTimersByTime(180);
      expect(events).toEqual([{ type: "challenge", origin: ACS }]);
      await post("next", `creq=${SENTINEL}`);
      expect(events).toEqual([
        { type: "challenge", origin: ACS },
        { type: "challenge", origin: ACS },
      ]);
    } finally {
      held.acknowledge();
    }
  });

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
    jest.advanceTimersByTime(100);
    await post("duplicate", `PaReq=${SENTINEL}`);
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    jest.advanceTimersByTime(80);
    await waitFor(() => events.length === 2, "scheduled timeout");
    expect(events).toEqual([
      { type: "challenge", origin: ACS },
      { type: "challenge_timeout", origin: ACS },
    ]);
    await post("late", `cres=${SENTINEL}`, MERCHANT + PATH);
    expect(events).toHaveLength(2);
  });

  test("detach clears the timer", async () => {
    await post("start", `creq=${SENTINEL}`);
    await handle.detach();
    await pause(240);
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
  });

  test("response clears the timer and a later challenge can open", async () => {
    await post("start", `creq=${SENTINEL}`);
    await post("end", `cres=${SENTINEL}`, MERCHANT + PATH);
    await pause(240);
    expect(events).toHaveLength(2);
    await post("next", `creq=${SENTINEL}`);
    expect(events[2]).toEqual({ type: "challenge", origin: ACS });
  });

  test("a response while idle emits nothing", async () => {
    await post("missed", `cres=${SENTINEL}`, MERCHANT + PATH);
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
    expect(events).toEqual([]);
    expect(relay).not.toHaveBeenCalled();
  });

  test("a GET with protocol-looking data emits nothing", async () => {
    await post("get", `creq=${SENTINEL}`, ACS + PATH, {}, {}, "GET");
    expect(events).toEqual([]);
  });

  test("accepts urlencoded forms without content-type and encoded field names", async () => {
    await post("start", `c%72eq=${SENTINEL}`, ACS + PATH, {});
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
  });

  test("reuses Network.getRequestPostData once", async () => {
    fetchedBody = `creq=${SENTINEL}`;
    await post("fetched", undefined);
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
    expect(events).toEqual([{ type: "challenge", origin: ACS }]);
    expect(
      stub.commands.some((c) => c.method === "Network.getRequestPostData"),
    ).toBe(false);
    expect(relay).not.toHaveBeenCalled();
  });

  test("unreadable bodies emit no challenge and preserve existing failure behavior", async () => {
    bodyError = true;
    await post("unreadable", undefined);
    expect(events).toEqual([
      { type: "failed", url: ACS, reason: "unreadable_body" },
    ]);
    expect(relay).not.toHaveBeenCalled();
    expect(JSON.stringify({ events, logs: warn.mock.calls })).not.toContain(
      SENTINEL,
    );
  });
});
