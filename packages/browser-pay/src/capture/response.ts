export const MAX_RULE_BYTES = 16_384;
export const RULES_UNAVAILABLE = "Browser Pay capture rules unavailable";

export async function readRulesText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(RULES_UNAVAILABLE);
  const bytes = Buffer.alloc(MAX_RULE_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done)
        return new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, length),
        );
      if (value.length > bytes.length - length)
        throw new Error(RULES_UNAVAILABLE);
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
