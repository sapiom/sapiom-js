export interface ApprovedCheckout {
  total: { amount: string; currency: string };
  last4?: string;
}

export interface SeenCheckout {
  totalText: string;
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

function currencyEvidence(text: string, expected: string): string[] {
  const codes = (text.match(/\b[A-Z]{3}\b/g) ?? []).filter(
    (code) => currencyCodes.has(code) || code === expected,
  );
  for (const symbol of text.match(/US\$|€|£|¥|\$/g) ?? []) {
    switch (symbol) {
      case "US$":
        codes.push("USD");
        break;
      case "€":
        codes.push("EUR");
        break;
      case "£":
        codes.push("GBP");
        break;
      case "¥":
        codes.push(["JPY", "CNY"].includes(expected) ? expected : "JPY/CNY");
        break;
      case "$":
        codes.push(dollarCurrencies.has(expected) ? expected : "dollar");
        break;
    }
  }
  return [...new Set(codes)];
}

function minorUnits(decimal: string, exponent: number): bigint | undefined {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimal);
  if (!match || (match[3]?.length ?? 0) > exponent) return undefined;
  const digits = match[2] + (match[3] ?? "").padEnd(exponent, "0");
  return BigInt(match[1] + digits);
}

function parseAmount(token: string, exponent: number): bigint | undefined {
  const compact = token.replace(/[ \u00a0\u202f]/g, "");
  const separators = compact.match(/[.,]/g) ?? [];
  const last = Math.max(compact.lastIndexOf("."), compact.lastIndexOf(","));
  const fractionalDigits = compact.length - last - 1;
  const decimal =
    separators.length > 0 &&
    (new Set(separators).size === 2 ||
      (separators.length === 1 &&
        fractionalDigits === exponent &&
        exponent > 0) ||
      fractionalDigits !== 3);
  const whole = decimal ? compact.slice(0, last) : compact;
  if (
    !/^-?\d+$/.test(whole) &&
    !/^-?\d{1,3}([.,])\d{3}(?:\1\d{3})*$/.test(whole)
  ) {
    return undefined;
  }
  const normalized =
    whole.replace(/[.,]/g, "") + (decimal ? `.${compact.slice(last + 1)}` : "");
  return minorUnits(normalized, exponent);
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
  const tokens =
    seen.totalText.match(
      /-?\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)*/g,
    ) ?? [];
  const amounts = tokens.map((token) => parseAmount(token, exponent));
  const distinct = new Set(amounts.map((amount) => amount?.toString()));
  if (
    expected === undefined ||
    amounts.length === 0 ||
    distinct.size !== 1 ||
    amounts[0] === undefined ||
    amounts[0] !== expected
  ) {
    mismatches.push({
      field: "total",
      expected:
        expected === undefined
          ? "invalid"
          : formatAmount(expected, exponent, currency),
      seen:
        distinct.size > 1
          ? "ambiguous"
          : amounts[0] === undefined
            ? "missing"
            : formatAmount(amounts[0], exponent, currency),
    });
  }
  const currencies = currencyEvidence(seen.totalText, currency);
  if (currencies.length !== 1 || currencies[0] !== currency) {
    mismatches.push({
      field: "currency",
      expected: currency,
      seen: currencies.length > 1 ? "ambiguous" : (currencies[0] ?? "missing"),
    });
  }
  if (approved.last4 !== undefined) {
    const card = seen.cardText ?? "";
    const groups = card.match(/\d+/g) ?? [];
    const suffixes = groups.filter((group) => group.length === 4);
    const trailing = /(?:^|\D)(\d{4})\s*$/.exec(card)?.[1];
    const last4 = /\d{13,}/.test(card)
      ? "unsafe"
      : suffixes.length > 1
        ? "ambiguous"
        : (trailing ?? "missing");
    if (last4 !== approved.last4 || !/^\d{4}$/.test(approved.last4)) {
      mismatches.push({
        field: "last4",
        expected: /^\d{4}$/.test(approved.last4) ? approved.last4 : "invalid",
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
