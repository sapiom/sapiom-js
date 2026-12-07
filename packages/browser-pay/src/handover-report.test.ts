import { readFileSync } from "node:fs";
import path from "node:path";

import type { CdpConnection } from "./cdp";
import {
  assembleHandoverReport,
  HandoverEvidence,
  hostOf,
  MAX_FRAME_HOSTS,
  MAX_SCRIPT_HOSTS,
} from "./handover-report";

/** 125 characters, so a two-letter top-level label makes a 128-character host. */
/** Evidence whose placeholder was typed in a frame of `origin`, with `frames` attached. */
function typedIn(
  origin: string,
  frames: { type: string; url: string }[] = [],
): HandoverEvidence {
  const evidence = new HandoverEvidence();
  const connection = {
    send: async () => ({ result: { type: "string", value: origin } }),
  } as unknown as CdpConnection;
  evidence.noteTyped(
    connection,
    { sessionId: "s", type: "page", url: "about:blank" },
    1,
    frames,
  );
  return evidence;
}

const LONG_LABELS = `${"a".repeat(63)}.${"b".repeat(61)}`;

describe("hostOf", () => {
  it.each([
    ["https://shop.example/checkout?cart=1#pay", "shop.example"],
    ["https://Shop.EXAMPLE:8443/Checkout", "shop.example"],
    ["http://user:secret@pay.psp.example/v1", "pay.psp.example"],
    ["https://xn--bcher-kva.example/", "xn--bcher-kva.example"],
    ["https://bücher.example/", "xn--bcher-kva.example"],
    ["https://203.0.113.7:9000/", "203.0.113.7"],
  ])("keeps only the lowercase hostname of %s", (url, host) => {
    expect(hostOf(url)).toBe(host);
  });

  it.each([
    ["a host of 129 characters", `https://${LONG_LABELS}.abc/x`],
    [
      "a host spelling out a card number",
      "https://4242-4242.4242-4242.example/",
    ],
    ["an IPv6 host", "https://[2001:db8::1]/"],
    ["a blank frame", "about:blank"],
    ["a srcdoc frame", "about:srcdoc"],
    ["an extension page", "chrome-extension://abcdefghijklmnop/page.html"],
    ["a blob URL", "blob:https://shop.example/0a1b2c"],
    ["a data URL", "data:text/html,<p>4242424242424242</p>"],
    ["a bare host", "shop.example"],
    ["an empty string", ""],
    ["nothing", undefined],
  ])("drops %s", (_name, url) => {
    expect(hostOf(url)).toBeUndefined();
  });

  it("measures the 128-character limit on the hostname alone", () => {
    expect(`${LONG_LABELS}.ab`).toHaveLength(128);
    expect(hostOf(`https://${LONG_LABELS}.ab:8443/x`)).toBe(
      `${LONG_LABELS}.ab`,
    );
    expect(`${LONG_LABELS}.abc`).toHaveLength(129);
    expect(hostOf(`https://${LONG_LABELS}.abc/`)).toBeUndefined();
  });
});

