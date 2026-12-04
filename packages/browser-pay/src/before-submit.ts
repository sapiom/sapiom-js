export interface ApprovedCheckout {
  total: { amount: string; currency: string };
  last4?: string;
}

export interface SeenCheckout {
  /** Text of the TOTAL element only, not a paragraph containing other amounts. */
  totalText: string;
  /** Text of the card element only, with one trailing last4 and no other digits. */
  cardText?: string;
}

export type SubmitCheck =
  | { ok: true }
  | { ok: false; mismatches: SubmitMismatch[] };

export interface SubmitMismatch {
  field: "total" | "currency" | "last4";
  expected: string;
  seen: string;
}

export class SubmitMismatchError extends Error {
  readonly mismatches: SubmitMismatch[];

  constructor(mismatches: SubmitMismatch[]) {
    super(`Checkout mismatch: ${JSON.stringify(mismatches)}`);
    this.name = "SubmitMismatchError";
    this.mismatches = mismatches;
  }
}

const dollarCurrencies = new Set(
  "USD CAD AUD NZD SGD HKD TWD BBD BMD BND BSD BZD FJD GYD JMD KYD LRD NAD SBD SRD TTD XCD ZWL".split(
    " ",
  ),
);
const currencyCodes = new Set(
  (
    Intl as typeof Intl & { supportedValuesOf(key: "currency"): string[] }
  ).supportedValuesOf("currency"),
);

const explicitSymbols: Record<string, string> = {
  US$: "USD",
  CA$: "CAD",
  C$: "CAD",
  A$: "AUD",
  AU$: "AUD",
  NZ$: "NZD",
  HK$: "HKD",
  S$: "SGD",
  MX$: "MXN",
  R$: "BRL",
  "€": "EUR",
  "£": "GBP",
};
const markerPattern = [
  ...currencyCodes,
  ...Object.keys(explicitSymbols),
  "¥",
  "$",
]
  .sort((a, b) => b.length - a.length)
  .map((marker) => marker.replace(/\$/g, "\\$"))
  .join("|");
const totalPattern = new RegExp(
  `^(?:([\\p{L} .']*?(?:\\s+|:\\s*)))?(?:(${markerPattern})\\s*([0-9]+(?:[ .,][0-9]+)*)|([0-9]+(?:[ .,][0-9]+)*)\\s*(${markerPattern}))$`,
  "u",
);

function currencyEvidence(marker: string, expected: string): string {
  if (marker === "¥")
    return ["JPY", "CNY"].includes(expected) ? expected : "JPY/CNY";
  if (marker === "$")
    return dollarCurrencies.has(expected) ? expected : "dollar";
  return explicitSymbols[marker] ?? marker;
}

function hasUnsafeDigits(text: string): boolean {
  return /\p{Nd}(?:[ \u00a0\u202f\-\u2010-\u2015]?\p{Nd}){12}/u.test(text);
}

function minorUnits(decimal: string, exponent: number): bigint | undefined {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimal);
  if (!match || (match[3]?.length ?? 0) > exponent) return undefined;
  const digits = match[2] + (match[3] ?? "").padEnd(exponent, "0");
  return BigInt(match[1] + digits);
}

function parseAmount(token: string, exponent: number): bigint | undefined {
  const separators = token.match(/[.,]/g) ?? [];
  const last = Math.max(token.lastIndexOf("."), token.lastIndexOf(","));
  const fractionalDigits = token.length - last - 1;
  const decimal =
    separators.length > 0 &&
    (new Set(separators).size === 2 ||
      (separators.length === 1 &&
        fractionalDigits === exponent &&
        exponent > 0) ||
      fractionalDigits !== 3);
  const whole = decimal ? token.slice(0, last) : token;
  if (
    !/^(?:[0-9]+|[0-9]{1,3}([ .,])[0-9]{3}(?:\1[0-9]{3})*)$/.test(whole) ||
    (decimal && whole.includes(token[last]))
  )
    return undefined;
  return minorUnits(
    whole.replace(/[ .,]/g, "") + (decimal ? `.${token.slice(last + 1)}` : ""),
    exponent,
  );
}

function formatAmount(
  units: bigint,
  exponent: number,
  currency: string,
): string {
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units)
    .toString()
    .padStart(exponent + 1, "0");
  const amount = exponent
    ? `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`
    : digits;
  return `${sign}${amount} ${currency}`;
}

export function checkBeforeSubmit(
  approved: ApprovedCheckout,
  seen: SeenCheckout,
): SubmitCheck {
  const mismatches: SubmitMismatch[] = [];
  const expectedLast4 = approved.last4?.match(/^[0-9]{4}$/)?.[0] ?? "invalid";
  if (hasUnsafeDigits(seen.totalText)) {
    mismatches.push({ field: "total", expected: "redacted", seen: "unsafe" });
  }
  if (hasUnsafeDigits(seen.cardText ?? "")) {
    mismatches.push({
      field: "last4",
      expected: expectedLast4,
      seen: "unsafe",
    });
  }
  if (mismatches.length) return { ok: false, mismatches };
  const currency = approved.total.currency.toUpperCase();
  if (!currencyCodes.has(currency)) {
    return {
      ok: false,
      mismatches: [{ field: "currency", expected: "invalid", seen: "missing" }],
    };
  }
  const exponent = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits;
  if (exponent === undefined) throw new Error("Currency precision unavailable");
  const expected = minorUnits(approved.total.amount, exponent);
  const match = totalPattern.exec(
    seen.totalText.replace(/[\u00a0\u202f]/g, " ").trim(),
  );
  const supported =
    match !== null &&
    !(match[1]?.match(/\p{L}+/gu) ?? []).some((word) =>
      currencyCodes.has(word.toUpperCase()),
    );
  const amount = supported
    ? parseAmount(match[3] ?? match[4], exponent)
    : undefined;
  if (expected === undefined || amount === undefined || amount !== expected) {
    mismatches.push({
      field: "total",
      expected:
        expected === undefined
          ? "invalid"
          : formatAmount(expected, exponent, currency),
      seen:
        amount === undefined
          ? "unsupported"
          : formatAmount(amount, exponent, currency),
    });
  }
  const marker = supported ? (match[2] ?? match[5]) : undefined;
  const evidence =
    marker === undefined ? "unsupported" : currencyEvidence(marker, currency);
  if (evidence !== currency) {
    mismatches.push({ field: "currency", expected: currency, seen: evidence });
  }
  if (approved.last4 !== undefined) {
    const card = seen.cardText?.trim() ?? "";
    const last4 =
      card === ""
        ? "missing"
        : /\b(?:exp|expiry|expires|expire|valid)\b/i.test(card)
          ? "unsupported"
          : (/^[\p{L}\s•*·.-]*([0-9]{4})$/u.exec(card)?.[1] ?? "unsupported");
    if (last4 !== expectedLast4) {
      mismatches.push({
        field: "last4",
        expected: expectedLast4,
        seen: last4,
      });
    }
  }
  return mismatches.length ? { ok: false, mismatches } : { ok: true };
}

export function assertBeforeSubmit(
  approved: ApprovedCheckout,
  seen: SeenCheckout,
): void {
  const result = checkBeforeSubmit(approved, seen);
  if (!result.ok) throw new SubmitMismatchError(result.mismatches);
}
