import { VERSION } from "./_generated/version.js";
import type { CdpConnection } from "./cdp.js";
import type { HandoverReport } from "./contract.js";
import { isRecord } from "./guards.js";
import type { PaymentRelay } from "./relay.js";
import { typedFrameUrl } from "./typed-watch.js";

export const MAX_FRAME_HOSTS = 16;
export const MAX_SCRIPT_HOSTS = 48;
const REPORT_TIMEOUT_MS = 5_000;

/** The backend refuses a report holding a host outside this shape. */
const HOST = /^[a-z0-9.-]{1,128}$/;

/** A page chooses its hostnames, so one could spell out a card number. */
function isReportable(host: string): boolean {
  return HOST.test(host) && !/\d{13,}/.test(host.replace(/[.-]/g, ""));
}

/** The lowercase hostname of an http(s) URL, or `undefined` when the report may not carry it. */
export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    return isReportable(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

function hasHttpHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "https:" || protocol === "http:") && hostname !== "";
  } catch {
    return false;
  }
}

function hostList(hosts: Iterable<string | undefined>, max: number): string[] {
  const out = new Set<string>();
  for (const value of hosts) {
    const host = value?.toLowerCase();
    if (host !== undefined && isReportable(host) && out.size < max) {
      out.add(host);
    }
  }
  return [...out];
}

/**
 * Builds the report from hostnames. Anything that is not a hostname of the
 * accepted shape is dropped here, whatever the caller passed. A typed frame
 * with no host of its own (a blank frame) is reported as the first frame
 * host, the top page; with no host at all there is nothing to report.
 */
export function assembleHandoverReport(evidence: {
  injectionRef: string;
  typedFrameHost: string | undefined;
  frameHosts: Iterable<string | undefined>;
  scriptHosts: Iterable<string | undefined>;
}): HandoverReport | undefined {
  const frameHosts = hostList(evidence.frameHosts, MAX_FRAME_HOSTS);
  const typedFrameHost =
    hostList([evidence.typedFrameHost], 1)[0] ?? frameHosts[0];
  if (typedFrameHost === undefined) return undefined;
  return {
    injectionRef: evidence.injectionRef,
    reason: "placeholder_not_sent",
    typedFrameHost,
    frameHosts,
    scriptHosts: hostList(evidence.scriptHosts, MAX_SCRIPT_HOSTS),
    sdkVersion: VERSION,
  };
}

interface Frame {
  type: string;
  url: string;
}

function frameUrls(frames: Iterable<Frame>): string[] {
  const pages: string[] = [];
  const iframes: string[] = [];
  for (const frame of frames) {
    (frame.type === "page" ? pages : iframes).push(frame.url);
  }
  return [...pages, ...iframes];
}

/** What one attach saw that decides whether, and what, `detach()` reports. */
export class HandoverEvidence {
  held = false;
  private typed: Promise<string> | undefined;
  private typedFrames: string[] = [];
  private readonly scriptHosts = new Set<string>();

  /** Takes a `Fetch.requestPaused` event's params. */
  noteRequest(params: unknown): void {
    if (!isRecord(params) || params.resourceType !== "Script") return;
    if (this.scriptHosts.size >= MAX_SCRIPT_HOSTS) return;
    const url = isRecord(params.request) ? params.request.url : undefined;
    const host = typeof url === "string" ? hostOf(url) : undefined;
    if (host !== undefined) this.scriptHosts.add(host);
  }

  /**
   * Only the first typed frame counts. The frames are kept as they are now:
   * a checkout that fails often navigates, or is closed, before `detach()`.
   */
  noteTyped(
    connection: CdpConnection,
    session: Frame & { sessionId: string },
    contextId: number,
    frames: Iterable<Frame>,
  ): void {
    if (this.typed) return;
    this.typedFrames = frameUrls(frames);
    this.typed = typedFrameUrl(connection, session, contextId);
  }

  /**
   * The `not_sent` event when the number was typed and no request was held,
   * after asking the relay to record the report. Never throws.
   */
  async report(
    relay: PaymentRelay,
    injectionRef: string,
    frames: Iterable<Frame>,
    timeoutMs: number,
  ): Promise<{ type: "not_sent"; url: string; reported: boolean } | undefined> {
    if (this.held || !this.typed) return undefined;
    const deadline = Date.now() + Math.min(timeoutMs, REPORT_TIMEOUT_MS);
    const url = await this.typed;
    const typedFrameHost = hostOf(url);
    // A typed frame whose host may not be reported must not be reported as
    // the top page: only a frame with no http(s) host falls back to it.
    const report =
      typedFrameHost === undefined && hasHttpHost(url)
        ? undefined
        : assembleHandoverReport({
            injectionRef,
            typedFrameHost,
            frameHosts: [...this.typedFrames, ...frameUrls(frames)].map(hostOf),
            scriptHosts: this.scriptHosts,
          });
    const reported =
      report !== undefined &&
      (await send(relay, report, Math.max(0, deadline - Date.now())));
    return { type: "not_sent", url, reported };
  }
}

async function send(
  relay: PaymentRelay,
  report: HandoverReport,
  timeoutMs: number,
): Promise<boolean> {
  if (typeof relay.handoverReport !== "function") return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      relay.handoverReport(report, { signal: controller.signal }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
