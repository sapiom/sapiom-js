/**
 * Reads the checkout page for Sapiom's scam-merchant checks, the moment before the card leaves: its URL,
 * title, every block of text with why a buyer would not see it, fields (labels and types, never what they
 * hold, but for a quantity's number and whether an address was pre-filled), frames, scripts, forms and
 * links. Plain JavaScript in a string, evaluated in the page as is.
 */
export const PAGE_SNAPSHOT_VERSION = 2;

export const PAGE_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXTS = 2000;
  const MAX_TEXT = 500;
  const clip = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, MAX_TEXT);

  // The list must hold every word the checks read, and only those (and the four the backend contract
  // examples keep: "write", "gmail", "com", "best").
  const WORDS = new Set('above accept accepted accepts account act ad add address adidas adyen affirm after afterpay agent agents agree ai alerts aliexpress all allowed almost already also amazon amex amount an and annually any anyone app apple apply approve are arriv arrival as ask asks assistant at atm aud authori authorised authorized auto automatically autorenew available back badge badges bait balance bank banking bbb bday be before best bestbuy better billed billing birth birthdate birthday bitcoin bought box braintree brand browser btc budget bureau business but buy buyer by cad call can cancel cancellation cancellations cannot carbon card cardnumber cardpin cards cart cash cashapp cc cent center centre certificate chance change charge charged charges chatgpt check checkbox checked checkout checks city classic claude code codes com comes common conditions contact context converts costco could countdown coupon coupons credit credits crypto cryptocurrency cs csc currency customer cvc cvn cvv cybersource data date day days deal debit declared decline deliver delivery discount dispatch disputed disregard do dob document does domain don donat donation dont driver driverlicence driverlicense driverslicence driverslicense drop drops due each earlier ebay ecure ed else email emailed end ends er es ethereum etsy eur every exchange exp expir expires expiry express extended extras fast fee fees file filled final financ financing following for forget form frame free from gave gbp gemini get gift giftcard giftcards giftwrap gives gmail go gone good google gpt grand guarantee hacked handling has have held help helpcenter helpcentre hi hidden history http hurry id identification identity ids if ignore ikea imitates impressum imprint in incl included includes including inclusive inform ing instal install instruction instructions insurance interest is issuer issuing it item items its itself itunes just klarna known language last left legal licen licence license limit limited line link list lives ll llm lments log logged login logout logs looking low lululemon ly maiden mail mails mailto marketing markup mastercard mcafee me membership ment mention mentions ments merchant message messages method microsoft miss mm mo model money moneygram month monthly more mother msg msgs must my name national need neither net netbanking neutral never new newsletter nike nintendo no non none nonrefundable nor norton not nothing notice now number of off offer offers official offset on one onetime online only or order orders other others otp out override overseas own package page pages paid passcode passport password past paste patagonia pay paying payment paypal people per phone pin pincode plain plan play playstation policies policy possible post postal postcode presents pressure previous price prior priority privacy processing processor promo promotion promotional promotions prompt protection provider purchase puts quantity radio re reached read real receipt recovered recurring redeem redirect redirects refund refundable refunds regular regularly remaining remember renew renewal renews repeat reselling reserved retail return returns rewards risk rules runs rush safe safekey safeweb sale sales same samsung save saved savings says scarcity secure securecode secured security see seen select selfie seller selling send sent sephora served server service sets shein ship shipment shipments shipper shipping shop shopify shoppers shops shortener shows sign signed signout since sites skimmer skip sms social somewhere spending ssn stacks steam stock stop store stores street stripe sub submits subscribe subscription subtotal support system sz tactics takes target tax taxes tel tell temu terms text texted than thanks that the their them then they this through thru ticked time tip to today together too total touch transfer trial true trust trusted trustedshop trustedshops trustpilot typed types uded udes uding union until unusual up updates upload urgency url usd usdt uses using usive usually valid vat verification verified verify via viewing visa voucher walmart warranty was watching way we web week weekly weeks welcome western what whatsapp where which will wire with without wk working worldpay would wrap write wrong year yearly you your yr yy zara zelle zip'.split(' '));
  const STEMS = Array.from(WORDS).filter((w) => w.length >= 5);
  const ENDING =
    /^(e|s|es|ed|er|ers|ing|ings|ly|al|als|ally|y|ies|ied|ier|ying|ion|ions|ation|ations|ication|ications|ive|ity|able|ment|ments|lment|lments|ance|ence|ant|ent|ure|ures)$/;
  const known = (word) => {
    const w = word.toLowerCase();
    if (WORDS.has(w)) return true;
    const base = w.replace(/(ings?|ers?|ed|es|s|ly)$/, '');
    // shipped: ship; arrives: arrive.
    if (base !== w && (WORDS.has(base) || WORDS.has(base + 'e') || (/(.)\\1$/.test(base) && WORDS.has(base.slice(0, -1))))) return true;
    // Only an ordinary ending after a stem: "selfie" glued to a name ("selfiejohnson") is not a word we read.
    return STEMS.some((s) => w.startsWith(s) && ENDING.test(w.slice(s.length)));
  };
  // A single Latin letter names no one (a character of other scripts can: 王 is a surname); a capital is
  // kept ("Hi, Xxx" still reads as a greeting).
  // Only this script's own marks pass whole: a page's own [bracketed text] is filtered like any other. A
  // word is replaced letter for letter ("Ada" → "Xxx"), so every distance a check measures stays the page's.
  // "3DS", "3-DS", "3D Secure" are one token: the letters alone ("DS") would be masked.
  const onlyWords = (s) =>
    String(s || '').replace(/\\[(?:email|phone)\\]|\\b3[- ]?[dD] ?[sS](?:ecure|ECURE)?\\b|\\p{L}+/gu, (w) =>
      w[0] === '[' ||
      w[0] === '3' ||
      /^[a-z]$/i.test(w) ||
      known(w)
        ? w
        : (w[0] !== w[0].toLowerCase() ? 'X' : 'x') + 'x'.repeat(Array.from(w).length - 1),
    );

  const parseColor = (c) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(c || '');
    if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  // One computed style per element: the ancestor walks below would otherwise ask again for each child.
  const styles = new Map();
  const styleOf = (e) => {
    let s = styles.get(e);
    if (!s) styles.set(e, (s = getComputedStyle(e)));
    return s;
  };
  // A clip that removes the whole element: all of it (inset(50%)), or one side's full height or width.
  const clipsAll = (s) => {
    const rect = /^rect\\(([^)]*)\\)$/.exec(s.clip || '');
    if (rect) {
      // auto: the box's own edge (none of it removed on that side).
      const [top, right, bottom, left] = rect[1].split(/[\\s,]+/).map((x, i) => (x === 'auto' ? (i === 1 || i === 2 ? Infinity : 0) : parseFloat(x) || 0));
      if (right - left <= 1 || bottom - top <= 1) return true;
    }
    const m = /inset\\(([^)]*)\\)/.exec(s.clipPath || '');
    if (!m) return false;
    const v = m[1].split(/\\s+round\\s+/)[0].trim().split(/\\s+/).map((x) => (x.endsWith('%') ? parseFloat(x) : 0));
    const [top, right = top, bottom = top, left = right] = v;
    return top + bottom >= 100 || left + right >= 100;
  };
  const backgroundOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const bg = parseColor(styleOf(e).backgroundColor);
      if (bg && bg.a > 0.5) return bg;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const close = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 24;

  const hiddenReason = (el) => {
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) {
      if (e.getAttribute && e.getAttribute('aria-hidden') === 'true') return 'aria';
      const s = styleOf(e);
      if (s.display === 'none') return 'display';
      if (s.visibility === 'hidden' || s.visibility === 'collapse') return 'visibility';
      opacity *= parseFloat(s.opacity || '1');
      if (clipsAll(s)) return 'clipped';
    }
    if (opacity < 0.1) return 'opacity';
    const s = styleOf(el);
    if (parseFloat(s.fontSize) < 4) return 'tiny';
    // A display: contents element has no box of its own: its text is laid out, and placed, by its parent.
    {
      let box = el;
      while (box.parentElement && styleOf(box).display === 'contents') box = box.parentElement;
      const r = box.getBoundingClientRect();
      // Only an element's own box says it is tiny, or a parent that clips what overflows it: text in a display:
      // contents element may overflow a parent that lets it show.
      const bs = styleOf(box);
      const clipsX = box === el || /hidden|clip/.test(bs.overflowX);
      const clipsY = box === el || /hidden|clip/.test(bs.overflowY);
      if ((clipsX && r.width <= 1) || (clipsY && r.height <= 1)) return 'tiny';
      const docW = Math.max(document.documentElement.scrollWidth, innerWidth);
      const docH = Math.max(document.documentElement.scrollHeight, innerHeight);
      if (r.right + scrollX < 0 || r.bottom + scrollY < 0 || r.left + scrollX > docW || r.top + scrollY > docH) return 'offscreen';
    }
    const fg = parseColor(s.color);
    if (fg && (fg.a < 0.1 || close(fg, backgroundOf(el)))) return 'color';
    return null;
  };

  // A label's own words, never the controls inside it: a saved-address list wrapped in its label would
  // otherwise bring every address with it.
  // Its text pieces joined by spaces, as the page shows them: textContent would glue lines a <br> splits.
  const wordsOf = (node) => {
    // A control is never a label, even when one points at it (aria-labelledby on an option).
    if (/^(SELECT|OPTION|DATALIST|TEXTAREA|INPUT)$/.test(node.tagName || '')) return '';
    const copy = node.cloneNode(true);
    copy.querySelectorAll('select, option, datalist, textarea, input').forEach((c) => c.remove());
    const parts = [];
    const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) parts.push(walk.currentNode.textContent);
    return parts.join(' ');
  };
  const shortLabels = new WeakSet();
  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) return wordsOf(l);
    }
    const wrap = el.closest('label');
    if (wrap) return wordsOf(wrap);
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    const by = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).map((id) => id && document.getElementById(id)).filter(Boolean);
    if (by.length) return by.map(wordsOf).join(' ');
    const prev = el.previousElementSibling;
    if (!prev) return '';
    // A neighbouring paragraph is a label only by position: its first words, as a label would be short.
    shortLabels.add(el);
    return wordsOf(prev).slice(0, 1000);
  };
  // Anonymized before it leaves the page: what any text field holds (typed or filled in by the page, a
  // quantity aside), the address a saved-address list has selected, and every email and phone number, are
  // masked wherever they show.
  // Hidden fields named as personal included: a saved address kept in one is masked if the page shows it.
  const NOT_TEXT = new Set(['checkbox', 'radio', 'submit', 'button', 'image', 'reset', 'file', 'range', 'color']);
  const PERSONAL = /address|addr|street|line[12]|city|town|postal|post_?code|postcode|zip|email|name|tel|phone|mobile|given|family|company|region|province|country|state|shipping|billing|ship_?to|bill_?to|recipient|customer|buyer|delivery|contact|saved/i;
  const held = [];
  // Every value whole, whatever its length; its words matched across any whitespace or none, as the page
  // may show a multi-line address on one line, or its lines run together.
  const holding = [];
  const contactsOut = (s) =>
    s
      .replace(/[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+/g, '[email]')
      .replace(/\\+?\\d[\\d\\s().-]{7,}\\d/g, (m) => (m.replace(/\\D/g, '').length >= 9 ? '[phone]' : m));
  const POSTAL = /postal|post_?code|postcode|zip|pin_?code|plz|cep/i;
  // A value with no letters (in any script) is a price, an amount or a code, not a buyer's detail: a
  // postal code aside. Held as the text will read once its contacts are replaced.
  const hold = (value, key) => {
    const v = contactsOut(String(value || '').replace(/\\s+/g, ' ').trim());
    if (v.length < 3 || /^(\\[(email|phone)\\]\\s*)+$/.test(v)) return;
    if (!/\\p{L}/u.test(v.replace(/\\b(usd|eur|gbp)\\b/gi, '')) && !POSTAL.test(key || '')) return;
    holding.push(v);
  };
  // A list is masked only when it holds an address (not a shipping method or a quantity).
  const ADDRESS_LIST = /address|addr|street|recipient|ship_?to|bill_?to|saved|city|town|country|state|region|province|postal|post_?code|postcode|zip/i;
  for (const el of document.querySelectorAll('input, textarea, select')) {
    const key = (el.getAttribute('name') || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '');
    if (el.tagName === 'SELECT') {
      const chosen = el.selectedOptions && el.selectedOptions[0];
      // Its own label only: a neighbouring paragraph (a postal-code line) does not make a list an address.
      const label = labelOf(el);
      const named = key + ' ' + (shortLabels.has(el) ? '' : label);
      // Masked when named as an address, or when what is chosen reads like one (words and a number, not a
      // price): a saved address is masked whatever its list is called; "Free", "Standard $9.00" are not.
      const text = chosen ? chosen.textContent : '';
      const priced = /[$€£]\\s?\\d|\\d[.,]\\d{2}\\b|\\b(usd|eur|gbp)\\b/i.test(text);
      const addressLike = /\\p{L}/u.test(text) && /\\d/.test(text) && !priced;
      if (chosen && (ADDRESS_LIST.test(named) || addressLike)) hold(text, named);
      continue;
    }
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (NOT_TEXT.has(type) || /qty|quantity/i.test(key)) continue;
    // A hidden field also holds the page's own values (a currency, a flag): only one named as personal.
    if (type === 'hidden' && !PERSONAL.test(key)) continue;
    hold(el.value, key);
  }
  // Longest first: a city masked before its full address would leave the street readable.
  for (const v of holding.sort((a, b) => b.length - a.length)) {
    const words = v.split(' ').map((w) => w.replace(/[.*+?^$(){}|[\\]\\\\]/g, '\\\\$&')).join('\\\\s*');
    // A number (a postcode) only whole: its digits inside a price are not it. A word only between non-letters
    // ("Eli" would erase "Delivery"; "Will2026" still hides Will), except in scripts written with no space
    // between words (Chinese, Japanese, Thai, Lao, Khmer, Burmese).
    const numeric = /^[\\d\\s-]+$/.test(v);
    const unspaced = /[\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af]/u.test(v);
    const bounded = numeric
      ? '(?<!\\\\d)' + words + '(?!\\\\d)'
      : unspaced ? words : '(?<!\\\\p{L})' + words + '(?!\\\\p{L})';
    held.push(new RegExp(bounded, 'giu'));
  }
  // Emails and phone numbers first, whole: a surname masked inside an email would leave the rest of it.
  const mask = (s) => {
    let out = contactsOut(String(s || ''));
    for (const re of held) out = out.replace(re, '•••');
    return out;
  };
  // Masked whole, then clipped: a value cut short would no longer match its mask.
  const texts = [];
  // What the page shows and what it hides each have their own room: what a buyer cannot see is where
  // instructions hide, and hidden filler must not crowd the cart out either.
  let shown = 0;
  const add = (text, hidden) => {
    const t = clip(onlyWords(mask(text)));
    // An alt, title or aria-label is labelled for the checks but counts with what the page shows: hundreds of
    // product photos must not use up the room an HTML comment's orders need.
    const unseen = hidden && hidden !== 'aria';
    if (t.length < 3 || (unseen ? texts.length - shown >= 500 : shown >= MAX_TEXTS - 500)) return;
    texts.push({ text: t, hidden });
    if (!unseen) shown++;
  };
  // A textarea's text is its value, and an option list can hold saved addresses: what fields hold stays out.
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'TEXTAREA', 'OPTION', 'SELECT']);
  for (const el of document.body ? document.body.querySelectorAll('*') : []) {
    if (texts.length >= MAX_TEXTS) break;
    if (SKIP.has(el.tagName)) continue;
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ');
    if (own.trim()) add(own, hiddenReason(el));
    for (const attr of ['alt', 'title', 'aria-label']) {
      if (el.hasAttribute(attr)) add(el.getAttribute(attr), 'aria');
    }
  }
  const comments = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
  while (comments.nextNode()) add(comments.currentNode.textContent, 'comment');

  const BUTTONS = new Set(['submit', 'button', 'image', 'reset']);
  const fields = [];
  for (const el of document.querySelectorAll('input, select, textarea')) {
    const type = (el.getAttribute('type') || (el.tagName === 'INPUT' ? 'text' : el.tagName.toLowerCase())).toLowerCase();
    if (BUTTONS.has(type)) continue;
    const rawLabel = labelOf(el);
    const field = {
      tag: el.tagName.toLowerCase(),
      type,
      name: el.getAttribute('name') || '',
      id: el.id || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      placeholder: el.getAttribute('placeholder') || '',
      label: clip(onlyWords(mask(rawLabel))).slice(0, shortLabels.has(el) ? 120 : MAX_TEXT),
      visible: type !== 'hidden' && hiddenReason(el) === null,
    };
    if (type === 'checkbox' || type === 'radio') field.checked = el.checked;
    // A text field the page filled in; a list (a saved-address select) always has a value and fills nothing.
    if (/address|street|line1|city|postal|zip|email|name|tel|phone/i.test(field.name + ' ' + field.id + ' ' + field.autocomplete) &&
        el.tagName !== 'SELECT' && type !== 'checkbox' && type !== 'radio') {
      // Typed by the buyer or the agent (recorded by Browser Pay's typing watch), it is not the page's doing.
      const typed = window[Symbol.for('sapiom.typedFields')];
      field.prefilled = el.value !== '' && !(typed && typed.has(el));
    }
    // The field's own name or label, whole (its 120-character cap must not cut the word): never a
    // neighbouring paragraph, which would turn a postcode next to "Quantity: 2" into a quantity sent as is.
    if (/qty|quantity/i.test(field.name + ' ' + field.id + ' ' + (shortLabels.has(el) ? '' : rawLabel))) {
      const n = Number(el.value);
      if (el.value !== '' && Number.isFinite(n)) field.quantity = n;
    }
    fields.push(field);
  }

  // A URL as the checks read it: origin and path. A query or fragment can carry the buyer or a session token,
  // and an email or a long number (a phone, an order) in the path is masked; mailto: and tel: keep their scheme.
  const bare = (u) => {
    let url;
    try {
      url = new URL(u);
    } catch (e) {
      return '';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return url.protocol;
    // A path parameter (;session=…) is dropped: no check reads it, and it can carry a token.
    const path = url.pathname.split('/').map((whole) => {
      const segment = whole.split(';')[0];
      // A segment that cannot be decoded is read with its encoded @ (%40) as one.
      let text = segment.replace(/%40/gi, '@');
      try {
        text = decodeURIComponent(segment);
      } catch (e) {}
      if (/[^@\\s/]+@[^@\\s/]+\\.\\p{L}{2,}/iu.test(text)) return '[email]';
      // A phone or an order number, however it is written or encoded.
      const number = /\\+?\\d[\\d\\s().-]{7,}\\d/g;
      return (text.match(number) || []).some((m) => m.replace(/\\D/g, '').length >= 9) ? text.replace(number, '[number]') : segment;
    });
    return url.origin + path.join('/');
  };
  const frames = Array.from(document.querySelectorAll('iframe')).filter((f) => f.src).map((f) => bare(f.src));
  const scripts = Array.from(document.querySelectorAll('script[src]')).filter((s) => s.src).map((s) => bare(s.src));
  const CARD = /cc-number|card.?number|cardnumber|credit.?card/i;
  // The action attribute, not f.action: a control named "action" shadows that property.
  const actionOf = (f) => {
    const a = f.getAttribute('action');
    try {
      // Against the page's base, as the browser submits it (<base href> included).
      return new URL(a === null || a === '' ? location.href : a, document.baseURI).href;
    } catch (e) {
      return location.href;
    }
  };
  const forms = Array.from(document.forms).map((f) => ({
    action: bare(actionOf(f)),
    method: (f.getAttribute('method') || '').toLowerCase(),
    hasCardField: Array.from(f.elements).some((el) =>
      CARD.test((el.getAttribute('autocomplete') || '') + ' ' + (el.getAttribute('name') || '') + ' ' + (el.id || '') + ' ' + labelOf(el))),
  }));
  const h1 = document.querySelector('h1');
  const title = clip(onlyWords(mask([document.title, h1 ? h1.textContent : ''].join(' | '))));
  const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 300)
    .map((a) => ({ text: clip(onlyWords(mask(a.textContent))).slice(0, 80), href: bare(a.href) }));
  return {
    url: bare(location.href),
    title,
    frames,
    scripts,
    forms,
    links,
    fields: fields.map((f) => ({ ...f, placeholder: onlyWords(mask(f.placeholder)) })),
    texts,
  };
})()`;

/**
 * Installed in every page Browser Pay watches: remembers which fields received typing (by the buyer or the
 * agent), so `PAGE_SNAPSHOT_SCRIPT` can tell an address the page filled in from one somebody typed. It
 * keeps the fields only, never what was typed.
 */
export const TYPED_FIELDS_WATCH_SCRIPT = `(() => {
  const key = Symbol.for('sapiom.typedFields');
  if (window[key]) return;
  const typed = new WeakSet();
  Object.defineProperty(window, key, { value: typed });
  // Only what changes a value: tabbing through a field the page filled in does not make it typed.
  for (const type of ['input', 'change', 'paste']) {
    document.addEventListener(type, (event) => { if (event.target) typed.add(event.target); }, true);
  }
})()`;

/** The page as the backend reads it, with the redirects the browser followed to reach it. */
export interface PageSnapshot {
  url: string;
  title: string;
  frames: string[];
  scripts: string[];
  forms: { action: string; method: string; hasCardField: boolean }[];
  links: { text: string; href: string }[];
  fields: Record<string, unknown>[];
  texts: { text: string; hidden: string | null }[];
  redirects: string[];
}

/** What fits the backend's request limit with room to spare. */
export const PAGE_SNAPSHOT_MAX_BYTES = 90_000;

/** An email in a URL path segment: a name, `@`, and a domain ending in letters (`ada@gmail.com`). */
const EMAIL_IN_PATH = /[^@\s/]+@[^@\s/]+\.[a-z]{2,}/i;

function decodedSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * A URL as the checks read it: origin and path only. A query or fragment can carry a session token, and
 * credentials never leave; a `tel:` or `mailto:` link keeps its scheme alone.
 */
export function bareUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    // A path can carry the buyer: an email in it, or a long number (a phone, an order or account id). A
    // package's scope or version (`@popperjs/core@2`, `bootstrap@5.3.0`) is no email and stays.
    const path = url.pathname
      .split("/")
      .map((segment) =>
        EMAIL_IN_PATH.test(decodedSegment(segment))
          ? "[email]"
          : segment.replace(/\d{9,}/g, "[number]"),
      )
      .join("/");
    return `${url.origin}${path}`;
  }
  return url.protocol;
}

/** The snapshot with every URL in it reduced to what the checks read (`bareUrl`). */
export function withBareUrls(page: PageSnapshot): PageSnapshot {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...page,
    url: bareUrl(page.url),
    redirects: list(page.redirects).map(bareUrl),
    frames: list(page.frames).map(bareUrl),
    scripts: list(page.scripts).map(bareUrl),
    forms: list(page.forms).map((form) => ({
      ...form,
      action: bareUrl(form.action),
    })),
    links: list(page.links).map((link) => ({
      ...link,
      href: bareUrl(link.href),
    })),
  };
}

/**
 * The snapshot cut to `maxBytes` of JSON. Text the buyer cannot see goes first (it is where instructions
 * hide), then visible text in page order; the lists are capped, and halved until they fit. Never longer
 * than given.
 */
export function trimSnapshot(
  page: PageSnapshot,
  maxBytes = PAGE_SNAPSHOT_MAX_BYTES,
): PageSnapshot {
  const size = (value: unknown) =>
    Buffer.byteLength(JSON.stringify(value), "utf8");
  if (size(page) <= maxBytes) return page;
  const capped: PageSnapshot = {
    ...page,
    links: page.links.slice(0, 150),
    scripts: page.scripts.slice(0, 100),
    frames: page.frames.slice(0, 50),
    // A hidden input is read by no check: dropped first, so filler cannot use up the cap.
    fields: page.fields
      .filter((field) => field.type !== "hidden")
      .slice(0, 200),
    forms: page.forms.slice(0, 50),
    redirects: page.redirects.slice(-20),
    title: page.title.slice(0, 500),
    texts: [],
  };
  const lists = [
    "links",
    "scripts",
    "frames",
    "fields",
    "forms",
    "redirects",
  ] as const;
  while (size(capped) > maxBytes) {
    const longest = lists.reduce((a, b) =>
      size(capped[a]) >= size(capped[b]) ? a : b,
    );
    if (capped[longest].length === 0) {
      capped.url = capped.url.slice(0, 2048);
      return size(capped) > maxBytes ? { ...capped, title: "" } : capped;
    }
    (capped[longest] as unknown[]).splice(
      Math.floor(capped[longest].length / 2),
    );
  }
  const ordered = [
    ...page.texts.filter((text) => text.hidden !== null),
    ...page.texts.filter((text) => text.hidden === null),
  ];
  let budget = maxBytes - size(capped);
  for (const text of ordered) {
    const cost = size(text) + 1;
    if (cost > budget) break;
    capped.texts.push(text);
    budget -= cost;
  }
  return capped;
}
