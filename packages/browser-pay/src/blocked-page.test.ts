import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyBlockedPage } from "./blocked-page";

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
    ["<title>Just a moment…</title>", "challenge"],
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
    ["", undefined],
  ])("classifies %s as %s", (html, expected) => {
    expect(classifyBlockedPage(html)).toBe(expected);
  });
});
