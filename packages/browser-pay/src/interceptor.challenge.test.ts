import { setTimeout as pause } from "node:timers/promises";
import { runInNewContext as runInVm } from "node:vm";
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
  let challengeTimeoutMs = 180;
  let bodyError: boolean;
  let continueReply: ((command: CdpCommand) => unknown) | undefined;
  let evaluateReply: ((command: CdpCommand) => unknown) | undefined;
  let bodyReply: ((command: CdpCommand) => unknown) | undefined;
  let formReply: ((command: CdpCommand) => unknown) | undefined;
  let challengeWorld: Record<string, unknown> | undefined;
  let entryReply: ((command: CdpCommand) => unknown) | undefined;
  let entryBindings = new Set<string>();
  function runInNewContext(source: string, world: Record<string, unknown>) {
    const target = (world.globalThis ?? world) as Record<string, unknown>;
    challengeWorld = target;
    for (const name of entryBindings)
      target[name] = () =>
        stub.emit({
          method: "Runtime.bindingCalled",
          sessionId: "buyer-frame",
          params: { name, executionContextId: 91, payload: "" },
        });
    world.performance ??= performance;
    world.setTimeout ??= setTimeout;
    world.clearTimeout ??= clearTimeout;
    return runInVm(source, world);
  }

  beforeEach(async () => {
    events = [];
    relay = jest.fn();
    warn = jest.fn();
    bodyError = false;
    continueReply = undefined;
    bodyReply = undefined;
    formReply = undefined;
    evaluateReply = undefined;
    fetchedBody = undefined;
    challengeWorld = undefined;
    entryReply = undefined;
    entryBindings = new Set();
    stub = await startCdpStub((command) => {
      if (
        command.method === "Runtime.addBinding" &&
        String(command.params.name).startsWith("__sapiomChallengeEntryReady_")
      ) {
        entryBindings.add(String(command.params.name));
        return {};
      }
      if (
        command.method === "Runtime.evaluate" &&
        String(command.params.expression).startsWith(
          "globalThis.__sapiomChallengeForm?.entryReady",
        )
      ) {
        if (entryReply) return entryReply(command);
        return {
          result: {
            value: runInVm(String(command.params.expression), {
              globalThis: challengeWorld,
            }),
          },
        };
      }
      if (
        command.method === "Page.createIsolatedWorld" ||
        command.method === "Runtime.callFunctionOn"
      ) {
        return Promise.resolve(formReply?.(command)).then(async (answer) => {
          const value = answer as { result?: { value?: unknown } } | undefined;
          if (value?.result) value.result.value = await value.result.value;
          return answer;
        });
      }
      if (
        command.method === "Runtime.evaluate" &&
        command.params.expression === "performance.now()"
      )
        return { result: { value: performance.now() } };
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
      challengeTimeoutMs,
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

  describe("user-assisted checkout 3DS", () => {
    let rendered: "app" | "code" | "waiting";
    let submitted: string[];

    beforeAll(() => {
      challengeTimeoutMs = 3000;
    });
    afterAll(() => {
      challengeTimeoutMs = 180;
    });

    beforeEach(() => {
      rendered = "code";
      submitted = [];
      formReply = (command) => {
        if (
          command.method === "Page.createIsolatedWorld" &&
          command.params.worldName?.toString().startsWith("sapiom-3ds-")
        ) {
          return { executionContextId: 91 };
        }
        if (command.method === "Runtime.callFunctionOn") {
          const args = command.params.arguments as { value: string }[];
          submitted.push(args[0].value);
          rendered = "waiting";
          return { result: { value: true } };
        }
      };
      evaluateReply = (command) => {
        if (command.params.contextId === 91)
          return { result: { value: rendered } };
      };
    });

    async function open(kind: "app" | "code" = "code", waitForPrompt = true) {
      rendered = kind;
      await attachPage("buyer");
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "buyer-frame",
        params: {
          requestId: "user-start",
          networkId: "network-user-start",
          frameId: "acs-document",
          request: {
            url: ACS + PATH,
            method: "POST",
            postData: `creq=${SENTINEL}`,
            headers: {},
          },
        },
      });
      if (!waitForPrompt) return;
      await waitFor(
        () => events.some((event) => event.type === "challenge_prompt"),
        "user prompt",
      );
    }

    test("receipt expiry refuses code while an earlier form body blocks timeout", async () => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await open();
      const held = holdBody("background");
      const background = post("background", undefined);
      try {
        await held.requested();
        jest.advanceTimersByTime(3000);
        expect(events.some((e) => e.type === "challenge_timeout")).toBe(false);
        expect(
          await handle.submitChallengeCode("buyer-target", "EXPIRED_CALLER"),
        ).toBe(false);
        expect(submitted).toEqual([]);
      } finally {
        held.release("unrelated=background");
      }
      await background;
      await waitFor(
        () => events.some((e) => e.type === "challenge_timeout"),
        "ordered receipt timeout",
      );
      expect(events.map((e) => e.type)).toEqual([
        "challenge",
        "challenge_prompt",
        "challenge_timeout",
      ]);
    });

    test.each(["app", "code"] as const)(
      "receipt expiry suppresses a delayed %s probe while timeout is queued",
      async (kind) => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
        let releaseProbe: ((value: unknown) => void) | undefined;
        evaluateReply = (command) => {
          if (command.params.contextId === 91)
            return new Promise((resolve) => {
              releaseProbe = resolve;
            });
        };
        await open(kind, false);
        await waitFor(() => releaseProbe !== undefined, "held form probe");
        const held = holdBody("background");
        const background = post("background", undefined);
        try {
          await held.requested();
          jest.advanceTimersByTime(3000);
          releaseProbe!({ result: { value: kind } });
          await pause(30);
          expect(events.map((e) => e.type)).toEqual(["challenge"]);
          expect(
            await handle.submitChallengeCode("buyer-target", "EXPIRED_CALLER"),
          ).toBe(false);
          expect(submitted).toEqual([]);
        } finally {
          held.release("unrelated=background");
        }
        await background;
        await waitFor(
          () => events.some((e) => e.type === "challenge_timeout"),
          "ordered receipt timeout",
        );
        expect(events.map((e) => e.type)).toEqual([
          "challenge",
          "challenge_timeout",
        ]);
      },
    );

    test("receipt expiry during submission preflight refuses before entry", async () => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await open();
      const held = holdBody("background");
      let releaseWorld: ((value: unknown) => void) | undefined;
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return new Promise((resolve) => {
            releaseWorld = resolve;
          });
        if (command.method === "Runtime.callFunctionOn") {
          const args = command.params.arguments as { value: string }[];
          submitted.push(args[0].value);
          return { result: { value: true } };
        }
      };
      const background = post("background", undefined);
      try {
        await held.requested();
        const pending = handle.submitChallengeCode(
          "buyer-target",
          "EXPIRED_CALLER",
        );
        await waitFor(
          () => releaseWorld !== undefined,
          "held submit preflight",
        );
        jest.advanceTimersByTime(3000);
        releaseWorld!({ executionContextId: 91 });
        expect(await pending).toBe(false);
        expect(submitted).toEqual([]);
      } finally {
        held.release("unrelated=background");
      }
      await background;
      await waitFor(
        () => events.some((e) => e.type === "challenge_timeout"),
        "ordered receipt timeout",
      );
    });

    test("non-encodable caller argument refuses before entry", async () => {
      await open();
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          String.fromCharCode(0xd800),
        ),
      ).toBe(false);
      expect(submitted).toEqual([]);
    });

    test.each(["app", "code"] as const)(
      "prompts user for %s challenge without relaying ACS request",
      async (kind) => {
        await open(kind);
        expect(events.slice(0, 2)).toEqual([
          { type: "challenge", origin: ACS, pageId: "buyer-target" },
          {
            type: "challenge_prompt",
            kind,
            attempt: 1,
            origin: ACS,
            pageId: "buyer-target",
          },
        ]);
        expect(relay).not.toHaveBeenCalled();
        if (kind === "app") {
          expect(
            await handle.submitChallengeCode("buyer-target", "CALLER_ONLY"),
          ).toBe(false);
          expect(submitted).toEqual([]);
        }
      },
    );

    test.each(["delayed code", "app", "app fallback"] as const)(
      "%s waits for rendered ACS structure before its first prompt",
      async (scenario) => {
        let now = 0;
        let wallNow = 0;
        let probes = 0;
        let inputs: unknown[] = [];
        const world = {
          Date: { now: () => wallNow },
          performance: { now: () => now },
          location: { origin: ACS },
          document: {
            readyState: "interactive",
            body: { firstElementChild: {} },
            querySelectorAll: () => inputs,
          },
          getComputedStyle: () => ({ visibility: "visible" }),
        };
        evaluateReply = (command) => {
          if (command.params.contextId !== 91) return;
          probes++;
          return {
            result: {
              value: runInNewContext(
                command.params.expression as string,
                world,
              ),
            },
          };
        };
        const probe = async () => {
          const before = probes;
          await waitFor(() => probes > before, "ACS structure probe");
          await pause(20);
        };
        const offerCode = () => {
          const button = {
            type: "submit",
            getClientRects: () => [{ width: 100, height: 20 }],
          };
          const input = {
            type: "password",
            getClientRects: () => [{ width: 100, height: 20 }],
            form: { elements: [button], checkValidity: () => true },
            get value(): never {
              throw new Error("must never read an input value");
            },
          };
          inputs = [input];
        };
        await open("app", false);
        await probe();
        const prompts = () =>
          events.filter((e) => e.type === "challenge_prompt");
        expect(prompts()).toEqual([]);
        now = 5000;
        await probe();
        expect(prompts()).toEqual([]);
        world.document.readyState = "complete";
        await probe();
        now = 6999;
        wallNow = 1000000;
        await probe();
        expect(prompts()).toEqual([]);
        if (scenario === "delayed code") offerCode();
        else now = 7000;
        wallNow = -1000000;
        await waitFor(() => prompts().length === 1, "settled first prompt");
        expect(prompts()).toEqual([
          {
            type: "challenge_prompt",
            kind: scenario === "delayed code" ? "code" : "app",
            attempt: 1,
            origin: ACS,
            pageId: "buyer-target",
          },
        ]);
        if (scenario === "app fallback") {
          offerCode();
          await waitFor(() => prompts().length === 2, "bank fallback to code");
          expect(prompts().map((e) => e.kind)).toEqual(["app", "code"]);
        }
        await probe();
        expect(prompts()).toHaveLength(scenario === "app fallback" ? 2 : 1);
      },
    );

    test.each([
      "inline rejection",
      "pending redraw",
      "pending navigation",
    ] as const)(
      "%s uses settled response evidence, never input identity",
      async (scenario) => {
        let now = 0;
        let wallNow = 0;
        let probes = 0;
        const button = {
          type: "submit",
          getClientRects: () => [{ width: 100, height: 20 }],
        };
        let input = {
          type: "password",
          getClientRects: () => [{ width: 100, height: 20 }],
          form: { elements: [button], checkValidity: () => true },
          get value(): never {
            throw new Error("must never read code");
          },
        };
        const world = {
          Date: { now: () => wallNow },
          performance: { now: () => now },
          location: { origin: ACS },
          document: {
            readyState: "complete",
            body: { firstElementChild: {} },
            querySelectorAll: () => [input],
          },
          getComputedStyle: () => ({ visibility: "visible" }),
        };
        evaluateReply = (command) => {
          if (command.params.contextId !== 91) return;
          probes++;
          return {
            result: {
              value: runInNewContext(
                command.params.expression as string,
                world,
              ),
            },
          };
        };
        const probe = async () => {
          const before = probes;
          await waitFor(() => probes > before, "response probe");
          await pause(15);
        };
        await open();
        expect(
          await handle.submitChallengeCode("buyer-target", "FIRST_ONLY"),
        ).toBe(true);
        if (scenario === "pending redraw") input = Object.create(input);
        if (scenario === "pending navigation") {
          stub.emit({
            method: "Page.frameStartedLoading",
            sessionId: "buyer-frame",
            params: { frameId: "acs-document" },
          });
        }
        await probe();
        wallNow = 1000000;
        now = scenario === "pending navigation" ? 9000 : 1999;
        await probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        if (scenario !== "inline rejection") {
          await pagePost("buyer", "settled-success", "cres");
          await waitFor(
            () => events.some((e) => e.type === "challenge_ended"),
            "success",
          );
          expect(
            events.filter((e) => e.type === "challenge_prompt"),
          ).toHaveLength(1);
          expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
          return;
        }
        wallNow = -1000000;
        now = 2000;
        await waitFor(
          () =>
            events.filter((e) => e.type === "challenge_prompt").length === 2,
          "inline retry",
        );
        expect(
          await handle.submitChallengeCode("buyer-target", "SECOND_ONLY"),
        ).toBe(true);
        await probe();
        now = 3999;
        await probe();
        expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
        now = 4000;
        await waitFor(
          () => events.some((e) => e.type === "challenge_denied"),
          "second inline denial",
        );
        expect(await handle.submitChallengeCode("buyer-target", "THIRD")).toBe(
          false,
        );
        expect(submitted).toEqual(["FIRST_ONLY", "SECOND_ONLY"]);
      },
    );

    test.each([
      "another method",
      "other method",
      "try another way",
      "ambiguous initial",
      "external verify",
      "disabled fieldset",
      "invalid form",
      "late invalid",
      "late invalid novalidate",
      "late invalid formnovalidate",
      "novalidate",
      "formnovalidate",
      "number",
      "expired entry",
      "expired click",
      "telemetry numeric-key",
      "telemetry multipart-boundary",
      "auto-submit valid network leading-dashes",
      "telemetry substring",
      "telemetry json-substring",
      "auto-submit valid network lowercase",
      "auto-submit valid network json-number",
      "auto-submit valid network json",
      "auto-submit valid network multipart",
      "auto-submit valid network base64",
      "auto-submit valid network base64url",
      "auto-submit valid network raw-leading-zero",
      "auto-submit valid network raw-alphabetic",
      "telemetry omitted-body",
      "telemetry POST",
      "telemetry Document",
      "telemetry GET",
      "telemetry Ping",
      "telemetry Image",
      "auto-submit valid network GET",
      "auto-submit valid network PUT",
      "auto-submit valid network encoded-url",
      "auto-submit valid network encoded-body",
      "auto-submit valid network omitted-body",
      "auto-submit valid network unreadable-body",
      "auto-submit valid network overlapping-bodies",
      "auto-submit valid network delayed",
      "auto-submit valid network Ping",
      "auto-submit valid network",
      "auto-submit valid submit",
      "auto-submit valid navigation",
      "auto-submit invalid",
      "auto-submit clears required",
      "auto-submit disables",
      "auto-submit removes",
    ])("round7 %s", async (scenario) => {
      const caller = scenario.endsWith("raw-leading-zero")
        ? "00" + "3819"
        : scenario.includes("encoded") || scenario.endsWith("lowercase")
          ? "CALLER +/?"
          : scenario.endsWith("base64url")
            ? ">>?"
            : scenario.endsWith("base64")
              ? "CALLER!"
              : scenario === "telemetry numeric-key" ||
                  scenario.endsWith("json-number")
                ? "381947"
                : "CALLER";
      let expired = false;
      const writes: string[] = [];
      const clicks: string[] = [];
      let now = 0;
      let probes = 0;
      let available = true;
      let fieldsetDisabled = scenario === "disabled fieldset";
      let valid = ![
        "invalid form",
        "novalidate",
        "formnovalidate",
        "auto-submit invalid",
      ].includes(scenario);
      let ambiguous = scenario === "ambiguous initial";
      const verify = {
        type: "submit",
        textContent: "Verify",
        formNoValidate: scenario.endsWith("formnovalidate"),
        disabled: false,
        getClientRects: () => [{ width: 100, height: 20 }],
        click: () => clicks.push("verify"),
      };
      const alternate = {
        ...verify,
        textContent:
          scenario === "another method"
            ? "Use another method"
            : scenario === "other method"
              ? "Other method"
              : "Try another way",
        click: () => clicks.push("alternate"),
      };
      let submittedDuringEntry = false;
      const listeners = new Map<string, () => void>();
      let duringValidity: (() => void) | undefined;
      let validationReached = false;
      const form = {
        get noValidate() {
          validationReached = writes.length > 0;
          return (
            scenario.endsWith("novalidate") &&
            !scenario.endsWith("formnovalidate")
          );
        },
        get elements() {
          return [
            input,
            verify,
            ...(ambiguous
              ? [{ ...verify, textContent: "Continue" }]
              : scenario.endsWith("method") || scenario === "try another way"
                ? [alternate]
                : []),
          ];
        },
        querySelectorAll: () =>
          scenario === "external verify" ? [] : form.elements.slice(1),
        checkValidity: () => {
          duringValidity?.();
          return valid;
        },
      };
      const input = {
        willValidate: true,
        get validity() {
          return { valid };
        },
        type: scenario === "number" ? "number" : "text",
        form,
        disabled: false,
        getClientRects: () => [{ width: 100, height: 20 }],
        matches: () => fieldsetDisabled,
        dispatchEvent: (event: { type: string }) => {
          if (event.type !== "input") return;
          if (scenario === "expired click") expired = true;
          if (scenario === "auto-submit valid submit") {
            submittedDuringEntry = true;
            listeners.get("submit")?.();
          }
          if (scenario === "auto-submit valid navigation") {
            submittedDuringEntry = true;
            stub.emit({
              method: "Page.frameStartedLoading",
              sessionId: "buyer-frame",
              params: { frameId: "acs-document" },
            });
          }
          if (scenario.startsWith("telemetry")) {
            const kind = scenario.split(" ")[1];
            stub.emit({
              method: "Network.requestWillBeSent",
              sessionId: "buyer-frame",
              params: {
                requestId: "telemetry",
                frameId: "acs-document",
                type: kind === "GET" ? "Fetch" : kind,
                request: {
                  url: ACS + "/telemetry",
                  headers: {
                    "Content-Type":
                      kind === "multipart-boundary"
                        ? "multipart/form-data; boundary=boundary"
                        : kind === "json-substring"
                          ? "application/json"
                          : "application/x-www-form-urlencoded",
                  },
                  method: kind === "GET" ? "GET" : "POST",
                  ...(kind === "omitted-body"
                    ? { hasPostData: true }
                    : {
                        postData:
                          kind === "numeric-key"
                            ? caller
                            : kind === "multipart-boundary"
                              ? '--boundary\r\nContent-Disposition: form-data; name="tracking"\r\n\r\n' +
                                caller +
                                "--boundarysuffix\r\n--boundary--\r\n"
                              : kind === "substring"
                                ? "tracking=prefix" + caller + "suffix"
                                : kind === "json-substring"
                                  ? JSON.stringify({
                                      tracking: "prefix" + caller + "suffix",
                                    })
                                  : "event=entry",
                      }),
                },
              },
            });
          }
          if (scenario.startsWith("auto-submit valid network")) {
            const send = () => {
              submittedDuringEntry = true;
              const encoded = encodeURIComponent(caller);
              stub.emit({
                method: "Network.requestWillBeSent",
                sessionId: "buyer-frame",
                params: {
                  requestId: "entry-auto",
                  frameId: "acs-document",
                  type: scenario.endsWith("Ping") ? "Ping" : "Fetch",
                  request: {
                    url:
                      ACS +
                      "/verify" +
                      (scenario.endsWith("GET") ||
                      scenario.endsWith("encoded-url")
                        ? "?code=" + encoded
                        : ""),
                    method:
                      scenario.endsWith("GET") ||
                      scenario.endsWith("encoded-url")
                        ? "GET"
                        : scenario.endsWith("PUT")
                          ? "PUT"
                          : "POST",
                    ...(scenario.includes("raw-")
                      ? {
                          headers: {
                            "Content-Type": "text/plain;charset=UTF-8",
                          },
                        }
                      : {}),
                    ...(scenario.endsWith("encoded-url")
                      ? {}
                      : scenario.endsWith("omitted-body") ||
                          scenario.endsWith("unreadable-body") ||
                          scenario.endsWith("overlapping-bodies")
                        ? { hasPostData: true }
                        : {
                            postData: scenario.includes("raw-")
                              ? caller
                              : scenario.endsWith("leading-dashes")
                                ? "--code=" + caller
                                : scenario.endsWith("json-number")
                                  ? JSON.stringify({ nested: [Number(caller)] })
                                  : scenario.endsWith("json")
                                    ? JSON.stringify({ nested: [caller] })
                                    : scenario.endsWith("multipart")
                                      ? '--boundary\r\nContent-Disposition: form-data; name="code"\r\n\r\n' +
                                        caller +
                                        "\r\n--boundary--\r\n"
                                      : "code=" +
                                        (scenario.endsWith("lowercase")
                                          ? encoded.replace(
                                              /%[A-F0-9]{2}/g,
                                              (escape) => escape.toLowerCase(),
                                            )
                                          : scenario.endsWith("base64url")
                                            ? Buffer.from(caller).toString(
                                                "base64url",
                                              )
                                            : scenario.endsWith("base64")
                                              ? Buffer.from(caller).toString(
                                                  "base64",
                                                )
                                              : scenario.endsWith(
                                                    "encoded-body",
                                                  )
                                                ? encoded
                                                : caller),
                          }),
                  },
                },
              });
            };
            if (scenario.endsWith("overlapping-bodies")) {
              duringValidity = () => {
                stub.emit({
                  method: "Network.requestWillBeSent",
                  sessionId: "buyer-frame",
                  params: {
                    requestId: "slow-telemetry",
                    frameId: "acs-document",
                    request: {
                      url: ACS + "/telemetry",
                      method: "POST",
                      hasPostData: true,
                    },
                  },
                });
                setTimeout(send, 100);
              };
            } else if (scenario.endsWith("delayed")) setTimeout(send, 200);
            else send();
          }
          if (scenario === "auto-submit disables" && writes.length === 1)
            fieldsetDisabled = true;
          if (scenario === "auto-submit removes" && writes.length === 1)
            available = false;
          if (
            ["auto-submit invalid", "auto-submit clears required"].includes(
              scenario,
            )
          ) {
            valid = false;
            stub.emit({
              method: "Network.requestWillBeSent",
              sessionId: "buyer-frame",
              params: {
                requestId: "entry-verify",
                frameId: "acs-document",
                type: "Fetch",
                request: {
                  url: ACS + "/verify",
                  method: "POST",
                  headers: {},
                  postData: "code=" + caller,
                },
              },
            });
          }
        },
      };
      function Input() {}
      Object.defineProperty(Input.prototype, "value", {
        set: (code: string) => writes.push(code),
        get: () => {
          throw Error("must never read code");
        },
      });
      if (scenario.endsWith("unreadable-body")) bodyError = true;
      if (scenario.endsWith("overlapping-bodies")) {
        bodyReply = async (command) => {
          const telemetry = command.params.requestId === "slow-telemetry";
          await pause(telemetry ? 200 : 300);
          return { postData: telemetry ? "event=entry" : "code=" + caller };
        };
      }
      fetchedBody = scenario.startsWith("telemetry")
        ? "event=entry"
        : "code=" + caller;
      const world = {
        requestAnimationFrame: (callback: () => void) => {
          if (validationReached && scenario.startsWith("late invalid"))
            valid = false;
          setTimeout(callback, 0);
        },
        performance: { now: () => (expired ? Infinity : now) },
        location: { origin: ACS },
        HTMLInputElement: Input,
        Event: class {
          constructor(public type: string) {}
        },
        getComputedStyle: () => ({ visibility: "visible" }),
        document: {
          addEventListener: (type: string, listener: () => void) =>
            listeners.set(type, listener),
          removeEventListener: (type: string) => listeners.delete(type),
          readyState: "complete",
          body: { firstElementChild: {} },
          querySelectorAll: () => (available ? [input] : []),
        },
      };
      evaluateReply = (command) => {
        if (command.params.contextId !== 91) return;
        probes++;
        return {
          result: {
            value: runInNewContext(command.params.expression as string, world),
          },
        };
      };
      const probe = async () => {
        const before = probes;
        await waitFor(() => probes > before, "entry settlement probe");
        await pause(15);
      };
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: 91 };
        if (command.method === "Runtime.callFunctionOn") {
          if (scenario === "expired entry") expired = true;
          return {
            result: {
              value: runInNewContext(
                `(${command.params.functionDeclaration})(...args)`,
                {
                  ...world,
                  globalThis: world,
                  args: (command.params.arguments as { value: unknown }[]).map(
                    (a) => a.value,
                  ),
                },
              ),
            },
          };
        }
      };
      await open("code", false);
      if (scenario === "disabled fieldset") {
        await pause(200);
        expect(events.some((e) => e.type === "challenge_prompt")).toBe(false);
        expect(await handle.submitChallengeCode("buyer-target", caller)).toBe(
          false,
        );
        expect(writes).toEqual([]);
        return;
      }
      await waitFor(
        () => events.some((e) => e.type === "challenge_prompt"),
        "round7 prompt",
      );
      expect(events.find((e) => e.type === "challenge_prompt")).toMatchObject({
        kind: "code",
        attempt: 1,
      });
      const refused =
        scenario.startsWith("expired") ||
        ambiguous ||
        scenario === "invalid form" ||
        scenario === "late invalid" ||
        scenario === "number" ||
        scenario.startsWith("auto-submit");
      expect(await handle.submitChallengeCode("buyer-target", caller)).toBe(
        !refused,
      );
      expect(clicks).toEqual(refused ? [] : ["verify"]);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(caller);
      expect(
        stub.commands.filter(
          (command) =>
            command.method === "Network.getRequestPostData" &&
            ["entry-auto", "telemetry", "slow-telemetry"].includes(
              String(command.params.requestId),
            ),
        ),
      ).toHaveLength(
        scenario.endsWith("overlapping-bodies")
          ? 2
          : scenario.endsWith("omitted-body") ||
              scenario.endsWith("unreadable-body")
            ? 1
            : 0,
      );
      if (scenario === "late invalid") {
        valid = true;
        expect(
          await handle.submitChallengeCode("buyer-target", "DUPLICATE"),
        ).toBe(false);
        expect(writes).toEqual([caller]);
        await probe();
        now = 2000;
        await probe();
        await waitFor(
          () =>
            events.filter((e) => e.type === "challenge_prompt").length === 2,
          "late-invalid reserved attempt",
        );
        expect(
          events
            .filter((e) => e.type === "challenge_prompt")
            .map((e) => e.attempt),
        ).toEqual([1, 2]);
        return;
      }
      if (scenario.startsWith("auto-submit valid"))
        expect(submittedDuringEntry).toBe(true);
      expect(writes).toEqual(
        ambiguous || scenario === "number" || scenario === "expired entry"
          ? []
          : [caller],
      );
      if (
        [
          "invalid form",
          "auto-submit disables",
          "auto-submit removes",
        ].includes(scenario)
      ) {
        valid = true;
        available = true;
        fieldsetDisabled = false;
        expect(
          await handle.submitChallengeCode("buyer-target", "CORRECTED"),
        ).toBe(true);
        expect(writes).toEqual([caller, "CORRECTED"]);
        expect(clicks).toEqual(["verify"]);
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        return;
      }
      if (scenario.startsWith("auto-submit")) {
        valid = true;
        expect(
          await handle.submitChallengeCode("buyer-target", "DUPLICATE"),
        ).toBe(false);
        expect(writes).toEqual([caller]);
      }
      if (scenario === "number") {
        for (const incompatible of [
          "123\n",
          "1e3",
          "-1",
          "1.2",
          "１２３",
          " 123",
        ]) {
          expect(
            await handle.submitChallengeCode("buyer-target", incompatible),
          ).toBe(false);
        }
        expect(writes).toEqual([]);
      }
      if (
        ["auto-submit invalid", "auto-submit clears required"].includes(
          scenario,
        )
      ) {
        await probe();
        now = 5000;
        await probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        stub.emit({
          method: "Network.loadingFinished",
          sessionId: "buyer-frame",
          params: { requestId: "entry-verify" },
        });
        await probe();
        now = 6999;
        await probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        now = 7000;
        await waitFor(
          () =>
            events.filter((e) => e.type === "challenge_prompt").length === 2,
          "auto-submit rejection retry",
        );
        expect(clicks).toEqual([]);
        return;
      }
      if (ambiguous || scenario === "number") {
        ambiguous = false;
        expect(
          await handle.submitChallengeCode(
            "buyer-target",
            scenario === "number" ? "001234" : "CORRECTED",
          ),
        ).toBe(true);
        expect(writes).toEqual([
          scenario === "number" ? "001234" : "CORRECTED",
        ]);
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
      }
      if (scenario.startsWith("auto-submit")) {
        available = true;
        fieldsetDisabled = false;
        expect(
          await handle.submitChallengeCode("buyer-target", "DUPLICATE"),
        ).toBe(false);
        expect(writes).toEqual([caller]);
        await pagePost("buyer", "round7-auto-end", "cres");
        await waitFor(
          () => events.some((e) => e.type === "challenge_ended"),
          "auto-submit completion",
        );
        expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
      }
    });

    function settledWorld(code = true) {
      let now = 0;
      let wallNow = 0;
      let probes = 0;
      const button = {
        type: "submit",
        getClientRects: () => [{ width: 100, height: 20 }],
      };
      const input = {
        type: "password",
        getClientRects: () => [{ width: 100, height: 20 }],
        form: { elements: [button], checkValidity: () => true },
      };
      const world = {
        performance: { now: () => now },
        Date: { now: () => wallNow },
        location: { origin: ACS },
        document: {
          readyState: "complete",
          body: { firstElementChild: {} },
          querySelectorAll: () => (code ? [input] : []),
        },
        getComputedStyle: () => ({ visibility: "visible" }),
      };
      evaluateReply = (command) => {
        if (command.params.contextId !== 91) return;
        probes++;
        return {
          result: {
            value: runInNewContext(command.params.expression as string, world),
          },
        };
      };
      return {
        input,
        button,
        world,
        setWallNow: (value: number) => {
          wallNow = value;
        },
        setNow: (value: number) => {
          now = value;
        },
        probe: async () => {
          const before = probes;
          await waitFor(() => probes > before, "settlement probe");
          await pause(15);
        },
      };
    }

    test("round14 wall jumps cannot re-prompt or deny before monotonic quiet", async () => {
      const clock = settledWorld();
      await open();
      for (const attempt of [1, 2]) {
        expect(
          await handle.submitChallengeCode("buyer-target", "CLOCK_CALLER"),
        ).toBe(true);
        await clock.probe();
        clock.setWallNow(attempt * 1000000);
        clock.setNow(attempt * 2000 - 1);
        await clock.probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(attempt);
        expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
        clock.setWallNow(-attempt * 1000000);
        clock.setNow(attempt * 2000);
        await clock.probe();
        await waitFor(
          () =>
            attempt === 1
              ? events.filter((e) => e.type === "challenge_prompt").length === 2
              : events.some((e) => e.type === "challenge_denied"),
          "monotonic rejection settlement",
        );
      }
    });

    test.each([
      "zero input",
      "collapsed input",
      "zero verify",
      "collapsed verify",
    ])("round13 ignores %s", async (scenario) => {
      const clock = settledWorld();
      const invisible = {
        ...clock.input,
        getClientRects: () => [{ width: 0, height: 20 }],
      };
      if (scenario.endsWith("input"))
        clock.world.document.querySelectorAll = () => [clock.input, invisible];
      else {
        Object.assign(clock.button, { click: jest.fn() });
        const hiddenButton = {
          ...clock.button,
          getClientRects: () => [{ width: 0, height: 20 }],
        };
        clock.input.form.elements.push(hiddenButton);
        Object.assign(invisible, hiddenButton);
        clock.input.form.elements[1] = invisible;
      }
      clock.world.getComputedStyle = ((element: unknown) => ({
        visibility:
          element === invisible && scenario.startsWith("collapsed")
            ? "collapse"
            : "visible",
      })) as typeof clock.world.getComputedStyle;
      if (scenario.startsWith("collapsed"))
        invisible.getClientRects = () => [{ width: 100, height: 20 }];
      await open("code", false);
      await clock.probe();
      expect(events.filter((e) => e.type === "challenge_prompt")).toMatchObject(
        [{ kind: "code" }],
      );
      if (scenario.endsWith("verify")) {
        expect(
          await handle.submitChallengeCode("buyer-target", "VISIBILITY_CALLER"),
        ).toBe(true);
        await clock.probe();
        clock.setNow(2000);
        await clock.probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toMatchObject([{ attempt: 1 }, { attempt: 2 }]);
      }
    });

    test.each(["absent", "ambiguous", "disabled"])(
      "round8 %s Verify is not rejection evidence on either attempt",
      async (scenario) => {
        const clock = settledWorld();
        await open();
        for (const attempt of [1, 2]) {
          expect(
            await handle.submitChallengeCode("buyer-target", "CALLER"),
          ).toBe(true);
          const elements = clock.input.form.elements;
          if (scenario === "absent") clock.input.form.elements = [];
          if (scenario === "ambiguous")
            clock.input.form.elements = [clock.button, { ...clock.button }];
          Object.assign(clock.button, { disabled: scenario === "disabled" });
          await clock.probe();
          clock.setNow(attempt * 10000);
          await clock.probe();
          expect(
            events.filter((e) => e.type === "challenge_prompt"),
          ).toHaveLength(attempt);
          expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
          clock.input.form.elements = elements;
          Object.assign(clock.button, { disabled: false });
          await clock.probe();
          clock.setNow(attempt * 10000 + 1999);
          await clock.probe();
          expect(
            events.filter((e) => e.type === "challenge_prompt"),
          ).toHaveLength(attempt);
          clock.setNow(attempt * 10000 + 2000);
          await waitFor(
            () =>
              attempt === 1
                ? events.filter((e) => e.type === "challenge_prompt").length ===
                  2
                : events.some((e) => e.type === "challenge_denied"),
            "eligible retry settlement",
          );
        }
      },
    );

    test.each(["input", "ancestor"])(
      "round8 transparent %s cannot offer code submission",
      async (scenario) => {
        const clock = settledWorld();
        const transparent = { parentElement: null };
        if (scenario === "ancestor")
          Object.assign(clock.input, { parentElement: transparent });
        Object.assign(clock.world, {
          getComputedStyle: (element: unknown) => ({
            visibility: "visible",
            opacity:
              element === (scenario === "input" ? clock.input : transparent)
                ? "0"
                : "1",
          }),
        });
        await open("code", false);
        await clock.probe();
        clock.setNow(2000);
        await waitFor(
          () => events.some((e) => e.type === "challenge_prompt"),
          "app prompt",
        );
        expect(events.find((e) => e.type === "challenge_prompt")).toMatchObject(
          { kind: "app" },
        );
      },
    );

    test.each(["Network.loadingFinished", "Network.loadingFailed"])(
      "in-flight ACS verification blocks rejection until %s and a fresh quiet window",
      async (completion) => {
        const clock = settledWorld();
        await open();
        expect(
          await handle.submitChallengeCode("buyer-target", "NETWORK_CALLER"),
        ).toBe(true);
        stub.emit({
          method: "Network.requestWillBeSent",
          sessionId: "buyer-frame",
          params: {
            requestId: "verify",
            frameId: "acs-document",
            type: "Fetch",
            request: { url: ACS + "/verify", method: "POST", headers: {} },
          },
        });
        await clock.probe();
        clock.setNow(5000);
        await clock.probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        stub.emit({
          method: completion,
          sessionId: "unrelated-session",
          params: { requestId: "verify" },
        });
        await clock.probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        stub.emit({
          method: completion,
          sessionId: "buyer-frame",
          params: { requestId: "verify" },
        });
        await clock.probe();
        clock.setNow(6999);
        await clock.probe();
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
        clock.setNow(7000);
        await waitFor(
          () =>
            events.filter((e) => e.type === "challenge_prompt").length === 2,
          "quiet retry",
        );
        expect(
          await handle.submitChallengeCode(
            "buyer-target",
            "SECOND_NETWORK_CALLER",
          ),
        ).toBe(true);
        stub.emit({
          method: "Network.requestWillBeSent",
          sessionId: "buyer-frame",
          params: {
            requestId: "verify-second",
            frameId: "acs-document",
            type: "XHR",
            request: { url: ACS + "/verify", method: "POST", headers: {} },
          },
        });
        await clock.probe();
        clock.setNow(12000);
        await clock.probe();
        expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
        await pagePost("buyer", "late-network-success", "cres");
        await waitFor(
          () => events.some((e) => e.type === "challenge_ended"),
          "late network success",
        );
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(2);
      },
    );

    test("a verification request completed between polls resets the quiet window", async () => {
      const clock = settledWorld();
      await open();
      expect(
        await handle.submitChallengeCode("buyer-target", "BRIEF_VERIFY"),
      ).toBe(true);
      await clock.probe();
      clock.setNow(1500);
      await clock.probe();
      stub.emit({
        method: "Network.requestWillBeSent",
        sessionId: "buyer-frame",
        params: {
          requestId: "brief-verification",
          frameId: "acs-document",
          type: "Fetch",
          request: { url: ACS + "/verify", method: "POST", headers: {} },
        },
      });
      stub.emit({
        method: "Network.loadingFinished",
        sessionId: "buyer-frame",
        params: { requestId: "brief-verification" },
      });
      await clock.probe();
      clock.setNow(2000);
      await clock.probe();
      expect(events.filter((e) => e.type === "challenge_prompt")).toHaveLength(
        1,
      );
      clock.setNow(3499);
      await clock.probe();
      expect(events.filter((e) => e.type === "challenge_prompt")).toHaveLength(
        1,
      );
      clock.setNow(3500);
      await waitFor(
        () => events.filter((e) => e.type === "challenge_prompt").length === 2,
        "fresh quiet window after brief verification",
      );
    });

    test("inline completion continues while an earlier observation body is pending", async () => {
      const clock = settledWorld();
      await open();
      expect(
        await handle.submitChallengeCode("buyer-target", "FIRST_INLINE_QUEUE"),
      ).toBe(true);
      await clock.probe();
      clock.setNow(2000);
      await waitFor(
        () => events.filter((e) => e.type === "challenge_prompt").length === 2,
        "second prompt",
      );
      expect(
        await handle.submitChallengeCode("buyer-target", "SECOND_INLINE_QUEUE"),
      ).toBe(true);
      await clock.probe();
      let release: ((value: unknown) => void) | undefined;
      bodyReply = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "buyer-frame",
        params: {
          requestId: "earlier-observation",
          networkId: "network-earlier-observation",
          request: {
            url: ACS + "/background",
            method: "POST",
            hasPostData: true,
            headers: {},
          },
        },
      });
      await waitFor(() => release !== undefined, "earlier body pending");
      await pagePost("buyer", "inline-completion", "cres");
      expect(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" &&
            c.params.requestId === "inline-completion",
        ),
      ).toBe(true);
      clock.setNow(4000);
      await clock.probe();
      expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
      release!({ postData: "unrelated=background" });
      await waitFor(
        () => events.some((e) => e.type === "challenge_ended"),
        "ordered inline completion",
      );
      expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
    });

    test("queued retry cannot accept code in a new document before its prompt is delivered", async () => {
      const clock = settledWorld();
      const evaluate = evaluateReply!;
      let contextId = 91;
      const writtenContexts: number[] = [];
      evaluateReply = (command) =>
        evaluate({
          ...command,
          params: {
            ...command.params,
            contextId:
              command.params.contextId === 92 ? 91 : command.params.contextId,
          },
        });
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: contextId };
        if (command.method === "Runtime.callFunctionOn") {
          writtenContexts.push(command.params.executionContextId as number);
          return { result: { value: true } };
        }
      };
      await open();
      expect(
        await handle.submitChallengeCode("buyer-target", "FIRST_PINNED_CALLER"),
      ).toBe(true);
      await clock.probe();
      await attachPage("other");
      let release: (() => void) | undefined;
      continueReply = (command) =>
        command.params.requestId === "blocked-start"
          ? new Promise((resolve) => {
              release = () => resolve({});
            })
          : undefined;
      await pagePost("other", "blocked-start", "creq");
      await waitFor(
        () => release !== undefined,
        "earlier challenge continuation held",
      );
      contextId = 92;
      await clock.probe();
      clock.setNow(2000);
      await clock.probe();
      try {
        expect(
          events.filter(
            (e) => e.type === "challenge_prompt" && e.pageId === "buyer-target",
          ),
        ).toHaveLength(1);
        expect(
          await handle.submitChallengeCode(
            "buyer-target",
            "STALE_UNPROMPTED_REPLY",
          ),
        ).toBe(false);
        expect(writtenContexts).toEqual([91]);
      } finally {
        release!();
      }
      await waitFor(
        () =>
          events.filter(
            (e) => e.type === "challenge_prompt" && e.pageId === "buyer-target",
          ).length === 2,
        "delivered retry prompt",
      );
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "FRESH_PROMPTED_REPLY",
        ),
      ).toBe(true);
      expect(writtenContexts).toEqual([91, 92]);
    });

    test("a received delayed-body completion wins over second-attempt denial", async () => {
      const clock = settledWorld();
      await open();
      expect(
        await handle.submitChallengeCode("buyer-target", "FIRST_QUEUE"),
      ).toBe(true);
      await clock.probe();
      clock.setNow(2000);
      await waitFor(
        () => events.filter((e) => e.type === "challenge_prompt").length === 2,
        "second prompt",
      );
      expect(
        await handle.submitChallengeCode("buyer-target", "SECOND_QUEUE"),
      ).toBe(true);
      await clock.probe();
      let release: ((value: unknown) => void) | undefined;
      bodyReply = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "buyer-frame",
        params: {
          requestId: "delayed-cres",
          networkId: "network-delayed-cres",
          frameId: "acs-document",
          request: {
            url: MERCHANT + PATH,
            method: "POST",
            hasPostData: true,
            headers: {},
          },
        },
      });
      await waitFor(() => release !== undefined, "held completion body");
      clock.setNow(4000);
      await clock.probe();
      expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
      release!({ postData: `cres=${SENTINEL}` });
      await waitFor(
        () => events.some((e) => e.type === "challenge_ended"),
        "queued completion",
      );
      expect(
        stub.commands.some(
          (c) =>
            c.method === "Fetch.continueRequest" &&
            c.params.requestId === "delayed-cres",
        ),
      ).toBe(true);
      expect(events.some((e) => e.type === "challenge_denied")).toBe(false);
    });

    test.each(["Page.frameStartedLoading", "Page.frameScheduledNavigation"])(
      "%s before creq body resolves blocks stale app document",
      async (method) => {
        const clock = settledWorld(false);
        await attachPage("buyer");
        let release: ((value: unknown) => void) | undefined;
        bodyReply = () =>
          new Promise((resolve) => {
            release = resolve;
          });
        stub.emit({
          method: "Fetch.requestPaused",
          sessionId: "buyer-frame",
          params: {
            requestId: "held-start",
            networkId: "held-start-network",
            frameId: "acs-document",
            request: {
              url: ACS + PATH,
              method: "POST",
              hasPostData: true,
              headers: {},
            },
          },
        });
        await waitFor(() => release !== undefined, "pending creq body");
        stub.emit({
          method,
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await pause(15);
        release!({ postData: `creq=${SENTINEL}` });
        await waitFor(
          () => events.some((e) => e.type === "challenge"),
          "challenge start",
        );
        await clock.probe();
        clock.setNow(5000);
        await clock.probe();
        expect(events.filter((e) => e.type === "challenge_prompt")).toEqual([]);
        clock.world.document.querySelectorAll = () => [clock.input];
        stub.emit({
          method: "Page.frameStoppedLoading",
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await waitFor(
          () => events.some((e) => e.type === "challenge_prompt"),
          "new code document",
        );
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toMatchObject([{ kind: "code", attempt: 1 }]);
      },
    );

    test.each(["Page.frameStartedLoading", "Page.frameScheduledNavigation"])(
      "%s blocks and resets initial app settlement",
      async (method) => {
        const clock = settledWorld(false);
        await open("app", false);
        await clock.probe();
        clock.setNow(1500);
        stub.emit({
          method,
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await clock.probe();
        clock.setNow(5000);
        await clock.probe();
        expect(events.filter((e) => e.type === "challenge_prompt")).toEqual([]);
        stub.emit({
          method: "Page.frameStoppedLoading",
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await clock.probe();
        clock.setNow(6999);
        await clock.probe();
        expect(events.filter((e) => e.type === "challenge_prompt")).toEqual([]);
        clock.setNow(7000);
        await waitFor(
          () =>
            events.some(
              (e) => e.type === "challenge_prompt" && e.kind === "app",
            ),
          "settled app after navigation",
        );
      },
    );

    test("slow submit reply still settles a rejection and prompts once more", async () => {
      let now = 0;
      let probes = 0;
      const button = {
        type: "submit",
        getClientRects: () => [{ width: 100, height: 20 }],
      };
      let input = {
        type: "password",
        getClientRects: () => [{ width: 100, height: 20 }],
        form: { elements: [button], checkValidity: () => true },
      };
      const world = {
        performance: { now: () => now },
        location: { origin: ACS },
        document: {
          readyState: "complete",
          body: { firstElementChild: {} },
          querySelectorAll: () => [input],
        },
        getComputedStyle: () => ({ visibility: "visible" }),
      };
      evaluateReply = (command) => {
        if (command.params.contextId !== 91) return;
        probes++;
        return {
          result: {
            value: runInNewContext(command.params.expression as string, world),
          },
        };
      };
      await open();
      formReply = async (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: 91 };
        if (command.method === "Runtime.callFunctionOn") {
          submitted.push(
            (command.params.arguments as { value: string }[])[0].value,
          );
          input = { ...input };
          await pause(450);
          now = 1000;
          return { result: { value: true } };
        }
      };
      const before = probes;
      expect(
        await handle.submitChallengeCode("buyer-target", "SLOW_REPLY"),
      ).toBe(true);
      expect(probes - before).toBeGreaterThan(1);
      expect(events.filter((e) => e.type === "challenge_prompt")).toHaveLength(
        1,
      );
      await pause(150);
      now = 2999;
      await pause(150);
      expect(events.filter((e) => e.type === "challenge_prompt")).toHaveLength(
        1,
      );
      now = 3000;
      await waitFor(
        () =>
          events.some((e) => e.type === "challenge_prompt" && e.attempt === 2),
        "retry after slow submit",
      );
      expect(events.filter((e) => e.type === "challenge_prompt")).toHaveLength(
        2,
      );
    });

    test.each(["Page.frameStartedLoading", "Page.frameScheduledNavigation"])(
      "pending %s refuses an already prompted document without entry",
      async (method) => {
        await open();
        stub.emit({
          method,
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await pause(25);
        expect(await handle.submitChallengeCode("buyer-target", "CALLER")).toBe(
          false,
        );
        expect(submitted).toEqual([]);
        stub.emit({
          method: "Page.frameStoppedLoading",
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await pause(25);
        expect(await handle.submitChallengeCode("buyer-target", "CALLER")).toBe(
          true,
        );
        expect(submitted).toEqual(["CALLER"]);
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
      },
    );

    test.each(["Page.frameStartedLoading", "Page.frameScheduledNavigation"])(
      "pending %s never prompts the reused frame's old code form",
      async (method) => {
        await attachPage("buyer");
        stub.emit({
          method,
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await open("code", false);
        await pause(250);
        expect(events.filter((e) => e.type === "challenge_prompt")).toEqual([]);
        stub.emit({
          method: "Page.frameStoppedLoading",
          sessionId: "buyer-frame",
          params: { frameId: "acs-document" },
        });
        await waitFor(
          () => events.some((e) => e.type === "challenge_prompt"),
          "navigation settled code prompt",
        );
      },
    );

    test.each([
      "once",
      "microtask",
      "microtask repeated",
      "repeated",
      "number",
    ])(
      "entry replacement %s preserves caller-only entry and proven refusals",
      async (scenario) => {
        const repeat =
          scenario === "repeated" || scenario === "microtask repeated";
        const numeric = scenario === "number";
        const writes: string[] = [];
        const receipts: string[] = [];
        const values = new Map<unknown, string>();
        let input: Record<string, unknown>;
        const form = {
          get elements() {
            return [button];
          },
          checkValidity: () => true,
        };
        const button = {
          type: "submit",
          disabled: false,
          isConnected: true,
          getClientRects: () => [{ width: 100, height: 20 }],
          matches: () => false,
          click: () => receipts.push(values.get(input) ?? "EMPTY"),
        };
        const makeInput = (
          replace: boolean,
          number = false,
        ): Record<string, unknown> => ({
          type: number ? "number" : "password",
          form,
          isConnected: true,
          getClientRects: () => [{ width: 100, height: 20 }],
          dispatchEvent: (event: { type: string }) => {
            if (replace && event.type === "input") {
              if (scenario.startsWith("microtask"))
                Promise.resolve().then(() => {
                  input = makeInput(repeat);
                });
              else input = makeInput(repeat, numeric);
            }
          },
          get value(): never {
            throw new Error("must never read code");
          },
        });
        input = makeInput(true);
        function Input() {}
        Object.defineProperty(Input.prototype, "value", {
          set: function (this: unknown, value: string) {
            writes.push(value);
            values.set(this, value);
          },
        });
        const world = {
          location: { origin: ACS },
          HTMLInputElement: Input,
          Event: class {
            constructor(public type: string) {}
          },
          document: {
            readyState: "complete",
            body: { firstElementChild: {} },
            querySelectorAll: () => [input],
            addEventListener: () => {},
            removeEventListener: () => {},
          },
          getComputedStyle: () => ({ visibility: "visible" }),
        };
        evaluateReply = (command) =>
          command.params.contextId === 91
            ? {
                result: {
                  value: runInNewContext(
                    command.params.expression as string,
                    world,
                  ),
                },
              }
            : undefined;
        formReply = (command) => {
          if (command.method === "Page.createIsolatedWorld")
            return { executionContextId: 91 };
          if (command.method === "Runtime.callFunctionOn") {
            const args = (command.params.arguments as { value: unknown }[]).map(
              (a) => a.value,
            );
            return {
              result: {
                value: runInNewContext(
                  `(${command.params.functionDeclaration})(...args)`,
                  { ...world, globalThis: world, args },
                ),
              },
            };
          }
        };
        await open();
        expect(
          await handle.submitChallengeCode(
            "buyer-target",
            "REPLACEMENT_CALLER",
          ),
        ).toBe(!repeat && !numeric);
        expect(writes).toEqual(
          numeric
            ? ["REPLACEMENT_CALLER"]
            : ["REPLACEMENT_CALLER", "REPLACEMENT_CALLER"],
        );
        expect(receipts).toEqual(
          repeat || numeric ? [] : ["REPLACEMENT_CALLER"],
        );
        expect(
          await handle.submitChallengeCode("buyer-target", "DUPLICATE"),
        ).toBe(false);
        expect(writes).toHaveLength(numeric ? 1 : repeat ? 4 : 2);
        if (numeric) {
          expect(
            await handle.submitChallengeCode("buyer-target", "001234"),
          ).toBe(true);
          expect(receipts).toEqual(["001234"]);
        }
        expect(
          events.filter((e) => e.type === "challenge_prompt"),
        ).toHaveLength(1);
      },
    );

    test.each([true, false])(
      "reactive form submits live control; submit fires %s",
      async (fires) => {
        const observed: string[] = [];
        let listener: ((event: { target: unknown }) => void) | undefined;
        const form = {};
        let live = false;
        const button = {
          type: "submit",
          getClientRects: () => [{ width: 100, height: 20 }],
          click: () => {
            if (live && fires) {
              observed.push("submitted");
              listener?.({ target: form });
            }
          },
        };
        const input = {
          type: "password",
          form: { elements: [button], checkValidity: () => true },
          getClientRects: () => [{ width: 100, height: 20 }],
          dispatchEvent: () => {
            live = true;
          },
        };
        Object.defineProperty(input, "value", {
          get: () => {
            throw Error("no value reads");
          },
        });
        const document = {
          readyState: "complete",
          body: { firstElementChild: {} },
          querySelectorAll: () => [input],
          addEventListener: (_: string, fn: typeof listener) => {
            listener = fn;
          },
          removeEventListener: () => {
            listener = undefined;
          },
        };
        // The live form identity changes during the input event.
        Object.defineProperty(input, "form", {
          get: () =>
            live
              ? form
              : {
                  elements: [{ ...button, click: () => {} }],
                  checkValidity: () => true,
                },
        });
        Object.assign(form, { elements: [button], checkValidity: () => true });
        function Input() {}
        Object.defineProperty(Input.prototype, "value", {
          set: (code: string) => observed.push(code),
        });
        const world = {
          location: { origin: ACS },
          document,
          HTMLInputElement: Input,
          Event: class {},
          getComputedStyle: () => ({ visibility: "visible" }),
        };
        evaluateReply = (command) =>
          command.params.contextId === 91
            ? {
                result: {
                  value: runInNewContext(
                    command.params.expression as string,
                    world,
                  ),
                },
              }
            : undefined;
        formReply = (command) => {
          if (command.method === "Page.createIsolatedWorld")
            return { executionContextId: 91 };
          if (command.method === "Runtime.callFunctionOn") {
            const args = (command.params.arguments as { value: unknown }[]).map(
              (a) => a.value,
            );
            return {
              result: {
                value: runInNewContext(
                  `(${command.params.functionDeclaration})(...args)`,
                  { ...world, globalThis: world, args },
                ),
              },
            };
          }
        };
        await open();
        expect(
          await handle.submitChallengeCode("buyer-target", "REACTIVE_CALLER"),
        ).toBe(true);
        expect(observed).toEqual(
          fires ? ["REACTIVE_CALLER", "submitted"] : ["REACTIVE_CALLER"],
        );
        if (!fires) {
          expect(
            await handle.submitChallengeCode(
              "buyer-target",
              "RETRY_SAME_ATTEMPT",
            ),
          ).toBe(false);
          expect(
            events.filter((e) => e.type === "challenge_prompt"),
          ).toHaveLength(1);
        }
      },
    );

    test.each([
      ["disabled enables on entry", true, false, false, false, true],
      ["disabled stays disabled", true, true, false, false, false],
      ["resend before verify", false, false, "ReSeNd code", false, true],
      ["send again before verify", false, false, "Send AGAIN", false, true],
      ["new code before verify", false, false, "New Code", false, true],
      ["cancel before verify", false, false, "Cancel", false, true],
      ["back before verify", false, false, "BACK", false, true],
      ["ambiguous controls", false, false, false, true, false],
      ["synchronously replaced verify", false, false, false, false, true],
    ] as const)(
      "%s",
      async (_, disabled, staysDisabled, resend, ambiguous, accepted) => {
        const writes: string[] = [];
        const clicks: string[] = [];
        let listener: ((event: { target: unknown }) => void) | undefined;
        const control = (label: string) => ({
          type: "submit",
          textContent: label,
          disabled: false,
          isConnected: true,
          form: undefined as unknown,
          getClientRects: () => [{ width: 100, height: 20 }],
          getAttribute: () => null,
          click() {
            clicks.push(label);
            if (this.isConnected && !this.disabled)
              listener?.({ target: form });
          },
        });
        let verify = control("Verify");
        verify.disabled = disabled;
        const excluded = control(
          typeof resend === "string" ? resend : "Resend",
        );
        let controlsAmbiguous = false;
        const other = control("Continue");
        const form = {
          get elements() {
            return [
              ...(resend ? [excluded] : []),
              verify,
              ...(controlsAmbiguous ? [other] : []),
            ];
          },
          checkValidity: () => true,
        };
        verify.form = excluded.form = other.form = form;
        const input = {
          type: "text",
          form,
          getClientRects: () => [{ width: 100, height: 20 }],
          dispatchEvent() {
            verify.isConnected = false;
            verify = control("Verify");
            verify.form = form;
            verify.disabled = staysDisabled;
          },
        };
        function Input() {}
        Object.defineProperty(Input.prototype, "value", {
          set: (value: string) => writes.push(value),
          get: () => {
            throw Error("no input reads");
          },
        });
        const world = {
          location: { origin: ACS },
          HTMLInputElement: Input,
          Event: class {},
          getComputedStyle: () => ({ visibility: "visible" }),
          document: {
            readyState: "complete",
            body: { firstElementChild: {} },
            querySelectorAll: () => [input],
            addEventListener: (_: string, fn: typeof listener) => {
              listener = fn;
            },
            removeEventListener: () => {
              listener = undefined;
            },
          },
        };
        evaluateReply = (command) =>
          command.params.contextId === 91
            ? {
                result: {
                  value: runInNewContext(
                    command.params.expression as string,
                    world,
                  ),
                },
              }
            : undefined;
        formReply = (command) => {
          if (command.method === "Page.createIsolatedWorld")
            return { executionContextId: 91 };
          if (command.method === "Runtime.callFunctionOn")
            return {
              result: {
                value: runInNewContext(
                  `(${command.params.functionDeclaration})(...args)`,
                  {
                    ...world,
                    globalThis: world,
                    args: (
                      command.params.arguments as { value: unknown }[]
                    ).map((a) => a.value),
                  },
                ),
              },
            };
        };
        await open("code", false);
        if (ambiguous) {
          await waitFor(
            () => events.some((e) => e.type === "challenge_prompt"),
            "initial code prompt",
          );
          controlsAmbiguous = true;
          expect(
            await handle.submitChallengeCode("buyer-target", "CALLER"),
          ).toBe(false);
          expect(writes).toEqual([]);
        } else {
          await waitFor(
            () => events.some((e) => e.type === "challenge_prompt"),
            "structural code prompt",
          );
          expect(
            events.find((e) => e.type === "challenge_prompt"),
          ).toMatchObject({ kind: "code", attempt: 1 });
          expect(
            await handle.submitChallengeCode("buyer-target", "CALLER"),
          ).toBe(accepted);
          expect(writes).toEqual(["CALLER"]);
          expect(clicks).toEqual(accepted ? ["Verify"] : []);
          if (!accepted) {
            expect(
              await handle.submitChallengeCode("buyer-target", "RETRY"),
            ).toBe(false);
            expect(
              events.filter((e) => e.type === "challenge_prompt"),
            ).toHaveLength(1);
          }
        }
      },
    );

    test("same-origin ACS never prompts or accepts caller code", async () => {
      evaluateReply = (command) => ({
        result: { value: command.params.contextId === 91 ? "code" : ACS },
      });
      await open("code", false);
      await pause(200);
      expect(events.some((e) => e.type === "challenge_prompt")).toBe(false);
      expect(await handle.submitChallengeCode("buyer-target", "CALLER")).toBe(
        false,
      );
      expect(submitted).toEqual([]);
    });

    test("top page becoming ACS origin refuses an already offered code", async () => {
      await open();
      evaluateReply = (command) => ({
        result: { value: command.params.contextId === 91 ? "code" : ACS },
      });
      expect(await handle.submitChallengeCode("buyer-target", "CALLER")).toBe(
        false,
      );
      expect(submitted).toEqual([]);
    });

    test("original creq redirect prompts on final origin, unrelated chain does not", async () => {
      const destination = "https://redirected-acs.example";
      evaluateReply = (command) =>
        command.params.contextId === 91
          ? {
              result: {
                value: (command.params.expression as string).includes(
                  JSON.stringify(destination),
                )
                  ? "code"
                  : undefined,
              },
            }
          : undefined;
      await open("code", false);
      for (const requestId of ["unrelated", "network-user-start"]) {
        stub.emit({
          method: "Network.requestWillBeSent",
          sessionId: "buyer-frame",
          params: {
            requestId,
            frameId: "acs-document",
            type: "Document",
            redirectResponse: { url: ACS + PATH, status: 302 },
            request: {
              url: destination + "/verify",
              method: "GET",
              headers: {},
            },
          },
        });
        if (requestId === "unrelated") {
          await pause(150);
          expect(events.some((e) => e.type === "challenge_prompt")).toBe(false);
        }
      }
      await waitFor(
        () => events.some((e) => e.type === "challenge_prompt"),
        "redirect code prompt",
      );
      expect(events.find((e) => e.type === "challenge_prompt")).toMatchObject({
        origin: destination,
        kind: "code",
      });
      expect(await handle.submitChallengeCode("buyer-target", "CALLER")).toBe(
        true,
      );
      const call = stub.commands.find(
        (c) => c.method === "Runtime.callFunctionOn",
      )!;
      expect(call.params.arguments).toContainEqual({ value: destination });
    });

    test.each(["detach", "close"])(
      "queued browser submission after %s never enters caller code",
      async (cleanup) => {
        await open();
        const writes: string[] = [];
        const clicks: boolean[] = [];
        const input = {
          type: "text",
          dispatchEvent: () => {},
          form: { checkValidity: () => true },
        };
        function Input() {}
        Object.defineProperty(Input.prototype, "value", {
          set: (value: string) => writes.push(value),
        });
        const world = {
          location: { origin: ACS },
          document: { readyState: "complete" },
          HTMLInputElement: Input,
          Event: class {},
          __sapiomChallengeForm: {
            ready: () => true,
            input,
            submit: { click: () => clicks.push(true) },
          },
        };
        let release: (() => void) | undefined;
        let execution: Promise<unknown> | undefined;
        formReply = async (command) => {
          if (command.method === "Page.createIsolatedWorld")
            return { executionContextId: 91 };
          if (command.method !== "Runtime.callFunctionOn") return;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          execution = Promise.resolve(
            runInNewContext(
              `(${command.params.functionDeclaration})(...args)`,
              {
                ...world,
                globalThis: world,
                args: (command.params.arguments as { value: unknown }[]).map(
                  (a) => a.value,
                ),
              },
            ),
          );
          return { result: { value: await execution } };
        };
        const pending = handle.submitChallengeCode("buyer-target", SENTINEL);
        await waitFor(() => release !== undefined, "queued browser submission");
        if (cleanup === "detach") await handle.detach();
        else await stub.close();
        await pause(20);
        const before = [...events];
        release!();
        await waitFor(
          () => execution !== undefined,
          "browser execution after cleanup",
        );
        await execution;
        expect(await pending).toBe(false);
        expect(writes).toHaveLength(0);
        expect(clicks).toHaveLength(0);
        expect(events).toEqual(before);
      },
    );

    test.each(["detach", "close", "live", "prompt"])(
      "positive authorization reply after %s respects entry freshness",
      async (scenario) => {
        await open();
        const writes: string[] = [];
        const clicks: boolean[] = [];
        let now = performance.now();
        const input = {
          type: "text",
          dispatchEvent: () => {},
          form: { checkValidity: () => true, elements: [] },
        };
        function Input() {}
        Object.defineProperty(Input.prototype, "value", {
          set: (value: string) => writes.push(value),
        });
        const world = {
          performance: { now: () => now },
          location: { origin: ACS },
          document: { readyState: "complete" },
          HTMLInputElement: Input,
          Event: class {},
          __sapiomChallengeForm: {
            ready: () => true,
            input,
            submit: { click: () => clicks.push(true) },
          },
        };
        let release: (() => void) | undefined;
        let execution: Promise<unknown> | undefined;
        entryReply = (command) => {
          release = () => {
            runInVm(String(command.params.expression), { globalThis: world });
          };
          return {};
        };
        formReply = (command) => {
          if (command.method === "Page.createIsolatedWorld")
            return { executionContextId: 91 };
          if (command.method !== "Runtime.callFunctionOn") return;
          execution = Promise.resolve(
            runInNewContext(
              `(${command.params.functionDeclaration})(...args)`,
              {
                ...world,
                globalThis: world,
                args: (command.params.arguments as { value: unknown }[]).map(
                  (a) => a.value,
                ),
              },
            ),
          );
          return { result: { value: execution } };
        };
        const pending = handle.submitChallengeCode("buyer-target", SENTINEL);
        await waitFor(() => release !== undefined, "positive authorization");
        expect(
          stub.commands.some(
            (c) =>
              c.params.expression ===
              "globalThis.__sapiomChallengeForm?.entryReady?.(true)",
          ),
        ).toBe(true);
        if (scenario === "detach") await handle.detach();
        if (scenario === "close") await stub.close();
        if (scenario !== "prompt") now += 1400;
        entryReply = undefined;
        release!();
        await execution;
        expect(await pending).toBe(scenario === "prompt");
        expect(writes.length).toBe(scenario === "prompt" ? 1 : 0);
        expect(writes.every((value) => value === SENTINEL)).toBe(true);
        expect(clicks).toEqual(scenario === "prompt" ? [true] : []);
        if (scenario === "live") {
          expect(
            await handle.submitChallengeCode("buyer-target", SENTINEL),
          ).toBe(true);
          expect(writes.length).toBe(1);
          expect(
            events.filter((e) => e.type === "challenge_prompt"),
          ).toHaveLength(1);
        }
        expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
          SENTINEL,
        );
      },
    );

    test("types only caller argument, never a DOM value or another source", async () => {
      const code = "CALLER_CODE_SENTINEL_741";
      await open();
      expect(await handle.submitChallengeCode("buyer-target", code)).toBe(true);
      expect(submitted).toEqual([code]);
      const commands = stub.commands.filter(
        (command) => command.method === "Runtime.callFunctionOn",
      );
      expect(commands).toHaveLength(1);
      expect(commands[0].sessionId).toBe("buyer-frame");
      expect(commands[0].params.executionContextId).toBe(91);
      expect((commands[0].params.arguments as unknown[]).slice(0, 2)).toEqual([
        { value: code },
        { value: ACS },
      ]);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(code);
      await pagePost("buyer", "user-end", "cres");
      await waitFor(
        () => events.some((event) => event.type === "challenge_ended"),
        "completion",
      );
      expect(await handle.submitChallengeCode("buyer-target", code)).toBe(
        false,
      );
      expect(submitted).toEqual([code]);
    });

    test("waits while response is pending, asks once more when settled, then denies", async () => {
      await open();
      expect(
        await handle.submitChallengeCode("buyer-target", "WRONG_ONE_SENTINEL"),
      ).toBe(true);
      await pause(110);
      expect(
        events.filter((event) => event.type === "challenge_prompt"),
      ).toHaveLength(1);
      rendered = "code";
      await waitFor(
        () =>
          events.some(
            (event) => event.type === "challenge_prompt" && event.attempt === 2,
          ),
        "second prompt",
      );
      expect(
        await handle.submitChallengeCode("buyer-target", "WRONG_TWO_SENTINEL"),
      ).toBe(true);
      rendered = "code";
      await waitFor(
        () => events.some((event) => event.type === "challenge_denied"),
        "denied",
      );
      expect(
        await handle.submitChallengeCode("buyer-target", "THIRD_SENTINEL"),
      ).toBe(false);
      await pagePost("buyer", "late-end", "cres");
      await pause(210);
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_prompt",
        "challenge_prompt",
        "challenge_denied",
      ]);
      expect(submitted).toEqual(["WRONG_ONE_SENTINEL", "WRONG_TWO_SENTINEL"]);
      expect(JSON.stringify([events, warn.mock.calls])).not.toMatch(
        /WRONG_(ONE|TWO)_SENTINEL|THIRD_SENTINEL/,
      );
    });

    test.each(["app", "code"] as const)(
      "%s timeout denies further code submission with one terminal",
      async (kind) => {
        await open(kind);
        await waitFor(
          () => events.some((event) => event.type === "challenge_timeout"),
          "timeout",
        );
        expect(
          await handle.submitChallengeCode("buyer-target", "LATE_SENTINEL"),
        ).toBe(false);
        await pagePost("buyer", "late-end", "cres");
        await pause(30);
        expect(
          events.filter((event) =>
            [
              "challenge_ended",
              "challenge_timeout",
              "challenge_denied",
            ].includes(event.type),
          ),
        ).toEqual([
          { type: "challenge_timeout", origin: ACS, pageId: "buyer-target" },
        ]);
        expect(submitted).toEqual([]);
      },
    );

    test.each(["source", "page", "frame", "handle"] as const)(
      "refuses code after %s detach",
      async (kind) => {
        await open();
        if (kind === "handle") await handle.detach();
        else {
          stub.emit(
            kind === "frame"
              ? {
                  method: "Page.frameDetached",
                  sessionId: "buyer-frame",
                  params: { frameId: "acs-document" },
                }
              : {
                  method: "Target.detachedFromTarget",
                  params: {
                    sessionId: kind === "source" ? "buyer-frame" : "buyer",
                  },
                },
          );
          await pause(20);
        }
        expect(
          await handle.submitChallengeCode("buyer-target", "DETACH_SENTINEL"),
        ).toBe(false);
        expect(submitted).toEqual([]);
      },
    );

    test("invalid codes and other pages cannot write to ACS", async () => {
      await open();
      for (const code of ["", "  ", undefined, null, 123456]) {
        expect(
          await handle.submitChallengeCode("buyer-target", code as string),
        ).toBe(false);
      }
      expect(
        await handle.submitChallengeCode("other-target", "SENTINEL_OTHER"),
      ).toBe(false);
      expect(submitted).toEqual([]);
    });

    test("concurrent code submissions reserve one attempt", async () => {
      await open();
      const first = handle.submitChallengeCode(
        "buyer-target",
        "FIRST_SENTINEL",
      );
      expect(
        await handle.submitChallengeCode("buyer-target", "CONCURRENT_SENTINEL"),
      ).toBe(false);
      expect(await first).toBe(true);
      expect(submitted).toEqual(["FIRST_SENTINEL"]);
    });

    test("replacement document re-prompts the same attempt before receiving code", async () => {
      await open();
      let contextId = 91;
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: contextId };
        if (command.method === "Runtime.callFunctionOn") {
          if (command.params.executionContextId === 91)
            throw new Error("document destroyed");
          submitted.push(
            (command.params.arguments as { value: string }[])[0].value,
          );
          return { result: { value: true } };
        }
      };
      contextId = 92;
      evaluateReply = (command) =>
        command.params.contextId === 92
          ? { result: { value: "code" } }
          : undefined;
      expect(
        await handle.submitChallengeCode("buyer-target", "STALE_REPLY"),
      ).toBe(false);
      expect(submitted).toEqual([]);
      await waitFor(
        () => events.filter((e) => e.type === "challenge_prompt").length === 2,
        "replacement document prompt",
      );
      expect(
        events
          .filter((e) => e.type === "challenge_prompt")
          .map((e) => e.attempt),
      ).toEqual([1, 1]);
      expect(
        await handle.submitChallengeCode("buyer-target", "FRESH_REPLY"),
      ).toBe(true);
      expect(submitted).toEqual(["FRESH_REPLY"]);
    });

    test("explicit no-write refusal preserves the same code attempt", async () => {
      await open();
      let refuse = true;
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: 91 };
        if (command.method === "Runtime.callFunctionOn") {
          if (refuse) return { result: { value: false } };
          submitted.push(
            (command.params.arguments as { value: string }[])[0].value,
          );
          rendered = "waiting";
          return { result: { value: true } };
        }
      };
      expect(
        await handle.submitChallengeCode("buyer-target", "REFUSED_NO_WRITE"),
      ).toBe(false);
      expect(submitted).toEqual([]);
      refuse = false;
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "ACCEPTED_SAME_ATTEMPT",
        ),
      ).toBe(true);
      expect(submitted).toEqual(["ACCEPTED_SAME_ATTEMPT"]);
      expect(
        events.filter((event) => event.type === "challenge_prompt"),
      ).toHaveLength(1);
    });

    test("a stale in-flight ready probe cannot consume the submitted attempt", async () => {
      await open();
      let release: ((value: unknown) => void) | undefined;
      evaluateReply = (command) => {
        if (command.params.contextId !== 91) return;
        if (!release)
          return new Promise((resolve) => {
            release = resolve;
          });
        return { result: { value: rendered } };
      };
      await waitFor(() => release !== undefined, "held ready probe");
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "RACING_CODE_SENTINEL",
        ),
      ).toBe(true);
      release!({ result: { value: "code" } });
      await pause(130);
      expect(
        events.filter((event) => event.type === "challenge_prompt"),
      ).toHaveLength(1);
      expect(submitted).toEqual(["RACING_CODE_SENTINEL"]);
    });

    test("uncertain CDP execution reserves the attempt and redacts failures", async () => {
      await open();
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: 91 };
        if (command.method === "Runtime.callFunctionOn")
          throw new Error("UNKNOWN_CODE_SENTINEL");
      };
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "UNKNOWN_CODE_SENTINEL",
        ),
      ).toBe(false);
      expect(
        await handle.submitChallengeCode("buyer-target", "SECOND_SEND"),
      ).toBe(false);
      expect(
        stub.commands.filter((c) => c.method === "Runtime.callFunctionOn")
          .length,
      ).toBe(1);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
        "UNKNOWN_CODE_SENTINEL",
      );
    });

    test("CDP exception details reserve an uncertain submitted attempt", async () => {
      await open();
      formReply = (command) => {
        if (command.method === "Page.createIsolatedWorld")
          return { executionContextId: 91 };
        if (command.method === "Runtime.callFunctionOn")
          return {
            exceptionDetails: { text: "ASYNC_HANDLER_CODE_SENTINEL" },
            result: { type: "undefined" },
          };
      };
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "EXCEPTION_CODE_SENTINEL",
        ),
      ).toBe(false);
      expect(
        await handle.submitChallengeCode(
          "buyer-target",
          "REPEATED_EXCEPTION_CODE",
        ),
      ).toBe(false);
      expect(
        stub.commands.filter((c) => c.method === "Runtime.callFunctionOn")
          .length,
      ).toBe(1);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
        "EXCEPTION_CODE_SENTINEL",
      );
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
        "ASYNC_HANDLER_CODE_SENTINEL",
      );
    });

    test("code-bearing CDP failures never escape into errors, events or logger", async () => {
      await open();
      formReply = (command) => {
        if (command.method === "Runtime.callFunctionOn")
          throw new Error("ERROR_CODE_SENTINEL");
        return { executionContextId: 91 };
      };
      expect(
        await handle.submitChallengeCode("buyer-target", "ERROR_CODE_SENTINEL"),
      ).toBe(false);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
        "ERROR_CODE_SENTINEL",
      );
    });
  });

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

  test("late receipt cannot beat a delayed timeout callback", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await post("start", `creq=${SENTINEL}`);
    await waitFor(() => events.length === 1, "start delivery");
    const clock = jest.spyOn(performance, "now").mockReturnValue(181);
    try {
      await post("late-end", `cres=${SENTINEL}`, MERCHANT);
      await pause(20);
      expect(events.some((event) => event.type === "challenge_ended")).toBe(
        false,
      );
      jest.advanceTimersByTime(180);
      await waitFor(() => events.length === 2, "original timeout");
      expect(events[1].type).toBe("challenge_timeout");
    } finally {
      clock.mockRestore();
    }
  });

  test.each(["3ds2-server", "3ds2-acs", "3ds1"])(
    "%s duplicate old response cannot close a newer challenge",
    async (protocol) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      const body = (end: boolean, id: string) => {
        if (protocol === "3ds1")
          return new URLSearchParams({
            [end ? "PaRes" : "PaReq"]: SENTINEL,
            MD: id,
          }).toString();
        const key =
          protocol === "3ds2-server" ? "threeDSServerTransID" : "acsTransID";
        return new URLSearchParams({
          [end ? "cres" : "creq"]: Buffer.from(
            JSON.stringify({ [key]: id }),
          ).toString("base64url"),
        }).toString();
      };
      await post("A-start", body(false, "PRIVATE_A_ID"));
      await post("A-end", body(true, "PRIVATE_A_ID"), MERCHANT);
      await post("B-start", body(false, "PRIVATE_B_ID"));
      await waitFor(() => events.length === 3, "second challenge");
      await post("A-duplicate", body(true, "PRIVATE_A_ID"), MERCHANT);
      await pause(20);
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_ended",
        "challenge",
      ]);
      await post("B-end", body(true, "PRIVATE_B_ID"), MERCHANT);
      await waitFor(() => events.length === 4, "matching response");
      expect(events[3].type).toBe("challenge_ended");
      expect(JSON.stringify([events, warn.mock.calls])).not.toMatch(
        /PRIVATE_[AB]_ID/,
      );
    },
  );

  test.each(["server", "acs", "disjoint"])(
    "3ds2 %s correlation conflict cannot end the challenge",
    async (conflict) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      const body = (end: boolean, payload: Record<string, string>) =>
        new URLSearchParams({
          [end ? "cres" : "creq"]: Buffer.from(
            JSON.stringify(payload),
          ).toString("base64url"),
        }).toString();
      const expected = {
        threeDSServerTransID: "PRIVATE_SERVER_ID",
        acsTransID: "PRIVATE_ACS_ID",
      };
      await post(
        "start",
        body(
          false,
          conflict === "disjoint"
            ? { threeDSServerTransID: expected.threeDSServerTransID }
            : expected,
        ),
      );
      await waitFor(() => events.length === 1, "start delivery");
      const response =
        conflict === "disjoint"
          ? { acsTransID: expected.acsTransID }
          : {
              ...expected,
              [conflict === "server" ? "threeDSServerTransID" : "acsTransID"]:
                "PRIVATE_CONFLICT_ID",
            };
      await post("conflicting-end", body(true, response), MERCHANT);
      await pause(20);
      expect(events.map((event) => event.type)).toEqual(["challenge"]);
      await post("matching-end", body(true, expected), MERCHANT);
      await waitFor(() => events.length === 2, "matching response");
      expect(events[1].type).toBe("challenge_ended");
      expect(JSON.stringify([events, warn.mock.calls])).not.toMatch(
        /PRIVATE_(SERVER|ACS|CONFLICT)_ID/,
      );
    },
  );

  test.each(["start", "response"])(
    "missing %s correlation retains opaque ACS fallback",
    async (missing) => {
      const encoded = Buffer.from(
        JSON.stringify({ threeDSServerTransID: "PRIVATE_SERVER_ID" }),
      ).toString("base64url");
      await post(
        "start",
        new URLSearchParams({
          creq: missing === "start" ? SENTINEL : encoded,
        }).toString(),
      );
      await post(
        "end",
        new URLSearchParams({
          cres: missing === "response" ? SENTINEL : encoded,
        }).toString(),
        MERCHANT,
      );
      await waitFor(() => events.length === 2, "opaque ACS completion");
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_ended",
      ]);
      expect(JSON.stringify([events, warn.mock.calls])).not.toContain(
        "PRIVATE_SERVER_ID",
      );
    },
  );

  test("a successful response after a failed end still completes the original challenge", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("failed-end");
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start delivery");
      jest.advanceTimersByTime(50);
      await post("failed-end", `cres=${SENTINEL}`, MERCHANT);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () =>
          stub.commands.some(
            (command) => command.method === "Fetch.failRequest",
          ),
        "failed response fallback",
      );
      await pause(20);
      jest.advanceTimersByTime(50);
      await post("successful-end", `cres=${SENTINEL}`, MERCHANT);
      await pause(20);
      expect(events.map((event) => event.type)).toEqual([
        "challenge",
        "challenge_ended",
      ]);
      jest.advanceTimersByTime(180);
      await pause(20);
      expect(events).toHaveLength(2);
    } finally {
      held.acknowledge();
    }
  });

  test("a failed timely response cannot let a late successful response beat timeout", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("failed-end");
    let clock: jest.SpyInstance | undefined;
    try {
      await post("start", `creq=${SENTINEL}`);
      await waitFor(() => events.length === 1, "start delivery");
      jest.advanceTimersByTime(50);
      await post("failed-end", `cres=${SENTINEL}`, MERCHANT);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () =>
          stub.commands.some(
            (command) => command.method === "Fetch.failRequest",
          ),
        "failed response fallback",
      );
      await pause(20);
      clock = jest.spyOn(performance, "now").mockReturnValue(181);
      await post("late-successful-end", `cres=${SENTINEL}`, MERCHANT);
      await pause(20);
      expect(events.map((event) => event.type)).toEqual(["challenge"]);
      jest.advanceTimersByTime(130);
      await waitFor(() => events.length === 2, "original timeout");
      expect(events[1].type).toBe("challenge_timeout");
    } finally {
      clock?.mockRestore();
      held.acknowledge();
    }
  });

  test("a continued second start survives an unconfirmed first start failure", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const held = holdContinuation("failed-start");
    try {
      await post("failed-start", `creq=${SENTINEL}`);
      jest.advanceTimersByTime(50);
      await post("successful-start", `creq=${SENTINEL}`);
      held.reject(new Error("continuation refused"));
      await waitFor(
        () =>
          stub.commands.some(
            (command) => command.method === "Fetch.failRequest",
          ),
        "failed start fallback",
      );
      await pause(20);
      expect(events.map((event) => event.type)).toEqual(["challenge"]);
      jest.advanceTimersByTime(130);
      await pause(20);
      expect(events).toHaveLength(1);
      jest.advanceTimersByTime(50);
      await waitFor(
        () => events.length === 2,
        "second start original deadline",
      );
      expect(events[1].type).toBe("challenge_timeout");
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
      await waitFor(() => events.length >= 1, "delivery after failed start");
      jest.advanceTimersByTime(180);
      await waitFor(() => events.length === 2, "newer challenge timeout");
      expect(events).toEqual([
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
    "response without identity falls back to per-page matching: %s",
    async (field) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
      await post("start", correlatedForm(field, false, "A"));
      await waitFor(() => events.length === 1, "identified start");
      await post(
        "unidentified-end",
        `${field === "MD" ? "PaRes" : "cres"}=${SENTINEL}`,
        MERCHANT + PATH,
      );
      await waitFor(() => events.length === 2, "fallback end");
      expect(events[1]).toEqual({ type: "challenge_ended", origin: MERCHANT });
      jest.advanceTimersByTime(180);
      await pause(20);
      expect(events).toHaveLength(2);
    },
  );

  test.each([
    [{ threeDSServerTransID: "server" }, true],
    [{ acsTransID: "acs" }, true],
    [{ threeDSServerTransID: "server", acsTransID: "acs" }, true],
    [{ threeDSServerTransID: "server", acsTransID: "other" }, false],
    [{ threeDSServerTransID: "other", acsTransID: "acs" }, false],
    [{ unrelated: "server" }, true],
    [{ threeDSServerTransID: 123 }, true],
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
