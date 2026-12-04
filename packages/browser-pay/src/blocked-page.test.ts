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
    ["<script>window._cf_chl_opt = { cType: 'managed' };</script>", undefined],
    [
      "<title>Just a moment...</title><script>window._cf_chl_opt = {};</script>",
      undefined,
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
      '<form id="captcha-challenge"><iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?k=test&size=normal"></iframe></form>',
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

  const challengeLoader =
    '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>';
  const options = 'window._cf_chl_opt = { cType: "managed" };';

  it.each([
    "application/ld+json",
    "application/json",
    "text/plain",
    "importmap",
    "speculationrules",
    "text/template",
    "text/x-handlebars-template",
    "application/unknown",
    "javascript",
    "text/javascript; charset=utf-8",
    " module ",
    " ",
    "\u00a0text/javascript\u00a0",
  ])("ignores non-executable script bodies of type %s", (type) => {
    const html = `<title>Shop</title><button>Add to cart</button><script type="${type}">${options}</script>`;
    expect(classifyBlockedPage(html)).toBeUndefined();
    expect(classifyBlockedPage(html + challengeLoader)).toBeUndefined();
    expect(
      classifyBlockedPage(
        `<script type="${type}" id="cf-chl-widget">${options}</script>`,
      ),
    ).toBeUndefined();
  });

  it("ignores Cloudflare configuration quoted in product JSON-LD", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      description: `Configure ${options} on a challenge page`,
    })}</script>`;
    expect(classifyBlockedPage(html + challengeLoader)).toBeUndefined();
  });

  it.each([
    "",
    'type=""',
    'type="module"',
    'type="MoDuLe"',
    'type="module" nomodule',
    'type="text/javascript"',
    'type=" \tTEXT/JAVASCRIPT\r\n"',
    'type="text/java&#115;cript"',
    ...[
      "application/ecmascript",
      "application/javascript",
      "application/x-ecmascript",
      "application/x-javascript",
      "text/ecmascript",
      "text/javascript1.0",
      "text/javascript1.1",
      "text/javascript1.2",
      "text/javascript1.3",
      "text/javascript1.4",
      "text/javascript1.5",
      "text/jscript",
      "text/livescript",
      "text/x-ecmascript",
      "text/x-javascript",
    ].map((type) => `type="${type}"`),
    'language="javascript"',
    'language=""',
    'type="" language="unknown"',
  ])(
    "requires challenge structure with executable script options (%s)",
    (attributes) => {
      const html = `<script ${attributes}>${options}</script>`;
      expect(classifyBlockedPage(html)).toBeUndefined();
      expect(classifyBlockedPage(html + challengeLoader)).toBe("challenge");
    },
  );

  it.each([
    'src="/shop.js"',
    'src=""',
    "nomodule",
    'language="unknown"',
    'language="javascript "',
    'language=" javascript"',
  ])("ignores non-running inline script content (%s)", (attributes) => {
    expect(
      classifyBlockedPage(
        `<script ${attributes}>${options}</script>` + challengeLoader,
      ),
    ).toBeUndefined();
  });

  it.each(["application/ld+json", "text/plain", "importmap", "unknown"])(
    "ignores non-executable challenge-platform scripts (%s)",
    (type) => {
      expect(
        classifyBlockedPage(
          `<script>${options}</script><script type="${type}" src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>`,
        ),
      ).toBeUndefined();
      expect(
        classifyBlockedPage(
          `<title>Just a moment...</title><script type="${type}" src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>`,
        ),
      ).toBeUndefined();
    },
  );

  it("recognizes a real-shaped Cloudflare managed challenge", () => {
    expect(
      classifyBlockedPage(
        readFileSync(
          join(__dirname, "fixtures/cloudflare-challenge.html"),
          "utf8",
        ),
      ),
    ).toBe("challenge");
  });

  it("ignores an unknown script type containing a long whitespace run", () => {
    expect(
      classifyBlockedPage(
        `<script type="text/javascript${" ".repeat(120_000)}x">${options}</script>` +
          challengeLoader,
      ),
    ).toBeUndefined();
  });

  it.each([
    "textarea",
    "title",
    "style",
    "noscript",
    "xmp",
    "iframe",
    "script",
  ])("ignores challenge markup inside %s", (name) => {
    const html = `<${name}><form id="cf-chl-form"></form><a href="/ref=cs_503"></a><!-- automated access --></${name}><button>Add to cart</button>`;
    expect(classifyBlockedPage(html)).toBeUndefined();
    expect(classifyBlockedPage(html + '<form id="cf-chl-form"></form>')).toBe(
      "challenge",
    );
  });

  it.each([
    '<template><template>inner</template><form id="cf-chl-form"></form></template>',
    '<template><textarea></template></textarea><form id="cf-chl-form"></form></template>',
    '<template><script>"</template>"</script><form id="cf-chl-form"></form></template>',
    '<template/><template>inner</template><form id="cf-chl-form"></form></template>',
    '<iframe srcdoc="<form id=cf-chl-form></form>"></iframe>',
    '<!-- <form id="cf-chl-form"></form><a href="/ref=cs_503"></a> -->',
    '<script><!--<script></script><form id="cf-chl-form"></form></script>',
    '<script><!--<SCRIPT ></script><a href="/ref=cs_503"></a></script>',
    "<script><!--<script></script>window._cf_chl_opt_fake = 1;</script>",
  ])("ignores inert or script double-escaped markup (%s)", (html) => {
    expect(classifyBlockedPage(html)).toBeUndefined();
    expect(
      classifyBlockedPage(
        html + '<form action="/errors/validateCaptcha"></form>',
      ),
    ).toBe("captcha");
  });

  it.each([
    '<iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe>',
    '<iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe>',
    '<form id="verify-email"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></form>',
    '<form id="captcha-form"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe></form>',
    '<form id="captcha-form"><div class="grecaptcha-badge" style="visibility:hidden"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></div></form>',
    '<form id="captcha-form"><div hidden><iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?size=normal"></iframe></div></form>',
    '<form id="captcha-form"><iframe style="display: none" src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></form>',
  ])("ignores reCAPTCHA integrations (%s)", (html) => {
    expect(classifyBlockedPage(html)).toBeUndefined();
  });

  it.each([
    '<form id="captcha-form"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></form>',
    '<iframe hidden src="https://www.google.com/recaptcha/api2/bframe"></iframe>',
    '<div id="recaptcha-challenge">Verify you are human</div>',
    '<div hidden></div><form id="captcha-form"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></form>',
    '<form id="captcha-form"><input hidden><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></form>',
  ])("recognizes actual reCAPTCHA challenges (%s)", (html) => {
    expect(classifyBlockedPage(html)).toBe("captcha");
  });

  it.each(["<!-->", "<!--->"])(
    "resumes live markup after an escaped-script dash exit (%s)",
    (opener) => {
      expect(
        classifyBlockedPage(
          `<script>${opener}<script></script><form id="cf-chl-form"></form>`,
        ),
      ).toBe("challenge");
    },
  );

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
