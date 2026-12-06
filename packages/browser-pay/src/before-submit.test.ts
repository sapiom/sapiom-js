import {
  assertBeforeSubmit,
  checkBeforeSubmit,
  SubmitMismatchError,
  type ApprovedCheckout,
  type SeenCheckout,
  type SubmitMismatch,
} from "./index";

const approved: ApprovedCheckout = {
  total: { amount: "13.59", currency: "EUR" },
  last4: "4242",
};

function expectRefusal(
  approval: ApprovedCheckout,
  seen: SeenCheckout,
  field: SubmitMismatch["field"],
  value: string | ReturnType<typeof expect.any> = expect.any(String),
) {
  expect(checkBeforeSubmit(approval, seen)).toMatchObject({
    ok: false,
    mismatches: expect.arrayContaining([
      expect.objectContaining({ field, seen: value }),
    ]),
  });
  expect(() => assertBeforeSubmit(approval, seen)).toThrow(SubmitMismatchError);
}

describe("checkBeforeSubmit through public exports", () => {
  test.each([
    ["$13.59", "USD"],
    ["$13.59", "CAD"],
    ["$13.59", "AUD"],
    ["13.59 $", "NZD"],
    ["¥1,359", "JPY"],
    ["¥13.59", "CNY"],
  ])(
    "bare symbol %s passes for %s, a currency it denotes",
    (totalText, currency) => {
      const amount = currency === "JPY" ? "1359" : "13.59";
      expect(
        checkBeforeSubmit({ total: { amount, currency } }, { totalText }),
      ).toEqual({ ok: true });
    },
  );

  test.each([
    ["$13.59", "EUR"],
    ["$13.59", "GBP"],
    ["$13.59", "MXN"],
    ["$13.59", "BRL"],
    ["$13.59", "JPY"],
    ["¥13.59", "USD"],
    ["¥1,359", "KRW"],
    ["¥13.59", "EUR"],
  ])(
    "bare symbol %s is never a wildcard: refused for %s",
    (totalText, currency) => {
      expectRefusal(
        { total: { amount: "13.59", currency } },
        { totalText },
        "currency",
      );
    },
  );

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
    ["EUR 1,234,567.89", "1234567.89", "EUR"],
    ["EUR 1.234.567,89", "1234567.89", "EUR"],
    ["EUR 1 234 567,89", "1234567.89", "EUR"],
    ["EUR 1,234", "1234", "EUR"],
    ["KWD 1.234", "1.234", "KWD"],
    ["£13.59", "13.59", "GBP"],
    ["¥13.59", "13.59", "CNY"],
    ["$13.59", "13.59", "CAD"],
    ["$13", "13", "AUD"],
    ["¥13", "13", "CNY"],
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
    expectRefusal(
      { total: approved.total },
      { totalText },
      field as SubmitMismatch["field"],
    );
  });

  test("rejects euro symbol for USD", () => {
    expectRefusal(
      { total: { amount: "13.59", currency: "USD" } },
      { totalText: "13,59 €" },
      "currency",
      "EUR",
    );
  });

  test.each([
    ["JPY", "1235", "¥1,236"],
    ["KWD", "1.234", "KWD 1.235"],
  ])("rejects a one-minor-unit change in %s", (currency, amount, totalText) => {
    expectRefusal({ total: { amount, currency } }, { totalText }, "total");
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
    ["Visa", "unsupported"],
    ["4242 and 1234", "unsupported"],
    ["Visa 4242 trailing words", "unsupported"],
    ["Visa 14242", "unsupported"],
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

  test.each([
    ["US$", "USD"],
    ["CA$", "CAD"],
    ["C$", "CAD"],
    ["A$", "AUD"],
    ["AU$", "AUD"],
    ["NZ$", "NZD"],
    ["HK$", "HKD"],
    ["S$", "SGD"],
    ["MX$", "MXN"],
    ["R$", "BRL"],
  ])("explicit prefix %s requires %s", (prefix, currency) => {
    const seen = { totalText: `${prefix}13.59` };
    expect(
      checkBeforeSubmit({ total: { amount: "13.59", currency } }, seen),
    ).toEqual({ ok: true });
    const wrongCurrency = currency === "USD" ? "CAD" : "USD";
    expectRefusal(
      { total: { amount: "13.59", currency: wrongCurrency } },
      seen,
      "currency",
      currency,
    );
  });

  test.each(["USD13.59 EUR", "13.59USD EUR", "EUR13.59USD"])(
    "rejects adjacent conflicting codes %s",
    (totalText) => {
      expectRefusal(
        { total: approved.total },
        { totalText },
        "currency",
        "unsupported",
      );
    },
  );

  test.each([
    ...["-", "−", "－", "‐", "‑", "‒", "–", "—", "―"].flatMap((sign) => [
      `${sign}13,59 €`,
      `${sign} EUR 13.59`,
      `${sign}€13.59`,
    ]),
    "13,59 € + ٤,٩٩ € shipping",
    "١13,59 €",
    "１３.５９ EUR",
    "EUR .59",
    "EUR ,59",
    "13.59 EUR + .59 shipping",
    "Subtotal €13.59 + shipping €13.59",
    "€13.59 + €13.59",
    "€13.59 (13,59 €)",
    "13,59 € TTC",
    "Total 2: 13.59 EUR",
    "Total €: 13.59 EUR",
    "Total+: 13.59 EUR",
    "(13.59 EUR)",
    "EUR 1 23,59",
    "EUR 1.234.56",
    "EUR 1,234,56",
    "EUR 1 234.567,89",
    "EUR 1.234 567,89",
    "EUR 12 34",
    "EUR 13.59 text",
    "EUR 13.59\nprivate",
    "13.59 EUR EUR",
    "EUR 13.59 €",
    ...["-", "−", "－", "‐", "‑", "‒", "–", "—", "―", "+"].flatMap((sign) => [
      `Total: EUR 13,59${sign}`,
      `${sign}13.59 EUR`,
    ]),
  ])("rejects unsupported numeric evidence %s", (totalText) => {
    const amount = /^EUR [.,]59$/.test(totalText) ? "59" : "13.59";
    expectRefusal(
      { total: { amount, currency: "EUR" } },
      { totalText },
      "total",
      "unsupported",
    );
  });

  test.each([
    "04/2042",
    "04-2042",
    "04.2042",
    "expiry 2042",
    "exp 2042",
    "expires 2042",
    "expire 2042",
    "valid 2042",
    "expiry 04/42",
  ])("excludes expiry from suffix evidence %s", (date) => {
    expectRefusal(
      { ...approved, last4: "2042" },
      { totalText: "13.59 EUR", cardText: `Visa ${date}` },
      "last4",
      "unsupported",
    );
  });

  test.each([
    ["NT$13.59", "USD"],
    ["EC$13.59", "CAD"],
    ["USD$13.59", "USD"],
    ["AR$13.59", "USD"],
    ["CN¥13", "JPY"],
    ["EG£13.59", "GBP"],
    ["ZZZ 13.59", "EUR"],
    ["USD $13.59", "USD"],
  ])("rejects unknown or glued currency %s", (totalText, currency) => {
    const approval = { total: { amount: "13.59", currency } };
    expectRefusal(approval, { totalText }, "total", "unsupported");
    expectRefusal(approval, { totalText }, "currency", "unsupported");
  });

  test.each([
    "Visa 11111 4242",
    "Visa 123456789012",
    "Visa ٤ 4242",
    "Visa expiry 04/2042 •••• 4242",
    "Visa expires 04/42 ending in 4242",
    "Visa expiry 04/2042 ending in 4242",
    "Visa 04/2042 ending in 4242",
    "Visa 4242 4242",
    "Visa +4242",
    "Visa ４２４２",
  ])("rejects card outside suffix grammar %s", (cardText) => {
    expectRefusal(
      approved,
      { totalText: "13.59 EUR", cardText },
      "last4",
      "unsupported",
    );
  });

  test.each(["Visa ending 4242", "Visa **··xxXX..-- 4242"])(
    "accepts card element grammar %s",
    (cardText) => {
      expect(
        checkBeforeSubmit(approved, { totalText: "13.59 EUR", cardText }),
      ).toEqual({ ok: true });
    },
  );

  test.each(
    [0x30, 0x660, 0x966, 0xff10, 0x1d7ce].flatMap((zero) =>
      [
        "",
        " ",
        "\u00a0",
        "\u202f",
        "-",
        "‐",
        "‑",
        "‒",
        "–",
        "—",
        "―",
        ".",
        ",",
        "'",
        "’",
        "‘",
        "ʼ",
        "＇",
        "−",
        "－",
      ].flatMap((separator) =>
        ["totalText", "cardText"].flatMap((field) =>
          [undefined, "4242"].map((last4) => ({
            zero,
            separator,
            field,
            last4,
          })),
        ),
      ),
    ),
  )(
    "redacts unsafe digits $field zero=$zero separator=$separator last4=$last4",
    ({ zero, separator, field, last4 }) => {
      const group = Array.from("4242", (digit) =>
        String.fromCodePoint(zero + Number(digit)),
      ).join("");
      const digits = [group, group, group, group].join(separator);
      const seen = {
        totalText: "13.59 EUR",
        cardText: "Visa 4242",
        [field]: `EUR ${digits}`,
      };
      const approval = { total: approved.total, last4 };
      const result = checkBeforeSubmit(approval, seen);
      expect(result).toMatchObject({
        ok: false,
        mismatches: expect.arrayContaining([
          expect.objectContaining({
            field: field === "totalText" ? "total" : "last4",
            seen: "unsafe",
          }),
        ]),
      });
      expect(JSON.stringify(result)).not.toContain(digits);
      expect(JSON.stringify(result)).not.toContain(
        digits.split(separator || " ").join(""),
      );
      expect(() => assertBeforeSubmit(approval, seen)).toThrow(
        SubmitMismatchError,
      );
      try {
        assertBeforeSubmit(approval, seen);
      } catch (error) {
        expect(String(error)).not.toContain(digits);
        expect(JSON.stringify(error)).not.toContain(digits);
        expect(String(error)).not.toContain(group.repeat(4));
        expect(JSON.stringify(error)).not.toContain(group.repeat(4));
      }
    },
  );

  test("rejects matching thirteen-digit total without disclosing it", () => {
    const amount = "1234567890123";
    const approval = { total: { amount, currency: "EUR" } };
    const seen = { totalText: `${amount} EUR` };
    const result = checkBeforeSubmit(approval, seen);
    expect(result).toMatchObject({
      ok: false,
      mismatches: [{ field: "total", seen: "unsafe" }],
    });
    expect(JSON.stringify(result)).not.toContain(amount);
    try {
      assertBeforeSubmit(approval, seen);
    } catch (error) {
      expect(error).toBeInstanceOf(SubmitMismatchError);
      expect(String(error)).not.toContain(amount);
      expect(JSON.stringify(error)).not.toContain(amount);
    }
  });

  test("unsafe preflight checks both fields before approval validation", () => {
    const digits = "4242424242424242";
    const approval = { total: { amount: digits, currency: "invalid" } };
    const seen = { totalText: digits, cardText: digits };
    const result = checkBeforeSubmit(approval, seen);
    expect(result).toMatchObject({
      ok: false,
      mismatches: [
        { field: "total", seen: "unsafe" },
        { field: "last4", seen: "unsafe" },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(digits);
    expect(() => assertBeforeSubmit(approval, seen)).toThrow(
      SubmitMismatchError,
    );
  });

  test.each([",", ".", " "])(
    "redacts grouped amount separator=%s",
    (separator) => {
      const digits = "4242".repeat(4);
      const grouped = digits.replace(/\B(?=([0-9]{3})+(?![0-9]))/g, separator);
      const seen = {
        totalText: `EUR ${grouped}${separator === "." ? ",00" : ".00"}`,
      };
      const approval = { total: approved.total };
      const result = checkBeforeSubmit(approval, seen);
      expectRefusal(approval, seen, "total", "unsafe");
      let error;
      try {
        assertBeforeSubmit(approval, seen);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SubmitMismatchError);
      for (const output of [
        JSON.stringify(result),
        String(error),
        JSON.stringify(error),
      ]) {
        expect(output).not.toContain(digits);
        expect(output).not.toContain(grouped);
      }
    },
  );

  test.each(
    [12, 13, 19].flatMap((length) =>
      ["totalText", "cardText"].map((field) => ({ length, field })),
    ),
  )(
    "unsafe preflight threshold $length $field without last4",
    ({ length, field }) => {
      const digits = "4".repeat(length);
      const seen = { totalText: "EUR 13.59", [field]: digits };
      const result = checkBeforeSubmit({ total: approved.total }, seen);
      if (length >= 13) {
        expectRefusal(
          { total: approved.total },
          seen,
          field === "totalText" ? "total" : "last4",
          "unsafe",
        );
      } else if (field === "cardText") {
        expect(result).toEqual({ ok: true });
      } else {
        expectRefusal({ total: approved.total }, seen, "total", "unsupported");
      }
      expect(JSON.stringify(result)).not.toContain(digits);
    },
  );

  test.each(
    [
      "Total",
      "Order total",
      "Grand total",
      "Total due",
      "Amount due",
      "Montant total",
      "Total TTC",
      "Total de la commande",
      "Gesamtsumme",
      "Total a pagar",
    ].flatMap((label) => [label, label.toUpperCase(), label.toLowerCase()]),
  )("accepts closed total label %s", (label) => {
    for (const totalText of [`${label}: 13,59 €`, `${label} EUR 13.59`]) {
      expect(
        checkBeforeSubmit({ total: approved.total }, { totalText }),
      ).toEqual({ ok: true });
      expect(() =>
        assertBeforeSubmit({ total: approved.total }, { totalText }),
      ).not.toThrow();
    }
  });

  test.each([
    "Subtotal: 13.59 EUR",
    "Promo total: 13.59 EUR",
    "Savings: 13.59 EUR",
    "Subtotal $13.59",
    "Promo $13.59",
    "Savings $13.59",
    "Discount: 13.59 EUR",
    "Shipping: 13.59 EUR",
    "Not total: 13.59 EUR",
    "Total savings: 13.59 EUR",
    "Total after promo: 13.59 EUR",
    "Total d'achat: 13,59 €",
    "Montant T.T.C. : EUR 13.59",
    "Total: 13.59 EUR savings",
    "13.59 EUR Total",
    "Total:: 13.59 EUR",
    "Total in euros: 13.59 EUR",
    "Canadian dollars: $13.59",
  ])("rejects labels outside total whitelist %s", (totalText) => {
    expectRefusal(
      { total: approved.total },
      { totalText },
      "total",
      "unsupported",
    );
  });

  test.each([
    ["CAD", "US $13.59"],
    ["USD", "CA $13.59"],
    ["USD", "Total in Canadian dollars: $13.59"],
    ["USD", "Total: NZ $13.59"],
    ["USD", "HK $13.59"],
    ["JPY", "CN ¥13"],
    ["GBP", "EG £13.59"],
    ["CAD", "U.S. $13.59"],
    ["EUR", "Total in USDollars: €13.59"],
    ["USD", "Canadian dollars $13.59"],
    ["EUR", "euros €13.59"],
    ["USD", "$13.59 Canadian dollars"],
  ])("refuses explicit currency qualifier %s %s", (currency, totalText) => {
    const approval = {
      total: { amount: currency === "JPY" ? "13" : "13.59", currency },
    };
    expectRefusal(approval, { totalText }, "total", "unsupported");
    expectRefusal(approval, { totalText }, "currency", "unsupported");
  });

  test.each([
    "Visa: •••• 4242",
    "Card ending in: 4242",
    "Visa ending in 4242",
    "Visa •••• 4242",
    "Mastercard credit card ending in: 4242",
    "American Express debit card ends in 4242",
    "Amex 4242",
    "Discover 4242",
    "CB carte 4242",
    "Carte Bancaire se terminant par 4242",
    "JCB 4242",
    "Maestro finissant par 4242",
    "4242",
    "••••4242",
    "cArD EnDiNg In: 4242",
    "Visa\u00a0ending\u202fin: 4242",
  ])("accepts closed card grammar %s", (cardText) => {
    const seen = { totalText: "13.59 EUR", cardText };
    expect(checkBeforeSubmit(approved, seen)).toEqual({ ok: true });
    expect(() => assertBeforeSubmit(approved, seen)).not.toThrow();
  });

  test.each([
    "Visa expiration April 2042",
    "Visa Expiration Date 2042",
    "Visa expiration 2042",
    "Visa exp date 2042",
    "Visa gültig bis 2042",
    "Visa validité 2042",
    "Visa expiración 2042",
    "Visa CVV 4242",
    "American Express security code 4242",
    "Visa April 2042",
    "Visa month 2042",
    "Visa unknown 4242",
    "Unknown card 4242",
    ": 4242",
    "Visa:: •••• 4242",
    "Card ending in:: 4242",
    "Visa Mastercard 4242",
    "cardendingin 4242",
  ])("refuses words outside card whitelist %s", (cardText) => {
    expectRefusal(
      { ...approved, last4: cardText.endsWith("2042") ? "2042" : "4242" },
      { totalText: "13.59 EUR", cardText },
      "last4",
      "unsupported",
    );
  });

  test.each([
    ["999999999.98", "EUR 999,999,999.99", "999999999.99 EUR"],
    ["13.59", "EUR 1,234,567,890.00", "unsupported"],
    ["13.59", "EUR 123456789012", "unsupported"],
    ["123456789012", "EUR 13.59", "13.59 EUR"],
  ])(
    "caps normalized numeric disclosure %s %s",
    (amount, totalText, normalized) => {
      const approval = { total: { amount, currency: "EUR" } };
      const seen = { totalText };
      const result = checkBeforeSubmit(approval, seen);
      expectRefusal(approval, seen, "total", normalized);
      let error;
      try {
        assertBeforeSubmit(approval, seen);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SubmitMismatchError);
      for (const output of [
        JSON.stringify(result),
        String(error),
        JSON.stringify(error),
      ]) {
        expect(output).not.toMatch(/[0-9]{10,}/);
      }
    },
  );

  test("assert accepts a matching checkout", () => {
    expect(() =>
      assertBeforeSubmit(approved, {
        totalText: "13,59 €",
        cardText: "Visa •••• 4242",
      }),
    ).not.toThrow();
  });
});
