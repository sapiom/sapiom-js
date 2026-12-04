import { isRecord } from "./guards.js";

export interface PageLike {
  screenshot(options: { type: "png"; fullPage: false }): Promise<Uint8Array>;
}

/** A page-scoped CDP session, or a connection with an explicit session ID. */
export interface OrderScreenshotCdpPage {
  send(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown>;
}

export type OrderScreenshot =
  | { contentType: "image/png" | "image/jpeg"; data: Uint8Array | string }
  | { page: PageLike | OrderScreenshotCdpPage; sessionId?: string };

export const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

function screenshotBytes(data: unknown): Buffer {
  if (typeof data === "string") {
    if (
      data.length > 4 * Math.ceil(MAX_SCREENSHOT_BYTES / 3) ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    )
      throw new TypeError("Order screenshot requires valid base64");
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) {
      throw new TypeError("Order screenshot requires valid base64");
    }
    return bytes;
  }
  if (!(data instanceof Uint8Array)) {
    throw new TypeError("Order screenshot requires bytes or base64");
  }
  if (data.byteLength > MAX_SCREENSHOT_BYTES) {
    throw new TypeError("Order screenshot exceeds 2 MiB");
  }
  return Buffer.from(data);
}

export async function prepareOrderScreenshot(value: unknown): Promise<{
  contentType: "image/png" | "image/jpeg";
  data: string;
}> {
  if (!isRecord(value)) throw new TypeError("Invalid order screenshot");
  let contentType: unknown = value.contentType;
  let data: unknown = value.data;
  if ("page" in value) {
    const page = value.page;
    if (!isRecord(page)) throw new TypeError("Invalid screenshot page");
    contentType = "image/png";
    try {
      if (typeof page.screenshot === "function") {
        data = await page.screenshot({ type: "png", fullPage: false });
      } else if (typeof page.send === "function") {
        if (
          value.sessionId !== undefined &&
          typeof value.sessionId !== "string"
        ) {
          throw new TypeError("Invalid screenshot session ID");
        }
        const result: unknown = await page.send(
          "Page.captureScreenshot",
          { format: "png" },
          ...(value.sessionId === undefined ? [] : [value.sessionId]),
        );
        data = isRecord(result) ? result.data : undefined;
      } else {
        throw new TypeError("Invalid screenshot page");
      }
    } catch {
      throw new TypeError("Order screenshot capture failed");
    }
  }
  const bytes = screenshotBytes(data);
  // Check only signature, matching contentType, and size. The backend fully
  // decodes and re-encodes images and may reject them with invalid_screenshot.
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg =
    bytes.length >= 3 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255;
  if (
    bytes.length > MAX_SCREENSHOT_BYTES ||
    !(
      (contentType === "image/png" && png) ||
      (contentType === "image/jpeg" && jpeg)
    )
  )
    throw new TypeError("Order screenshot must be PNG or JPEG up to 2 MiB");
  return {
    contentType: contentType as "image/png" | "image/jpeg",
    data: typeof data === "string" ? data : bytes.toString("base64"),
  };
}
