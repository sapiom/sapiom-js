import {
  assertBeforeSubmit,
  checkBeforeSubmit,
  SubmitMismatchError,
  type ApprovedCheckout,
} from "./index";

const approved: ApprovedCheckout = {
  total: { amount: "13.59", currency: "EUR" },
  last4: "4242",
};

describe("checkBeforeSubmit through public exports", () => {
  test.each([
    ["13,59 €", "13.59", "EUR"],
    ["€13.59", "13.59", "EUR"],
    ["EUR 13,59", "13.59", "EUR"],
    ["13.59 EUR", "13.59", "EUR"],
    ["1 234,56 €", "1234.56", "EUR"],
    ["1\u00a0234,56 €", "1234.56", "EUR"],
    ["1\u202f234,56 €", "1234.56", "EUR"],
    ["1.234,56 €", "1234.56", "EUR"],
    ["$1,234.56", "1234.56", "USD"],
    ["US$1,234.56", "1234.56", "USD"],
    ["¥1,235", "1235", "JPY"],
    ["Total : 13,59 €", "13.59", "EUR"],
    ["KWD 1.234", "1.234", "KWD"],
    ["£13.59", "13.59", "GBP"],
    ["¥13.59", "13.59", "CNY"],
    ["$13.59", "13.59", "CAD"],
    ["EUR 9007199254740993.59", "9007199254740993.59", "EUR"],
  ])("accepts %s", (totalText, amount, currency) => {
    expect(
      checkBeforeSubmit({ total: { amount, currency } }, { totalText }),
    ).toEqual({ ok: true });
  });

  test.each([
    ["13,60 €", "total"],
    ["13.59 USD", "currency"],
    ["$13.59", "currency"],
    ["13.59", "currency"],
    ["13.59 EUR and 14.59 EUR", "total"],
    ["13.591 EUR", "total"],
    ["13.59 EUR USD", "currency"],
    ["13.59 EUR $", "currency"],
    ["13.59 13.60 EUR", "total"],
  ])("rejects %s on %s", (totalText, field) => {
    expect(
      checkBeforeSubmit({ total: approved.total }, { totalText }),
    ).toMatchObject({
      ok: false,
      mismatches: expect.arrayContaining([expect.objectContaining({ field })]),
    });
  });

  test("rejects euro symbol for USD", () => {
    expect(
      checkBeforeSubmit(
        { total: { amount: "13.59", currency: "USD" } },
        { totalText: "13,59 €" },
      ),
    ).toEqual({
      ok: false,
      mismatches: [{ field: "currency", expected: "USD", seen: "EUR" }],
    });
  });

  test("reports ambiguous amounts without raw text", () => {
    expect(
      checkBeforeSubmit(
        { total: approved.total },
        {
          totalText: "private label 13.59 EUR and 14.59 EUR",
        },
      ),
    ).toEqual({
      ok: false,
      mismatches: [
        { field: "total", expected: "13.59 EUR", seen: "ambiguous" },
      ],
    });
  });

  test.each([
    ["JPY", "1235", "¥1,236"],
    ["KWD", "1.234", "KWD 1.235"],
  ])("rejects a one-minor-unit change in %s", (currency, amount, totalText) => {
    expect(
      checkBeforeSubmit({ total: { amount, currency } }, { totalText }),
    ).toMatchObject({
      ok: false,
      mismatches: [expect.objectContaining({ field: "total" })],
    });
  });

  test("allows repeated equal amounts", () => {
    expect(
      checkBeforeSubmit(
        { total: approved.total },
        {
          totalText: "13.59 EUR (13,59 €)",
        },
      ),
    ).toEqual({ ok: true });
  });

  test("US$ specifically requires USD", () => {
    expect(
      checkBeforeSubmit(
        { total: { amount: "13.59", currency: "CAD" } },
        {
          totalText: "US$13.59",
        },
      ),
    ).toEqual({
      ok: false,
      mismatches: [{ field: "currency", expected: "CAD", seen: "USD" }],
    });
  });

  test.each(["Visa •••• 4242", "se terminant par 4242", "ending in 4242"])(
    "accepts card suffix %s",
    (cardText) => {
      expect(
        checkBeforeSubmit(approved, { totalText: "13,59 €", cardText }),
      ).toEqual({ ok: true });
    },
  );

  test.each([
    ["Visa •••• 1234", "1234"],
    [undefined, "missing"],
    ["Visa", "missing"],
    ["4242 and 1234", "ambiguous"],
    ["Visa 4242 trailing words", "missing"],
    ["Visa 14242", "missing"],
  ])("rejects card %s", (cardText, seen) => {
    expect(
      checkBeforeSubmit(approved, { totalText: "13,59 €", cardText }),
    ).toEqual({
      ok: false,
      mismatches: [{ field: "last4", expected: "4242", seen }],
    });
  });

  test("PAN never appears in result or thrown error", () => {
    const pan = "4242424242424242";
    const seen = { totalText: "13,59 €", cardText: `Visa ${pan} 4242` };
    const result = checkBeforeSubmit(approved, seen);
    expect(result).toEqual({
      ok: false,
      mismatches: [{ field: "last4", expected: "4242", seen: "unsafe" }],
    });
    expect(JSON.stringify(result)).not.toContain(pan);
    try {
      assertBeforeSubmit(approved, seen);
      throw new Error("Expected mismatch");
    } catch (error) {
      expect(error).toBeInstanceOf(SubmitMismatchError);
      expect((error as SubmitMismatchError).mismatches).toEqual(
        result.ok ? [] : result.mismatches,
      );
      expect(String(error)).not.toContain(pan);
      expect(JSON.stringify(error)).not.toContain(pan);
    }
  });

  test("assert accepts a matching checkout", () => {
    expect(() =>
      assertBeforeSubmit(approved, {
        totalText: "13,59 €",
        cardText: "Visa •••• 4242",
      }),
    ).not.toThrow();
  });
});
