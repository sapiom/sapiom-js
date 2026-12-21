import { CdpConnection } from "./cdp.js";
import { type RelayedHttpResponse } from "./contract.js";
import { textHoldsPlaceholderNumber } from "./detect.js";
import { isRecord } from "./guards.js";

// CDP writes the body bytes itself. These headers would describe a different
// representation (gzip, a length from the processor hop) than the bytes we fulfill.
const RESPONSE_HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "content-encoding",
  "content-length",
]);

export interface Session {
  sessionId: string;
  targetId: string;
  type: string;
  url: string;
  parentSessionId?: string;
  fetchEnabled: boolean;
}

export interface PausedRequest {
  url: string;
  method: string;
  headers?: unknown;
  postData?: string;
  hasPostData?: boolean;
  postDataEntries?: { bytes?: string }[];
  networkId?: string;
  frameId?: string;
  resourceType?: string;
}

export type BodyReadFailure =
  | "missing_network_id"
  | "command_failed"
  | "empty_body_reply"
  | "multipart_file_omitted"
  | "text_not_exact";
type PostDataPlan = "inline" | "entries" | "fetch" | "empty";

// The entries' bytes come first: Chrome's inline postData is already decoded, lossily.
export function postDataPlan(request: PausedRequest): PostDataPlan {
  const entries = request.postDataEntries ?? [];
  const complete =
    entries.length > 0 &&
    entries.every(
      (entry) => typeof entry.bytes === "string" && entry.bytes.length > 0,
    );
  if (complete) return "entries";
  if (typeof request.postData === "string" && request.postData.length > 0) {
    return "inline";
  }
  if (entries.length > 0 || request.hasPostData) return "fetch";
  return "empty";
}

/** UTF-8 text of some bytes, and whether it is exactly those bytes. */
function utf8Text(bytes: Buffer): { text: string; exact: boolean } {
  const text = bytes.toString("utf8");
  return { text, exact: Buffer.from(text, "utf8").equals(bytes) };
}

/** Text whose bytes are unknown: a replacement character may stand for bytes lost decoding it. */
function decodedText(text: string): { text: string; exact: boolean } {
  return { text, exact: !text.includes("\uFFFD") };
}

export async function readBody(
  connection: CdpConnection,
  sessionId: string,
  request: PausedRequest,
  reportFailure: (reason: BodyReadFailure) => void,
): Promise<{ text: string; exact: boolean } | undefined> {
  const plan = postDataPlan(request);
  if (plan === "empty") return { text: "", exact: true };
  if (plan === "inline") return decodedText(request.postData ?? "");
  if (plan === "entries") {
    return utf8Text(
      Buffer.concat(
        (request.postDataEntries ?? []).map((entry) =>
          Buffer.from(entry.bytes ?? "", "base64"),
        ),
      ),
    );
  }
  if (!request.networkId) {
    reportFailure("missing_network_id");
    return undefined;
  }
  try {
    const result = await connection.send(
      "Network.getRequestPostData",
      { requestId: request.networkId },
      sessionId,
    );
    const postData = readStringField(result, "postData");
    if (!postData) {
      reportFailure("empty_body_reply");
      return undefined;
    }
    const body =
      isRecord(result) && result.base64Encoded === true
        ? utf8Text(Buffer.from(postData, "base64"))
        : decodedText(postData);
    if (isMultipart(request.headers) && multipartOmitsFileBytes(body.text)) {
      reportFailure("multipart_file_omitted");
      return undefined;
    }
    return body;
  } catch {
    reportFailure("command_failed");
    return undefined;
  }
}

export async function readPageOrigin(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  sessionId: string,
  pageSessionId: string | undefined,
): Promise<string | undefined> {
  if (pageSessionId) {
    const fromPage = await originFromSession(
      connection,
      sessions,
      pageSessionId,
    );
    if (fromPage) return fromPage;
  }
  const ancestors = await connection
    .send(
      "Runtime.evaluate",
      {
        expression:
          "location.ancestorOrigins[location.ancestorOrigins.length - 1]",
        returnByValue: true,
      },
      sessionId,
    )
    .catch(() => null);
  const value = evaluatedString(ancestors);
  if (value && /^https?:\/\//.test(value)) return value;
  return undefined;
}

/**
 * The top-level page's origin and path, read from the page session that gave
 * `pageOrigin`. A frame's `location.ancestorOrigins` has no path, so with no
 * top page the caller leaves `pageUrl` out; so does a page that detached.
 */
export async function readPageUrl(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  pageSessionId: string,
  pageOrigin: string,
  heldNumber: string,
): Promise<string | undefined> {
  if (!sessions.has(pageSessionId)) return undefined;
  const evaluated = await connection
    .send(
      "Runtime.evaluate",
      {
        expression: "location.origin + location.pathname",
        returnByValue: true,
      },
      pageSessionId,
    )
    .catch(() => null);
  const url =
    originAndPath(evaluatedString(evaluated)) ??
    originAndPath(sessions.get(pageSessionId)?.url);
  if (!url || !isPageOrigin(url, pageOrigin)) return undefined;
  return textHoldsPlaceholderNumber(url, heldNumber) ? undefined : url;
}

/** `origin + pathname` of an http(s) URL; query, fragment and userinfo dropped. */
function originAndPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return undefined;
    }
    return url.origin + url.pathname;
  } catch {
    return undefined;
  }
}