describe("assembleHandoverReport", () => {
  const packageVersion = (
    JSON.parse(
      readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
    ) as { version: string }
  ).version;

  it("builds the report with this package's version", () => {
    expect(
      assembleHandoverReport({
        injectionRef: "inj_report",
        typedFrameHost: "pay.psp.example",
        frameHosts: ["shop.example", "pay.psp.example"],
        scriptHosts: ["js.psp.example"],
      }),
    ).toStrictEqual({
      injectionRef: "inj_report",
      reason: "placeholder_not_sent",
      typedFrameHost: "pay.psp.example",
      frameHosts: ["shop.example", "pay.psp.example"],
      scriptHosts: ["js.psp.example"],
      sdkVersion: packageVersion,
    });
  });

  it("dedupes, lowercases, and drops whatever is not a hostname", () => {
    const report = assembleHandoverReport({
      injectionRef: "inj_report",
      typedFrameHost: "Pay.PSP.example",
      frameHosts: [
        "shop.example",
        undefined,
        "SHOP.example",
        "https://shop.example/checkout",
        "shop.example:8443",
        "shop.example/checkout",
        "shop.example?cart=1",
        "",
        `${LONG_LABELS}.abc`,
        "pay.psp.example",
      ],
      scriptHosts: [
        "js.psp.example",
        "js.psp.example",
        "4242 4242",
        "x_y.z",
        "4242424242424242.example",
      ],
    });
    expect(report?.typedFrameHost).toBe("pay.psp.example");
    expect(report?.frameHosts).toStrictEqual([
      "shop.example",
      "pay.psp.example",
    ]);
    expect(report?.scriptHosts).toStrictEqual(["js.psp.example"]);
  });

  it("caps frame hosts at 16 and script hosts at 48, keeping the first seen", () => {
    const many = Array.from({ length: 60 }, (_, index) => `h${index}.example`);
    const report = assembleHandoverReport({
      injectionRef: "inj_report",
      typedFrameHost: "pay.psp.example",
      frameHosts: many,
      scriptHosts: many,
    });
    expect(report?.frameHosts).toStrictEqual(many.slice(0, MAX_FRAME_HOSTS));
    expect(report?.scriptHosts).toStrictEqual(many.slice(0, MAX_SCRIPT_HOSTS));
    expect(MAX_FRAME_HOSTS).toBe(16);
    expect(MAX_SCRIPT_HOSTS).toBe(48);
  });

  it("names the top page when the typed frame has no host of its own", () => {
    expect(
      assembleHandoverReport({
        injectionRef: "inj_report",
        typedFrameHost: undefined,
        frameHosts: ["shop.example", "pay.psp.example"],
        scriptHosts: [],
      })?.typedFrameHost,
    ).toBe("shop.example");
  });

  it("builds nothing when no host is known", () => {
    expect(
      assembleHandoverReport({
        injectionRef: "inj_report",
        typedFrameHost: "https://pay.psp.example/",
        frameHosts: [undefined, "about:blank"],
        scriptHosts: ["js.psp.example"],
      }),
    ).toBeUndefined();
  });
});

describe("HandoverEvidence script hosts", () => {
  async function scriptHosts(evidence: HandoverEvidence): Promise<string[]> {
    let hosts: string[] = [];
    await evidence.report(
      {
        async relay() {
          throw new Error("unexpected relay");
        },
        async handoverReport(report) {
          hosts = report.scriptHosts;
          return { recorded: true };
        },
      },
      "inj_report",
      [],
      1_000,
    );
    return hosts;
  }

  const paused = (resourceType: unknown, url: unknown) => ({
    requestId: "r",
    resourceType,
    request: { url, method: "GET", headers: {} },
  });

  it("keeps the hostname of Script requests only", async () => {
    const evidence = typedIn("https://shop.example");
    evidence.noteRequest(
      paused("Script", "https://JS.psp.example:444/v3/sdk.js?key=k"),
    );
    evidence.noteRequest(paused("Script", "https://js.psp.example/other.js"));
    evidence.noteRequest(paused("XHR", "https://api.shop.example/cart"));
    evidence.noteRequest(paused("Document", "https://shop.example/"));
    evidence.noteRequest(paused(undefined, "https://none.example/a.js"));
    evidence.noteRequest(paused("Script", "blob:https://shop.example/0a1b"));
    evidence.noteRequest(paused("Script", 7));
    evidence.noteRequest({ resourceType: "Script" });
    evidence.noteRequest(undefined);
    expect(await scriptHosts(evidence)).toStrictEqual(["js.psp.example"]);
  });

  it("stops at 48 hosts", async () => {
    const evidence = typedIn("https://shop.example");
    for (let index = 0; index < 60; index++) {
      evidence.noteRequest(paused("Script", `https://h${index}.example/a.js`));
    }
    const hosts = await scriptHosts(evidence);
    expect(hosts).toHaveLength(48);
    expect(hosts[47]).toBe("h47.example");
  });
});

