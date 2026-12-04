import { createHash } from "node:crypto";
import { createDiagnosticNote } from "./diagnostic-note";

const MARKER = "<!-- automated access -->";

describe("derived diagnostic note", () => {
  it("projects text while discarding attributes, scripts, styles, comments and srcdoc", () => {
    const html = `${MARKER}<title>Verify &#52; &amp; continue</title>
      <h1 title="attribute-secret > ignored">Checking <em>browser</em></h1>
      <script>script-secret</script><style>style-secret</style>
      <!-- comment-secret --><iframe srcdoc="<p>srcdoc-secret</p>">fallback-secret</iframe>
      <input value="input-secret"><p>Contact support.</p>`;
    expect(createDiagnosticNote(html, "https://shop.example", 403)).toEqual({
      kind: "anti_bot",
      origin: "https://shop.example",
      httpStatus: 403,
      matchedMarkers: ["amazon_automated_access"],
      title: "Verify # & continue",
      textExcerpt: "Checking browser Contact support.",
      bytes: Buffer.byteLength(html),
      sha256: createHash("sha256").update(html).digest("hex"),
    });
  });

  it("bounds both redacted text fields by UTF-8 bytes", () => {
    const text = "支援 😀 ".repeat(1000);
    const note = createDiagnosticNote(
      `${MARKER}<title>${text}</title><p>${text}</p>`,
      "https://shop.example",
      null,
    )!;
    for (const value of [note.title, note.textExcerpt]) {
      expect(Buffer.byteLength(value)).toBeLessThanOrEqual(2048);
      expect(value.length).toBeGreaterThan(100);
      expect(value).not.toContain("\ufffd");
    }
  });

  it("redacts every Unicode Nd code point and long encoded tokens", () => {
    const digits: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const char = String.fromCodePoint(code);
      if (/\p{Nd}/u.test(char)) digits.push(char);
    }
    for (let start = 0; start < digits.length; start += 100) {
      const text = digits.slice(start, start + 100).join(" ");
      const note = createDiagnosticNote(
        `${MARKER}<title>${text}</title><p>${text} NDI0MjQyNDI0MjQyNDI0Mg== abcdefghijklmnop %41%42%43%44%45%46</p>`,
        "https://shop.example",
        200,
      )!;
      expect(note.title).not.toMatch(/\p{Nd}/u);
      expect(note.textExcerpt).not.toMatch(/\p{Nd}/u);
      expect(note.textExcerpt).not.toMatch(/[A-Za-z0-9+/=_%-]{16,}/);
      expect(note.textExcerpt).toContain("[long]");
    }
  });

  it("keeps Unicode case expansion from moving script boundaries", () => {
    const note = createDiagnosticNote(
      `${MARKER}<p>İ</p><script>hidden</scriptx>still-hidden</script><p>Support</p>`,
      "https://shop.example",
      200,
    )!;
    expect(note.textExcerpt).toBe("İ Support");
  });

  it.each([
    ['<a href="/ref=cs_503">Sorry</a>', "amazon_cs"],
    [MARKER, "amazon_automated_access"],
    ['<form action="/errors/validateCaptcha"></form>', "amazon_captcha"],
    ['<div id="cf-chl-widget">Checking</div>', "cloudflare_challenge"],
    [
      '<iframe src="https://www.google.com/recaptcha/api2/bframe"></iframe>',
      "captcha_widget",
    ],
  ])("names the matched marker for %s", (html, name) => {
    expect(
      createDiagnosticNote(html, "https://shop.example", 200)?.matchedMarkers,
    ).toContain(name);
  });

  it("hashes and counts the original body bytes before text decoding", () => {
    const body = Buffer.concat([
      Buffer.from(MARKER),
      Buffer.from([0xff, 0xfe]),
    ]);
    const note = createDiagnosticNote(body, "https://shop.example", 200)!;
    expect(note.bytes).toBe(body.length);
    expect(note.sha256).toBe(createHash("sha256").update(body).digest("hex"));
  });

  it("creates no note for a normal page", () => {
    expect(
      createDiagnosticNote("<title>Shop</title>", "https://shop.example", 200),
    ).toBeUndefined();
  });
});
