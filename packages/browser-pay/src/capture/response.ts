export const MAX_RULE_BYTES = 65_536;

/** Purchase rule lookup failed before the interceptor was ready for card entry. */
export class CaptureRulesError extends Error {
  /** True for timeouts, network failures and HTTP 5xx. Retry attach, not payment. */
  readonly retryable: boolean;

  constructor(retryable: boolean) {
    super(
      retryable
        ? "Could not fetch payment rules. No card was sent. Retry connecting before entering the card."
        : "Browser Pay capture rules unavailable",
    );
    this.retryable = retryable;
    this.name = "CaptureRulesError";
  }
}

export async function readRulesText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new CaptureRulesError(false);
  const bytes = Buffer.alloc(MAX_RULE_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(
            bytes.subarray(0, length),
          );
        } catch {
          throw new CaptureRulesError(false);
        }
      }
      if (value.length > bytes.length - length)
        throw new CaptureRulesError(false);
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
