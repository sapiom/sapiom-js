export type BlockedPageKind = "anti_bot" | "captcha" | "challenge";

const BLOCKED_PAGE_MARKERS: ReadonlyArray<{
  kind: BlockedPageKind;
  marker: RegExp;
}> = [
  { kind: "anti_bot", marker: /\bref=cs_503\b/i },
  {
    kind: "anti_bot",
    marker: /<!--(?:(?!-->)[\s\S])*?automated access(?:(?!-->)[\s\S])*?-->/i,
  },
  {
    kind: "captcha",
    marker: /<form\b[^>]*\baction\s*=\s*["'][^"']*\/errors\/validateCaptcha\b/i,
  },
  { kind: "challenge", marker: /\bcf-chl[-_]|\/challenge-platform\//i },
  {
    kind: "challenge",
    marker: /<title\b[^>]*>\s*Just a moment(?:\.{3}|…)\s*<\/title>/i,
  },
  {
    kind: "captcha",
    marker:
      /<(?:iframe|form)\b[^>]*\b(?:src|action)\s*=\s*["'][^"']*(?:https?:)?\/\/(?:[a-z0-9-]+\.)*(?:hcaptcha\.com|recaptcha\.net)\/[^"']*(?:challenge|captcha|checkbox|anchor|bframe)/i,
  },
  {
    kind: "captcha",
    marker:
      /<(?:iframe|form)\b[^>]*\b(?:src|action)\s*=\s*["'][^"']*(?:https?:)?\/\/(?:www\.)?google\.com\/recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe|challenge)\b/i,
  },
];

export function classifyBlockedPage(html: string): BlockedPageKind | undefined {
  return BLOCKED_PAGE_MARKERS.find(({ marker }) => marker.test(html))?.kind;
}
