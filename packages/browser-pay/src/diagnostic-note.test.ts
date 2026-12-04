import { createHash } from "node:crypto";
import { createDiagnosticNote } from "./diagnostic-note";

const MARKER = "<!-- automated access -->";

describe("derived diagnostic note", () => {
  it.each([
    ["superscript placeholder", "⁴²".repeat(8)],
    ["circled placeholder", "④②".repeat(8)],
    ["superscript thirteen", "⁴²".repeat(7).slice(0, 13)],
    ["plain digits", "4242424242424242"],
    ["base64", "NDI0MjQyNDI0MjQyNDI0Mg=="],
    [
      "double-escaped script",
      "<script><!--<script></script>script-private</script>",
    ],
    ["large Unicode text", "支援 😀 ".repeat(1000)],
  ])(
    "saves only fixed metadata for arbitrary page text (%s)",
    (_name, text) => {
      const html = `${MARKER}<title>${text}</title><p>${text}</p>`;
      expect(createDiagnosticNote(html, "https://shop.example", 403)).toEqual({
        kind: "anti_bot",
        origin: "https://shop.example",
        httpStatus: 403,
        matchedMarkers: ["amazon_automated_access"],
        bytes: Buffer.byteLength(html),
        sha256: createHash("sha256").update(html).digest("hex"),
      });
    },
  );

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