describe("HandoverEvidence report", () => {
  const hanging = {
    async relay(): Promise<never> {
      throw new Error("unexpected relay");
    },
    handoverReport: () => new Promise<never>(() => {}),
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ["5 seconds", 25_000, 5_000],
    ["the attempt timeout when it is shorter", 1_200, 1_200],
  ])("waits at most %s for the relay", async (_name, timeoutMs, waited) => {
    jest.useFakeTimers();
    const evidence = typedIn("https://shop.example");
    let settled: unknown;
    void evidence.report(hanging, "inj_report", [], timeoutMs).then((event) => {
      settled = event;
    });
    await jest.advanceTimersByTimeAsync(waited - 1);
    expect(settled).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toStrictEqual({
      type: "not_sent",
      url: "https://shop.example",
      reported: false,
    });
  });

  it("reports nothing when nothing was typed, or a request was held", async () => {
    const handoverReport = jest.fn();
    const relay = { ...hanging, handoverReport };
    await expect(
      new HandoverEvidence().report(relay, "inj_report", [], 1_000),
    ).resolves.toBeUndefined();
    const evidence = typedIn("https://shop.example");
    evidence.held = true;
    await expect(
      evidence.report(relay, "inj_report", [], 1_000),
    ).resolves.toBeUndefined();
    expect(handoverReport).not.toHaveBeenCalled();
  });

  it("asks nothing of the relay when no host is known", async () => {
    const evidence = typedIn("null");
    const handoverReport = jest.fn();
    await expect(
      evidence.report(
        { ...hanging, handoverReport },
        "inj_report",
        [{ type: "page", url: "about:blank" }],
        1_000,
      ),
    ).resolves.toStrictEqual({
      type: "not_sent",
      url: "about:blank",
      reported: false,
    });
    expect(handoverReport).not.toHaveBeenCalled();
  });

  it("does not name the top page for a typed frame whose own host may not be reported", async () => {
    const evidence = typedIn("https://4242-4242.4242-4242.example", [
      { type: "page", url: "https://shop.example/checkout" },
    ]);
    const handoverReport = jest.fn();
    await expect(
      evidence.report({ ...hanging, handoverReport }, "inj_report", [], 1_000),
    ).resolves.toStrictEqual({
      type: "not_sent",
      url: "https://4242-4242.4242-4242.example",
      reported: false,
    });
    expect(handoverReport).not.toHaveBeenCalled();
  });

  it("counts the wait for the typed frame's origin against the same deadline", async () => {
    jest.useFakeTimers();
    const evidence = new HandoverEvidence();
    const connection = {
      send: () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                result: { type: "string", value: "https://shop.example" },
              }),
            2_000,
          );
        }),
    } as unknown as CdpConnection;
    evidence.noteTyped(
      connection,
      { sessionId: "s", type: "page", url: "about:blank" },
      1,
      [],
    );
    let settled: unknown;
    void evidence.report(hanging, "inj_report", [], 25_000).then((event) => {
      settled = event;
    });
    await jest.advanceTimersByTimeAsync(4_999);
    expect(settled).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toMatchObject({ type: "not_sent", reported: false });
  });

  it("lists the frames attached when the number was typed, then those at detach, pages first", async () => {
    const evidence = typedIn("https://pay.psp.example", [
      { type: "iframe", url: "https://pay.psp.example/fields" },
      { type: "page", url: "https://shop.example/checkout" },
      { type: "iframe", url: "about:blank" },
    ]);
    evidence.noteTyped(
      {} as CdpConnection,
      { sessionId: "later", type: "page", url: "https://later.example/" },
      2,
      [{ type: "page", url: "https://later.example/" }],
    );
    const handoverReport = jest.fn().mockResolvedValue({ recorded: true });
    await evidence.report(
      { ...hanging, handoverReport },
      "inj_report",
      [
        { type: "iframe", url: "https://3ds.bank.example/challenge" },
        { type: "page", url: "https://shop.example/order/failed" },
      ],
      1_000,
    );
    expect(handoverReport.mock.calls[0][0]).toMatchObject({
      typedFrameHost: "pay.psp.example",
      frameHosts: ["shop.example", "pay.psp.example", "3ds.bank.example"],
    });
  });
});
