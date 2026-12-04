import { setTimeout as pause } from "node:timers/promises";
import { startCdpStub, type CdpStub } from "../test/cdp-stub";
import {
  attachInterceptor,
  type InterceptorEvent,
  type InterceptorHandle,
} from "./interceptor";

const SENTINEL = "OPAQUE_CHALLENGE_SENTINEL";
const ACS = "https://acs.example:8443";
const MERCHANT = "https://merchant.example";
const PATH = "/PRIVATE_CHALLENGE_PATH?PRIVATE_QUERY=hidden";
async function waitFor(predicate: () => boolean, label: string) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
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
  let continueReply: (() => unknown) | undefined;

  beforeEach(async () => {
    events = [];
    relay = jest.fn();
    warn = jest.fn();
    bodyError = false;
    continueReply = undefined;
    fetchedBody = undefined;
    stub = await startCdpStub((command) => {
      if (command.method === "Fetch.continueRequest") return continueReply?.();
      if (command.method === "Network.getRequestPostData") {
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