async function originFromSession(
  connection: CdpConnection,
  sessions: Map<string, Session>,
  sessionId: string,
): Promise<string | undefined> {
  const evaluated = await connection
    .send(
      "Runtime.evaluate",
      { expression: "location.origin", returnByValue: true },
      sessionId,
    )
    .catch(() => null);
  const value = evaluatedString(evaluated);
  if (value && /^https?:\/\//.test(value)) return value;
  const url = sessions.get(sessionId)?.url;
  if (!url) return undefined;
  try {
    const origin = new URL(url).origin;
    return /^https?:\/\//.test(origin) ? origin : undefined;
  } catch {
    return undefined;
  }
}

export function frameOrigin(
  tree: unknown,
  frameId: string,
): string | undefined {
  if (!isRecord(tree)) return;
  if (
    isRecord(tree.frame) &&
    tree.frame.id === frameId &&
    typeof tree.frame.securityOrigin === "string"
  )
    return tree.frame.securityOrigin;
  if (Array.isArray(tree.childFrames))
    for (const child of tree.childFrames) {
      const origin = frameOrigin(child, frameId);
      if (origin) return origin;
    }
  return;
}

export function frameTreeContains(tree: unknown, targetId: string): boolean {
  if (!isRecord(tree)) return false;
  if (isRecord(tree.frame) && tree.frame.id === targetId) return true;
  return (
    Array.isArray(tree.childFrames) &&
    tree.childFrames.some((child) => frameTreeContains(child, targetId))
  );
}

export function frameTreeUrls(tree: unknown): string[] {
  if (!isRecord(tree)) return [];
  const url = isRecord(tree.frame) ? tree.frame.url : undefined;
  return [
    ...(typeof url === "string" ? [url] : []),
    ...(Array.isArray(tree.childFrames)
      ? tree.childFrames.flatMap(frameTreeUrls)
      : []),
  ];
}

export function topPageSession(
  sessions: Map<string, Session>,
  sessionId: string,
  mode: "strict" | "allow-single-page" = "allow-single-page",
): string | undefined {
  let current: string | undefined = sessionId;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const session = sessions.get(current);
    if (!session) break;
    if (session.type === "page") return current;
    if (!session.parentSessionId) break;
    current = session.parentSessionId;
  }
  if (mode === "strict") return undefined;
  const pages = [...sessions.values()].filter(
    (session) => session.type === "page",
  );
  if (pages.length === 1) return pages[0].sessionId;
  return undefined;
}

export function parseAttachedTarget(value: unknown):
  | {
      sessionId: string;
      waitingForDebugger: boolean;
      targetInfo: { targetId: string; type: string; url: string };
    }
  | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string") return undefined;
  if (!isRecord(value.targetInfo)) return undefined;
  const info = value.targetInfo;
  if (typeof info.targetId !== "string" || typeof info.type !== "string") {
    return undefined;
  }
  return {
    sessionId: value.sessionId,
    waitingForDebugger: value.waitingForDebugger === true,
    targetInfo: {
      targetId: info.targetId,
      type: info.type,
      url: typeof info.url === "string" ? info.url : "",
    },
  };
}

export function parsePaused(
  value: unknown,
): { requestId: string; request: PausedRequest } | undefined {
  if (!isRecord(value) || typeof value.requestId !== "string") return undefined;
  if (!isRecord(value.request)) return undefined;
  const request = value.request;
  return {
    requestId: value.requestId,
    request: {
      url: typeof request.url === "string" ? request.url : "",
      method: typeof request.method === "string" ? request.method : "GET",
      headers: request.headers,
      ...(typeof value.frameId === "string" ? { frameId: value.frameId } : {}),
      ...(typeof value.resourceType === "string"
        ? { resourceType: value.resourceType }
        : {}),
      postData:
        typeof request.postData === "string" ? request.postData : undefined,
      hasPostData: request.hasPostData === true,
      postDataEntries: parsePostDataEntries(request.postDataEntries),
      ...(typeof value.networkId === "string" && value.networkId.length > 0
        ? { networkId: value.networkId }
        : {}),
    },
  };
}

function parsePostDataEntries(
  value: unknown,
): { bytes?: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: { bytes?: string }[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      entries.push({});
      continue;
    }
    entries.push(typeof entry.bytes === "string" ? { bytes: entry.bytes } : {});
  }
  return entries;
}

export function parseTargetInfoChange(
  value: unknown,
): { targetId: string; url: string } | undefined {
  if (!isRecord(value) || !isRecord(value.targetInfo)) return undefined;
  const info = value.targetInfo;
  if (typeof info.targetId !== "string" || typeof info.url !== "string") {
    return undefined;
  }
  return { targetId: info.targetId, url: info.url };
}

