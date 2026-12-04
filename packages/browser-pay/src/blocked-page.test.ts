import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyBlockedPage, MAX_DIAGNOSTIC_BODY_BYTES } from "./blocked-page";

describe("classifyBlockedPage", () => {
  it.each([
    [readFileSync(join(__dirname, "fixtures/cs-503.html"), "utf8"), "anti_bot"],
    ['<a href="/ref=cs_503">Home</a>', "anti_bot"],
    ["<!-- assistance with automated access -->", "anti_bot"],
    [
      '<form action="/errors/validateCaptcha"><input name="guess"></form>',
      "captcha",
    ],
    [
      '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script></html>',
      "challenge",
    ],
    ['<div id="cf-chl-widget">Checking your browser</div>', "challenge"],
    [
      '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>',
      undefined,
    ],
    [
      '<form title="Wait > verify" id="cf-chl-form" action="/verify">Checking</form>',
      "challenge",
    ],
    [
      '<form title="Security > verification" action="/errors/validateCaptcha"></form>',
      "captcha",
    ],
    ['<form action="/errors/validate&#67;aptcha"></form>', "captcha"],
    [
      '<iframe src="https://www.google.com/recaptcha/api2/&#x62;frame?k=test"></iframe>',
      "captcha",
    ],
    [
      '<iframe src="https:&sol;&sol;www.google.com&sol;recaptcha&sol;api2&sol;bframe?k=test"></iframe>',
      "captcha",
    ],
    [
      '<title>Just a moment...</title><form action="/verify"></form>',
      "challenge",
    ],
    [
      '<title>Shop</title><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>',
      undefined,
    ],
    ["<title>Just a moment…</title>", undefined],
    [
      "<script>window._cf_chl_opt = { cType: 'managed' };</script>",
      "challenge",
    ],
    ['<form id="cf-chl-form" action="/verify">Verify</form>', "challenge"],
    [
      '<iframe src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge"></iframe>',
      "captcha",
    ],
    ["<form action='https://hcaptcha.com/challenge'>Verify</form>", "captcha"],
    [
      '<iframe src="https://www.google.com/recaptcha/api2/bframe?k=test"></iframe>',
      "captcha",
    ],
    [
      '<iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?k=test"></iframe>',
      "captcha",
    ],
    [
      '<html><h1>Shopify storefront</h1><script src="https://js.hcaptcha.com/1/api.js?render=explicit"></script></html>',
      undefined,
    ],
    [
      '<script src="https://www.google.com/recaptcha/api.js"></script>',
      undefined,
    ],
    ["<p>Learn how captcha protects our store.</p>", undefined],
    ["<!-- footer --> <p>About automated access</p> <!-- end -->", undefined],
    ["<p>Please wait just a moment...</p>", undefined],
    [
      "<title>Store help</title><h1>Cloudflare integration FAQ</h1><p>The /challenge-platform/ endpoint is used by Cloudflare.</p>",
      undefined,
    ],
    [
      "<p>Just a moment... cf-chl-form window._cf_chl_opt = help</p>",
      undefined,
    ],
    [
      '<form action="https://hcaptcha.com.evil.example/challenge">Submit</form>',
      undefined,
    ],
    [
      "<script title=\"Help: src='/challenge-platform/example'\"></script>",
      undefined,
    ],
    ["", undefined],
  ])("classifies %s as %s", (html, expected) => {
    expect(classifyBlockedPage(html)).toBe(expected);
  });

  it("scans repeated comment openers without retrying each prefix", () => {
    const html = "<html>" + "<!--".repeat(40_000) + "--></html>";
    expect(classifyBlockedPage(html)).toBeUndefined();
  });

  it("treats an unclosed script as the rest of the document", () => {
    expect(classifyBlockedPage("<script>".repeat(20_000))).toBeUndefined();
  });

  it("refuses documents above the byte cap", () => {
    expect(
      classifyBlockedPage("x".repeat(MAX_DIAGNOSTIC_BODY_BYTES) + "ref=cs_503"),
    ).toBeUndefined();
    expect(
      classifyBlockedPage(
        "é".repeat(MAX_DIAGNOSTIC_BODY_BYTES / 2) + "ref=cs_503",
      ),
    ).toBeUndefined();
  });
});