function evaluatedString(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.result)) return undefined;
  return typeof value.result.value === "string"
    ? value.result.value
    : undefined;
}

export function readStringField(
  value: unknown,
  key: string,
): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

export function headerValue(headers: unknown, name: string): string {
  const wanted = name.toLowerCase();
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        entry[0].toLowerCase() === wanted
      ) {
        return entry[1];
      }
      if (
        isRecord(entry) &&
        typeof entry.name === "string" &&
        entry.name.toLowerCase() === wanted &&
        typeof entry.value === "string"
      ) {
        return entry.value;
      }
    }
    return "";
  }
  if (isRecord(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted && typeof value === "string") {
        return value;
      }
    }
  }
  return "";
}

function isMultipart(headers: unknown): boolean {
  return headerValue(headers, "content-type")
    .toLowerCase()
    .includes("multipart/");
}

// The retrieved body keeps a file part's filename header and drops its bytes.
function multipartOmitsFileBytes(body: string): boolean {
  return /content-disposition:[^\r\n]*[;\s]filename\s*\*?=/i.test(body);
}

export async function armFetch(
  connection: CdpConnection,
  session: Session,
): Promise<Error | undefined> {
  if (session.fetchEnabled) return;
  try {
    await connection
      .send("Network.enable", {}, session.sessionId)
      .catch(() => {});
    await connection.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "*", requestStage: "Request" }] },
      session.sessionId,
    );
  } catch (error) {
    return error instanceof Error ? error : new Error("CDP command failed");
  }
  session.fetchEnabled = true;
}

/**
 * False when the browser refused to continue and the request was failed
 * instead. With `interceptResponse` this one request pauses again at its
 * answer; every other request stays at the Request stage.
 */
export async function continueRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
  interceptResponse = false,
): Promise<boolean> {
  try {
    await connection.send(
      "Fetch.continueRequest",
      { requestId, ...(interceptResponse ? { interceptResponse } : {}) },
      sessionId,
    );
    return true;
  } catch {
    await failRequest(connection, sessionId, requestId);
    return false;
  }
}

export async function readResponseBody(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
): Promise<string | undefined> {
  try {
    const result = await connection.send(
      "Fetch.getResponseBody",
      { requestId },
      sessionId,
    );
    const body = readStringField(result, "body");
    if (body === undefined) return undefined;
    return isRecord(result) && result.base64Encoded === true
      ? Buffer.from(body, "base64").toString("utf8")
      : body;
  } catch {
    return undefined;
  }
}

/**
 * A pause at the Response stage, which only a request continued with
 * `interceptResponse` reaches. `status` is missing when it failed before an
 * answer.
 */
export function responseStage(
  params: Record<string, unknown>,
): { status?: number; redirect?: boolean } | undefined {
  const status = params.responseStatusCode;
  if (typeof status === "number") {
    return {
      status,
      redirect:
        [301, 302, 303, 307, 308].includes(status) &&
        headerValue(params.responseHeaders, "location").length > 0,
    };
  }
  return params.responseErrorReason !== undefined ? {} : undefined;
}

export async function failRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
): Promise<void> {
  await connection
    .send(
      "Fetch.failRequest",
      { requestId, errorReason: "BlockedByClient" },
      sessionId,
    )
    .catch(() => {});
}

export async function fulfillRequest(
  connection: CdpConnection,
  sessionId: string,
  requestId: string,
  response: RelayedHttpResponse,
): Promise<void> {
  const responseHeaders = [
    ...Object.entries(response.headers).flatMap(([name, value]) => {
      if (RESPONSE_HOP.has(name.toLowerCase())) return [];
      return [{ name, value }];
    }),
    ...(response.setCookies ?? []).map((value) => ({
      name: "Set-Cookie",
      value,
    })),
  ];
  await connection.send(
    "Fetch.fulfillRequest",
    {
      requestId,
      responseCode: response.status,
      responseHeaders,
      body: Buffer.from(response.body, "utf8").toString("base64"),
    },
    sessionId,
  );
}

export function parseTargetInfos(
  value: unknown,
): { targetId: string; type: string; url: string }[] {
  if (!isRecord(value) || !Array.isArray(value.targetInfos)) return [];
  const infos: { targetId: string; type: string; url: string }[] = [];
  for (const entry of value.targetInfos) {
    if (!isRecord(entry)) continue;
    if (typeof entry.targetId !== "string" || typeof entry.type !== "string") {
      continue;
    }
    infos.push({
      targetId: entry.targetId,
      type: entry.type,
      url: typeof entry.url === "string" ? entry.url : "",
    });
  }
  return infos;
}

export function readAttachedSessionId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string") return undefined;
  return value.sessionId.length > 0 ? value.sessionId : undefined;
}

export function isPageOrigin(url: string, pageOrigin: string): boolean {
  try {
    return new URL(url).origin === pageOrigin;
  } catch {
    return false;
  }
}
