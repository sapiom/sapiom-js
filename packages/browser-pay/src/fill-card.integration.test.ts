import http from "node:http";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "playwright";
import { fillCard, type CardToFill, type PageLike } from "./fill-card";

const CARD: CardToFill = {
  number: "4000000000000002",
  expMonth: 3,
  expYear: 2029,
  cvc: "321",
  name: "Test Buyer",
};

/** Formats digits as the page types them, like Shopify's and Stripe's masks. */
const MASKS = `<script>
function maskCard(el){el.addEventListener('input',()=>{const d=el.value.replace(/\\D/g,'').slice(0,19);el.value=d.replace(/(.{4})/g,'$1 ').trim();});}
function maskExpiry(el){el.addEventListener('input',()=>{const d=el.value.replace(/\\D/g,'').slice(0,4);el.value=d.length>2?d.slice(0,2)+' / '+d.slice(2):d;});}
</script>`;

function field(attrs: string, title: string, mask = ""): string {
  return `<!doctype html><title>${title}</title>${MASKS}<input ${attrs} style="width:200px;height:30px">
<script>${mask}</script>`;
}

/** Card-iframe documents, served from the second origin. */
const FRAMES: Record<string, string> = {
  "/shopify/number": field(
    'id="number" name="number" autocomplete="cc-number" placeholder="Card number"',
    "Field container for: Card number",
    "maskCard(document.querySelector('input'))",
  ),
  "/shopify/expiry": field(
    'id="expiry" name="expiry" autocomplete="cc-exp" placeholder="Expiration date (MM / YY)"',
    "Field container for: Expiration date (MM / YY)",
    "maskExpiry(document.querySelector('input'))",
  ),
  "/shopify/cvc": field(
    'id="verification_value" name="verification_value" autocomplete="cc-csc" placeholder="Security code"',
    "Field container for: Security code",
  ),
  "/shopify/name": field(
    'id="name" name="name" autocomplete="cc-name" placeholder="Name on card"',
    "Field container for: Name on card",
  ),
  // Like Shopify's card vault: every card input is in the frame, only one is on screen.
  "/vault/number": `<!doctype html><title>Field container for: Card number</title>
<input name="name" autocomplete="cc-name" style="position:absolute;left:-9999px;width:200px;height:30px">
<input name="expiry" autocomplete="cc-exp" style="position:absolute;left:-9999px;width:200px;height:30px">
<input name="verification_value" autocomplete="cc-csc" style="position:absolute;left:-9999px;width:200px;height:30px">
<input id="real" name="number" autocomplete="cc-number" placeholder="Card number" style="width:200px;height:30px">`,
  // Shopify's checkout today: each field's frame holds aria-hidden honeypot copies of the others.
  // The number frame's expiry honeypot sits in view and uncovered, so only its marker rules it out.
  "/pci/number": `<!doctype html><title>Field container for: Card number</title>${MASKS}
<input id="number" name="number" autocomplete="cc-number" placeholder="Card number" style="width:200px;height:30px">
<input id="expiry" name="expiry" autocomplete="cc-exp" class="visually-hidden" aria-hidden="true" data-honeypot-field tabindex="-1" style="position:absolute;left:250px;top:0;width:2px;height:2px">
<input id="verification_value" name="verification_value" autocomplete="cc-csc" class="visually-hidden" aria-hidden="true" data-honeypot-field tabindex="-1" style="position:absolute;left:260px;top:0;width:2px;height:2px">
<script>maskCard(document.getElementById('number'))</script>`,
  "/pci/expiry": `<!doctype html><title>Field container for: Expiration date (MM / YY)</title>${MASKS}
<input id="number" name="number" autocomplete="cc-number" class="visually-hidden" aria-hidden="true" data-honeypot-field tabindex="-1" style="position:absolute;left:-2px;top:-2px;width:2px;height:2px">
<input id="expiry" name="expiry" autocomplete="cc-exp" placeholder="Expiration date (MM / YY)" style="width:200px;height:30px">
<script>maskExpiry(document.getElementById('expiry'))</script>`,
  "/pci/cvc": field(
    'id="verification_value" name="verification_value" autocomplete="cc-csc" placeholder="Security code"',
    "Field container for: Security code",
  ),
  // The issue-date frame, which Shopify collapses to no viewport: copies without the honeypot
  // marker, sized like Shopify's clipped 2px inputs so they pass the size filter.
  "/pci/issue_date": `<!doctype html><title>Field container for: Issue date (MM / YY)</title>
<input name="expiry_month" autocomplete="cc-exp-month" style="position:absolute;left:0;top:0;width:2px;height:2px;clip:rect(0 0 0 0)">
<input name="expiry_year" autocomplete="cc-exp-year" style="position:absolute;left:4px;top:0;width:2px;height:2px;clip:rect(0 0 0 0)">
<input name="verification_value" autocomplete="cc-csc" style="position:absolute;left:8px;top:0;width:2px;height:2px;clip:rect(0 0 0 0)">`,
  // A copy parked to the right, where scrolling sideways could reach it, before the real input.
  "/vault/right": `<!doctype html><title>Field container for: Card number</title>
<input id="copy" name="number" autocomplete="cc-number" style="position:absolute;left:9999px;top:0;width:200px;height:30px">
<input id="real" name="number" autocomplete="cc-number" placeholder="Card number" style="width:200px;height:30px">`,
  // One frame with stacked fields, shorter than its content, so expiry and CVC start below its fold.
  "/card-stack": `<!doctype html><title>Card details</title>
<input name="cardnumber" autocomplete="cc-number" style="display:block;margin-top:10px;width:200px;height:30px">
<input name="exp-date" autocomplete="cc-exp" placeholder="MM / YY" style="display:block;margin-top:70px;width:80px;height:30px">
<input name="cvc" autocomplete="cc-csc" style="display:block;margin-top:20px;width:60px;height:30px">`,
  // A copy parked below the frame's fold, before the real input that is in view.
  "/vault/below": `<!doctype html><title>Field container for: Card number</title>
<input id="copy" name="number" autocomplete="cc-number" style="position:absolute;left:0;top:400px;width:200px;height:30px">
<input id="real" name="number" autocomplete="cc-number" placeholder="Card number" style="width:200px;height:30px">`,
  // A card-number input at the top of its own frame; used where the frame sits below the page's fold.
  "/lone-number": `<!doctype html><title>Card</title>
<input id="other" autocomplete="cc-number" style="width:200px;height:30px">`,
  // A scrollbox whose real input sits below its fold, followed closely by a duplicate.
  "/box-card": `<!doctype html><title>Card</title>
<div id="box" style="height:60px;overflow:auto">
  <div style="height:200px"></div>
  <input id="real" autocomplete="cc-number" style="display:block;width:200px;height:30px">
  <input id="dup" autocomplete="cc-number" style="display:block;margin-top:15px;width:200px;height:30px">
  <div style="height:200px"></div>
</div>
<input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:20px">
<input autocomplete="cc-csc" style="width:60px;height:20px">`,
  // The real input is bare `number`; a stronger-attributed cc-number copy sits below the fold.
  "/vault/strong-copy": `<!doctype html><title>Field container for: Card number</title>
<input id="copy" autocomplete="cc-number" style="position:absolute;left:0;top:400px;width:200px;height:30px">
<input id="real" name="number" placeholder="Card number" style="width:200px;height:30px">`,
  // A payment frame with a visible billing house number above its below-fold card number.
  "/vault/billing": `<!doctype html><title>Secure payment input frame</title>
<input id="house" name="number" aria-label="House number" style="width:200px;height:30px">
<input id="ccnum" autocomplete="cc-number" style="position:absolute;left:0;top:400px;width:200px;height:30px">
<input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:20px">
<input autocomplete="cc-csc" style="width:60px;height:20px">`,
  // A card frame whose only number field is a billing number labelled just "Number".
  "/vault/billing-id": `<!doctype html><title>Secure payment input frame</title>
<label>Number <input id="billing_number" name="number" style="width:200px;height:30px"></label>
<input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:20px">
<input autocomplete="cc-csc" style="width:60px;height:20px">`,
  // The real input is a genuinely bare `number`; a cc-number copy sits below the fold before it.
  "/vault/bare-real": `<!doctype html><title>Field container for: Card number</title>
<input id="copy" autocomplete="cc-number" style="position:absolute;left:0;top:400px;width:200px;height:30px">
<input id="real" name="number" style="width:200px;height:30px">`,
  // A payment frame with a visible purchase-order number above its below-fold card number.
  "/vault/po": `<!doctype html><title>Secure payment input frame</title>
<label>Purchase order number <input id="po" name="number" style="width:200px;height:30px"></label>
<input id="ccnum" autocomplete="cc-number" style="position:absolute;left:0;top:400px;width:200px;height:30px">
<input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:20px">
<input autocomplete="cc-csc" style="width:60px;height:20px">`,
  "/stripe/card": `<!doctype html><title>Secure card payment input frame</title>${MASKS}
<input name="cardnumber" autocomplete="cc-number" placeholder="Card number" style="width:200px;height:30px">
<input name="exp-date" autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px">
<input name="cvc" autocomplete="cc-csc" placeholder="CVC" style="width:60px;height:30px">
<input name="postal" autocomplete="postal-code" placeholder="ZIP" style="width:60px;height:30px">
<script>maskCard(document.querySelector('[name=cardnumber]'));maskExpiry(document.querySelector('[name=exp-date]'));</script>`,
  "/braintree/number": field(
    'id="credit-card-number" name="credit-card-number"',
    "Secure Credit Card Frame - Credit Card Number",
  ),
  "/braintree/month": field(
    'id="expiration-month" name="expiration-month" maxlength="2"',
    "Secure Credit Card Frame - Expiration Month",
  ),
  "/braintree/year": field(
    'id="expiration-year" name="expiration-year" maxlength="4"',
    "Secure Credit Card Frame - Expiration Year",
  ),
  "/braintree/cvv": field(
    'id="cvv" name="cvv"',
    "Secure Credit Card Frame - CVV",
  ),
  "/adyen/number": field(
    'data-fieldtype="encryptedCardNumber"',
    "Iframe for card number",
  ),
  "/adyen/expiry": field(
    'data-fieldtype="encryptedExpiryDate" placeholder="MM/YY"',
    "Iframe for expiry date",
    "maskExpiry(document.querySelector('input'))",
  ),
  "/adyen/cvc": field(
    'data-fieldtype="encryptedSecurityCode"',
    "Iframe for security code",
  ),
};

/** Top-level checkout pages; FRAME_ORIGIN is replaced with the card-iframe origin. */
const DECOYS = `<label>Email <input name="email" autocomplete="email" style="width:200px;height:30px"></label>
<label>Phone number <input name="phone" autocomplete="tel" style="width:200px;height:30px"></label>
<label>Apartment, suite <input name="address2" style="width:200px;height:30px"></label>
<input type="hidden" name="checkout[number]" value="x">`;

const frame = (path: string) =>
  `<iframe src="FRAME_ORIGIN${path}" style="width:320px;height:60px"></iframe>`;

const PAGES: Record<string, string> = {
  "/shopify": `<!doctype html><title>Checkout - Example Store</title>${DECOYS}
${frame("/shopify/number")}${frame("/shopify/expiry")}${frame("/shopify/cvc")}${frame("/shopify/name")}`,
  // Each card frame sits in a `data-protected-input` wrapper; the expiry's carries a transparent
  // layer over the frame that takes the pointer.
  "/shopify-protected": `<!doctype html><title>Checkout - Example Store</title>${DECOYS}
<div data-protected-input="true">${frame("/pci/number")}</div>
<div data-protected-input="true" style="position:relative;display:inline-block">${frame("/pci/expiry")}<div id="overlay" style="position:absolute;inset:0"></div></div>
<div data-protected-input="true">${frame("/pci/cvc")}</div>
<div data-protected-input="true"><iframe src="FRAME_ORIGIN/pci/issue_date" style="width:0;height:0;border:0"></iframe></div>`,
  "/stripe": `<!doctype html><title>Checkout</title>${DECOYS}<iframe src="FRAME_ORIGIN/stripe/card" style="width:600px;height:80px"></iframe>`,
  "/braintree": `<!doctype html><title>Checkout</title>${DECOYS}
${frame("/braintree/number")}${frame("/braintree/month")}${frame("/braintree/year")}${frame("/braintree/cvv")}`,
  "/adyen": `<!doctype html><title>Checkout</title>${DECOYS}${frame("/adyen/number")}${frame("/adyen/expiry")}${frame("/adyen/cvc")}`,
  "/plain": `<!doctype html><title>Checkout</title>${DECOYS}
<label>Card number <input id="ccnum" style="width:200px;height:30px"></label>
<label>Month <select id="m" autocomplete="cc-exp-month"><option value="">MM</option>${Array.from({ length: 12 }, (_, i) => `<option value="${String(i + 1).padStart(2, "0")}">${String(i + 1).padStart(2, "0")}</option>`).join("")}</select></label>
<label>Year <select id="y" autocomplete="cc-exp-year"><option value="">YYYY</option>${[2027, 2028, 2029, 2030].map((y) => `<option value="${y}">${y}</option>`).join("")}</select></label>
<label>CVV <input id="cvv" style="width:60px;height:30px"></label>`,
  "/delayed": `<!doctype html><title>Checkout</title>${DECOYS}
<script>setTimeout(() => {
  for (const p of ["/shopify/number", "/shopify/expiry", "/shopify/cvc"]) {
    const f = document.createElement("iframe");
    f.src = "FRAME_ORIGIN" + p;
    f.style.cssText = "width:320px;height:60px";
    document.body.appendChild(f);
  }
}, 1500)</script>`,
  "/none": `<!doctype html><title>Checkout</title>${DECOYS}`,
  "/untrusted": `<!doctype html><title>Checkout</title>${DECOYS}
<iframe src="OTHER_ORIGIN/evil" style="width:600px;height:80px"></iframe>
${frame("/shopify/number")}${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/titled": `<!doctype html><title>Card Number</title>
<label>Email <input name="email" autocomplete="email" style="width:200px;height:30px"></label>
<label>Card <input name="cardnumber" style="width:200px;height:30px"></label>
<label>Expiry <input name="exp-date" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVC <input name="cvc" style="width:60px;height:30px"></label>`,
  "/select-reset": `<!doctype html><title>Checkout</title>
<label>Card number <input id="ccnum" style="width:200px;height:30px"></label>
<select id="m" autocomplete="cc-exp-month"><option value="">MM</option><option value="03">03</option></select>
<select id="y" autocomplete="cc-exp-year"><option value="">YYYY</option><option value="2029">2029</option></select>
<label>CVV <input id="cvv" style="width:60px;height:30px"></label>
<script>document.getElementById("m").addEventListener("change", (e) => { e.target.value = ""; });</script>`,
  "/stray-month": `<!doctype html><title>Checkout</title>${MASKS}
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px">
<input id="month" autocomplete="cc-exp-month" style="width:40px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">
<script>maskExpiry(document.getElementById("exp"));</script>`,
  "/padded": `<!doctype html><title>Checkout</title>${MASKS}
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" maxlength="9" placeholder="Expiration" style="width:80px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">
<script>maskExpiry(document.getElementById("exp"));</script>`,
  "/four-digit": `<!doctype html><title>Checkout</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" maxlength="9" placeholder="Expiration" style="width:90px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">
<script>
const exp = document.getElementById("exp");
exp.addEventListener("input", () => { const d = exp.value.replace(/\\D/g, "").slice(0, 6); exp.value = d.length > 2 ? d.slice(0, 2) + " / " + d.slice(2) : d; });
exp.addEventListener("blur", () => { const y = exp.value.split("/")[1] || ""; exp.setAttribute("aria-invalid", String(y.trim().length !== 4)); });
</script>`,
  "/pattern-four": `<!doctype html><title>Checkout</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" pattern="\\d{2}/\\d{4}" style="width:90px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">`,
  "/srcdoc": `<!doctype html><title>Checkout</title>
<iframe style="width:600px;height:80px" srcdoc='<input autocomplete="cc-number" style="width:200px;height:30px"><input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"><input autocomplete="cc-csc" style="width:60px;height:30px">'></iframe>`,
  "/mmyy-pattern": `<!doctype html><title>Checkout</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" pattern="\\d{4}" style="width:90px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">
<script>
const e = document.getElementById("exp");
e.addEventListener("input", () => { e.value = e.value.replace(/\\D/g, "").slice(0, 4); });
</script>`,
  "/yy-placeholder-four-pattern": `<!doctype html><title>Checkout</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" placeholder="MM/YY" pattern="\\d{2}/\\d{4}" style="width:90px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">`,
  "/autofill-copies": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/number" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/below-fold": `<!doctype html><title>Checkout</title>
<label>Email <input name="email" autocomplete="email" style="width:200px;height:30px"></label>
<div style="height:3000px"></div>
<label>Card number <input id="ccnum" autocomplete="cc-number" style="width:200px;height:30px"></label>
<label>Expiry <input id="exp" autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input id="cvv" autocomplete="cc-csc" style="width:60px;height:30px"></label>`,
  "/month-names": `<!doctype html><title>Checkout</title>
<label>Card number <input id="ccnum" style="width:200px;height:30px"></label>
<select id="m" autocomplete="cc-exp-month"><option value="">Month</option>${["January", "February", "March", "April"].map((n) => `<option>${n}</option>`).join("")}</select>
<select id="y" autocomplete="cc-exp-year"><option value="">Year</option><option>2029</option></select>
<label>CVV <input id="cvv" style="width:60px;height:30px"></label>`,
  "/compact": `<!doctype html><title>Checkout</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input id="exp" autocomplete="cc-exp" maxlength="4" style="width:90px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">`,
  "/copy-right": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/right" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/smooth": `<!doctype html><html style="scroll-behavior:smooth"><title>Checkout</title>
<label>Email <input name="email" autocomplete="email" style="width:200px;height:30px"></label>
<div style="height:3000px"></div>
<label>Card number <input id="ccnum" autocomplete="cc-number" style="width:200px;height:30px"></label>
<label>Expiry <input id="exp" autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input id="cvv" autocomplete="cc-csc" style="width:60px;height:30px"></label></html>`,
  "/stacked-frame": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/card-stack" style="width:320px;height:80px"></iframe>`,
  "/copy-below": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/below" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/form-then-frame": `<!doctype html><title>Checkout</title>
<div style="height:2000px"></div>
<label>Card number <input id="ccnum" autocomplete="cc-number" style="width:200px;height:30px"></label>
<label>Expiry <input id="exp" autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input id="cvv" autocomplete="cc-csc" style="width:60px;height:30px"></label>
<div style="height:500px"></div>
<iframe src="FRAME_ORIGIN/lone-number" style="width:320px;height:60px"></iframe>`,
  "/scrollbox-frame": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/box-card" style="width:320px;height:140px"></iframe>`,
  "/vault-below-fold": `<!doctype html><title>Checkout</title>
<div style="height:2000px"></div>
<iframe src="FRAME_ORIGIN/vault/below" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/address-number": `<!doctype html><title>Checkout</title>
<label>House number <input id="house" name="number" style="width:200px;height:30px"></label>
<div style="height:2000px"></div>
<label>Card number <input id="ccnum" autocomplete="cc-number" style="width:200px;height:30px"></label>
<label>Expiry <input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input autocomplete="cc-csc" style="width:60px;height:30px"></label>`,
  "/strong-copy": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/strong-copy" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  // QA's page (Baptiste, Nov 8): a billing "Number" before a card number labelled in another
  // language with no autocomplete, on the page's own origin.
  "/billing-number": `<!doctype html><title>Checkout</title>
<label>Number <input id="billing_number" name="number" style="width:200px;height:30px"></label>
<label>Kartennummer <input id="kn" name="kn" style="width:200px;height:30px"></label>
<label>Expiry <input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input autocomplete="cc-csc" style="width:60px;height:30px"></label>`,
  "/billing-card-number": `<!doctype html><title>Checkout</title>
<label>Card number <input id="billing_card_number" name="billing_card_number" style="width:200px;height:30px"></label>
<label>Expiry <input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input autocomplete="cc-csc" style="width:60px;height:30px"></label>`,
  // The cardholder's address before the cardholder's name, neither with autocomplete.
  "/cardholder-address": `<!doctype html><title>Checkout</title>
<label>Card number <input id="ccnum" style="width:200px;height:30px"></label>
<label>Expiry <input autocomplete="cc-exp" placeholder="MM / YY" style="width:80px;height:30px"></label>
<label>CVV <input autocomplete="cc-csc" style="width:60px;height:30px"></label>
<label>Address <input id="billing_cardholder_address" name="billing_cardholder_address" style="width:200px;height:30px"></label>
<label>Phone <input id="cardholder_phone" name="cardholder_phone" style="width:200px;height:30px"></label>
<label>Name on card <input id="cardholder_name" name="cardholder_name" style="width:200px;height:30px"></label>`,
  // A sandboxed frame replacing its own `parent` global to look same-origin.
  "/sandboxed-spoof": `<!doctype html><title>Checkout</title>
<iframe sandbox="allow-scripts" style="width:600px;height:80px" srcdoc='<script>window.parent = { document: {} };</script><input autocomplete="cc-number" style="width:200px;height:30px"><input autocomplete="cc-exp" style="width:80px;height:30px"><input autocomplete="cc-csc" style="width:60px;height:30px">'></iframe>`,
  // Month names over zero-based values: March is value 2, and April's value is 3.
  "/zero-based-months": `<!doctype html><title>Checkout</title>
<label>Card number <input id="ccnum" style="width:200px;height:30px"></label>
<select id="m" autocomplete="cc-exp-month"><option value="">Month</option>${["January", "February", "March", "April"].map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select>
<select id="y" autocomplete="cc-exp-year"><option value="">Year</option><option>2029</option></select>
<label>CVV <input id="cvv" style="width:60px;height:30px"></label>`,
  "/billing-id-frame": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/billing-id" style="width:320px;height:80px"></iframe>`,
  "/billing-frame": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/billing" style="width:320px;height:80px"></iframe>`,
  "/bare-real": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/bare-real" style="width:320px;height:60px"></iframe>
${frame("/shopify/expiry")}${frame("/shopify/cvc")}`,
  "/po-frame": `<!doctype html><title>Checkout</title>
<iframe src="FRAME_ORIGIN/vault/po" style="width:320px;height:80px"></iframe>`,
  "/sandboxed": `<!doctype html><title>Checkout</title>
<iframe sandbox="allow-scripts" style="width:600px;height:80px" srcdoc='<input autocomplete="cc-number" style="width:200px;height:30px"><input autocomplete="cc-exp" style="width:80px;height:30px"><input autocomplete="cc-csc" style="width:60px;height:30px">'></iframe>`,
};

/** The same lookup as the interceptor tests: CI has system Chrome, not Playwright's bundled build. */
function findChromium(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((candidate): candidate is string => Boolean(candidate));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found) return found;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require("playwright").chromium.executablePath() as string;
    return path && existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

const chromiumPath = findChromium();
if (!chromiumPath) {
  process.stderr.write(
    "browser-pay: skipping fillCard integration tests. Install Google Chrome or Chromium, or set CHROME_PATH.\n",
  );
}

function serve(
  handler: (path: string) => string | undefined,
): Promise<http.Server> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = handler(req.url ?? "/");
      res.writeHead(body ? 200 : 404, { "content-type": "text/html" });
      res.end(body ?? "not found");
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

(chromiumPath ? describe : describe.skip)(
  "fillCard (Chromium, cross-origin card iframes)",
  () => {
    // A test types into real frames; on a shared CI runner the first one after launch can take >5s.
    jest.setTimeout(30_000);

    let browser: Browser;
    let top: http.Server;
    let frames: http.Server;
    let other: http.Server;
    let topUrl: string;
    let frameOrigin: string;
    let otherOrigin: string;

    // The fixture card iframes are on plain-http localhost, not a built-in card-vault host.
    const fill = (page: Page, opts: { timeoutMs?: number } = {}) =>
      fillCard(page as unknown as PageLike, CARD, {
        keyDelayMs: 5,
        frameOrigins: [frameOrigin],
        ...opts,
      });

    beforeAll(async () => {
      frames = await serve((p) => FRAMES[p]);
      // Same host, different hostname spelling: localhost vs 127.0.0.1 are different origins.
      frameOrigin = `http://localhost:${(frames.address() as AddressInfo).port}`;
      // An unrelated embedded iframe that advertises card fields.
      other = await serve((p) =>
        p === "/evil"
          ? `<!doctype html><title>Card</title>
<input autocomplete="cc-number" style="width:200px;height:30px">
<input autocomplete="cc-exp" style="width:80px;height:30px">
<input autocomplete="cc-csc" style="width:60px;height:30px">`
          : undefined,
      );
      otherOrigin = `http://localhost:${(other.address() as AddressInfo).port}`;
      top = await serve((p) =>
        PAGES[p]
          ?.replace(/FRAME_ORIGIN/g, frameOrigin)
          .replace(/OTHER_ORIGIN/g, otherOrigin),
      );
      topUrl = `http://127.0.0.1:${(top.address() as AddressInfo).port}`;
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ executablePath: chromiumPath });
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      // Keep-alive sockets from the frames hold the servers (and Jest) open after close().
      for (const server of [top, frames, other]) {
        server?.closeAllConnections();
        server?.close();
      }
    }, 30_000);

    async function open(path: string): Promise<Page> {
      const page = await browser.newPage();
      await page.goto(`${topUrl}${path}`, { waitUntil: "load" });
      return page;
    }

    const valueIn = async (page: Page, urlPart: string, selector = "input") => {
      const f = page.frames().find((fr) => fr.url().includes(urlPart));
      return f!.locator(selector).first().inputValue();
    };

    it("fills Shopify's one-iframe-per-field card form, masks included, and skips decoys", async () => {
      const page = await open("/shopify");
      const result = await fill(page);
      expect(result).toMatchObject({
        ok: true,
        missing: [],
        unconfirmed: [],
        untrusted: [],
      });
      expect(result.filled).toEqual(["number", "expiry", "cvc", "name"]);
      expect(await valueIn(page, "/shopify/number")).toBe(
        "4000 0000 0000 0002",
      );
      expect(await valueIn(page, "/shopify/expiry")).toBe("03 / 29");
      expect(await valueIn(page, "/shopify/cvc")).toBe("321");
      expect(await page.locator('[name="phone"]').inputValue()).toBe("");
      expect(await page.locator('[name="email"]').inputValue()).toBe("");
      expect(result.origins.number).toBe(frameOrigin);
      await page.close();
    });

    it("fills Shopify's combined expiry under a pointer-taking overlay and never types into honeypots or a hidden frame", async () => {
      const page = await open("/shopify-protected");
      const result = await fill(page);
      expect(result).toMatchObject({
        ok: true,
        filled: ["number", "expiry", "cvc"],
        missing: [],
        unconfirmed: [],
      });
      expect(await valueIn(page, "/pci/number", "#number")).toBe(
        "4000 0000 0000 0002",
      );
      expect(await valueIn(page, "/pci/expiry", "#expiry")).toBe("03 / 29");
      expect(await valueIn(page, "/pci/cvc")).toBe("321");
      for (const [path, selector] of [
        ["/pci/number", "#expiry"],
        ["/pci/number", "#verification_value"],
        ["/pci/expiry", "#number"],
        ["/pci/issue_date", "[name=expiry_month]"],
        ["/pci/issue_date", "[name=expiry_year]"],
        ["/pci/issue_date", "[name=verification_value]"],
      ])
        expect(await valueIn(page, path, selector)).toBe("");
      await page.close();
    });

    it("fills Stripe Elements' single iframe and leaves the postal code alone", async () => {
      const page = await open("/stripe");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(result.filled).toEqual(["number", "expiry", "cvc"]);
      expect(await valueIn(page, "/stripe/card", "[name=exp-date]")).toBe(
        "03 / 29",
      );
      expect(await valueIn(page, "/stripe/card", "[name=postal]")).toBe("");
      await page.close();
    });

    it("fills Braintree hosted fields with split month and year", async () => {
      const page = await open("/braintree");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(result.filled).toEqual(["number", "expMonth", "expYear", "cvc"]);
      expect(await valueIn(page, "/braintree/month")).toBe("03");
      expect(await valueIn(page, "/braintree/year")).toBe("2029");
      await page.close();
    });

    it("fills Adyen secured fields by their data-fieldtype", async () => {
      const page = await open("/adyen");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(result.filled).toEqual(["number", "expiry", "cvc"]);
      await page.close();
    });

    it("fills plain inputs and expiry selects on the page itself", async () => {
      const page = await open("/plain");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(result.filled).toEqual(["number", "expMonth", "expYear", "cvc"]);
      expect(await page.locator("#m").inputValue()).toBe("03");
      expect(await page.locator("#y").inputValue()).toBe("2029");
      await page.close();
    });

    it("waits for card iframes that load after the page", async () => {
      const page = await open("/delayed");
      const result = await fill(page);
      expect(result).toMatchObject({ ok: true, missing: [] });
      await page.close();
    }, 20_000);

    it("never types into an iframe on an origin it was not given, and names it", async () => {
      const page = await open("/untrusted");
      const result = await fill(page);
      expect(result).toMatchObject({ ok: true, untrusted: [otherOrigin] });
      expect(Object.values(result.origins)).toEqual([
        frameOrigin,
        frameOrigin,
        frameOrigin,
      ]);
      const evil = page.frames().find((f) => f.url().startsWith(otherOrigin))!;
      for (const ac of ["cc-number", "cc-exp", "cc-csc"])
        expect(await evil.locator(`[autocomplete=${ac}]`).inputValue()).toBe(
          "",
        );
      await page.close();
    });

    it("does not read the page title as a field's label", async () => {
      const page = await open("/titled");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator('[name="email"]').inputValue()).toBe("");
      expect(await page.locator('[name="cardnumber"]').inputValue()).toBe(
        CARD.number,
      );
      await page.close();
    });

    it("reports a select its change handler reset as unconfirmed", async () => {
      const page = await open("/select-reset");
      const result = await fill(page);
      expect(result).toMatchObject({ ok: false, missing: ["expiry"] });
      expect(result.unconfirmed).toContain("expMonth");
      await page.close();
    });

    it("uses the combined expiry when only one split field exists", async () => {
      const page = await open("/stray-month");
      const result = await fill(page);
      expect(result).toMatchObject({
        ok: true,
        filled: ["number", "expiry", "cvc"],
      });
      expect(await page.locator("#exp").inputValue()).toBe("03 / 29");
      expect(await page.locator("#month").inputValue()).toBe("");
      await page.close();
    });

    it("types a two-digit year into a padded MM / YY mask with a long maxlength", async () => {
      const page = await open("/padded");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("03 / 29");
      await page.close();
    });

    it("retries a four-digit year when the field marks two digits invalid", async () => {
      const page = await open("/four-digit");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("03 / 2029");
      await page.close();
    });

    it("types a four-digit year when the field's pattern requires one", async () => {
      const page = await open("/pattern-four");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("03/2029");
      await page.close();
    });

    it("types MMYY into a field whose pattern is four digits in total", async () => {
      const page = await open("/mmyy-pattern");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("0329");
      await page.close();
    });

    it("falls back to a four-digit year behind a YY placeholder when the pattern needs it", async () => {
      const page = await open("/yy-placeholder-four-pattern");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("03/2029");
      await page.close();
    });

    it("types into the on-screen field of a card-vault frame, not its autofill copies", async () => {
      const page = await open("/autofill-copies");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/number"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      for (const name of ["name", "expiry", "verification_value"])
        expect(await vault.locator(`[name=${name}]`).inputValue()).toBe("");
      await page.close();
    });

    it("fills card fields below the fold on the page itself", async () => {
      const page = await open("/below-fold");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#ccnum").inputValue()).toBe(CARD.number);
      expect(await page.locator('[name="email"]').inputValue()).toBe("");
      await page.close();
    });

    it("picks an expiry month select that uses month names", async () => {
      const page = await open("/month-names");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#m").inputValue()).toBe("March");
      await page.close();
    });

    it("falls back to compact MMYY for an unmasked four-character expiry", async () => {
      const page = await open("/compact");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#exp").inputValue()).toBe("0329");
      await page.close();
    });

    it("refuses an unusable card before touching any field, without echoing it", async () => {
      const page = await open("/plain");
      await expect(
        fillCard(
          page as unknown as PageLike,
          { ...CARD, expMonth: Number.NaN },
          { frameOrigins: [frameOrigin] },
        ),
      ).rejects.toThrow(/not usable/);
      await expect(
        fillCard(
          page as unknown as PageLike,
          { ...CARD, cvc: "" },
          { frameOrigins: [frameOrigin] },
        ),
      ).rejects.not.toThrow(new RegExp(CARD.number));
      expect(await page.locator("#ccnum").inputValue()).toBe("");
      await page.close();
    });

    it("ignores an autofill copy parked to the right of a card-vault frame", async () => {
      const page = await open("/copy-right");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/right"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#copy").inputValue()).toBe("");
      await page.close();
    });

    it("fills below-the-fold fields on a page with smooth scrolling", async () => {
      const page = await open("/smooth");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#ccnum").inputValue()).toBe(CARD.number);
      await page.close();
    });

    it("stops typing into a srcdoc card frame that navigated to a data: URL", async () => {
      const page = await open("/srcdoc");
      // Navigate the frame away the moment the number is typed; expiry and CVC must not follow it.
      await page.evaluate(`(() => {
        const f = document.querySelector("iframe");
        f.contentDocument.querySelector("[autocomplete=cc-number]").addEventListener("input", () => {
          f.removeAttribute("srcdoc");
          f.src = "data:text/html,<input autocomplete=cc-exp><input autocomplete=cc-csc>";
        });
      })()`);
      const result = await fill(page, { timeoutMs: 1000 });
      expect(page.frames()[1].url()).toMatch(/^data:/);
      expect(result.ok).toBe(false);
      expect(result.filled).not.toContain("cvc");
      await page.close();
    });

    it("prefers the in-view field over an autofill copy parked below a frame's fold", async () => {
      const page = await open("/copy-below");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/below"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#copy").inputValue()).toBe("");
      await page.close();
    });

    it("prefers a vault frame's in-view field over its copy when the frame is below the page fold", async () => {
      const page = await open("/vault-below-fold");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/below"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#copy").inputValue()).toBe("");
      await page.close();
    });

    it("prefers a vault frame's visible field over a stronger-attributed copy below its fold", async () => {
      const page = await open("/strong-copy");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/strong-copy"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#copy").inputValue()).toBe("");
      await page.close();
    });

    it("prefers a vault frame's visible bare number over a cc-number copy below its fold", async () => {
      const page = await open("/bare-real");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/bare-real"))!;
      expect(await vault.locator("#real").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#copy").inputValue()).toBe("");
      await page.close();
    });

    it("keeps a payment frame's purchase-order number out of the card number", async () => {
      const page = await open("/po-frame");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page.frames().find((f) => f.url().includes("/vault/po"))!;
      expect(await vault.locator("#ccnum").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#po").inputValue()).toBe("");
      await page.close();
    });

    it("keeps a payment frame's visible billing house number out of the card number", async () => {
      const page = await open("/billing-frame");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      const vault = page
        .frames()
        .find((f) => f.url().includes("/vault/billing"))!;
      expect(await vault.locator("#ccnum").inputValue()).toBe(CARD.number);
      expect(await vault.locator("#house").inputValue()).toBe("");
      await page.close();
    });

    it("keeps a visible address field named number out of the card number", async () => {
      const page = await open("/address-number");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#ccnum").inputValue()).toBe(CARD.number);
      expect(await page.locator("#house").inputValue()).toBe("");
      await page.close();
    });

    it("reports the number missing instead of typing it into a billing Number on the page", async () => {
      const page = await open("/billing-number");
      const result = await fill(page, { timeoutMs: 1000 });
      expect(result).toMatchObject({ ok: false, missing: ["number"] });
      expect(result.filled).not.toContain("number");
      expect(await page.locator("#billing_number").inputValue()).toBe("");
      expect(await page.locator("#kn").inputValue()).toBe("");
      await page.close();
    });

    it("never types the number into a field whose name or id says billing, even in a card frame", async () => {
      const page = await open("/billing-id-frame");
      const result = await fill(page, { timeoutMs: 1000 });
      expect(result).toMatchObject({ ok: false, missing: ["number"] });
      expect(await valueIn(page, "/vault/billing-id", "#billing_number")).toBe(
        "",
      );
      await page.close();
    });

    it("fills a card number whose billing-prefixed name says it is the card number", async () => {
      const page = await open("/billing-card-number");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#billing_card_number").inputValue()).toBe(
        CARD.number,
      );
      await page.close();
    });

    it("types the name into the name field, never a cardholder address or phone field", async () => {
      const page = await open("/cardholder-address");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#cardholder_name").inputValue()).toBe(
        CARD.name,
      );
      expect(
        await page.locator("#billing_cardholder_address").inputValue(),
      ).toBe("");
      expect(await page.locator("#cardholder_phone").inputValue()).toBe("");
      await page.close();
    });

    it("never trusts a sandboxed frame that replaces its own parent global", async () => {
      const page = await open("/sandboxed-spoof");
      const result = await fill(page, { timeoutMs: 1000 });
      expect(result).toMatchObject({
        ok: false,
        filled: [],
        untrusted: ["null"],
      });
      await page.close();
    });

    it("picks the month by its name when option values count from zero", async () => {
      const page = await open("/zero-based-months");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#m").inputValue()).toBe("2");
      await page.close();
    });

    it("prefers the page's own below-fold form over a later off-screen iframe", async () => {
      const page = await open("/form-then-frame");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await page.locator("#ccnum").inputValue()).toBe(CARD.number);
      expect(await valueIn(page, "/lone-number", "#other")).toBe("");
      await page.close();
    });

    it("measures a duplicate inside a scrollbox from the box's original position", async () => {
      const page = await open("/scrollbox-frame");
      const result = await fill(page);
      expect(result.ok).toBe(true);
      expect(await valueIn(page, "/box-card", "#real")).toBe(CARD.number);
      expect(await valueIn(page, "/box-card", "#dup")).toBe("");
      await page.close();
    });

    it("fills stacked fields below the fold of a short card frame", async () => {
      const page = await open("/stacked-frame");
      const result = await fill(page);
      expect(result).toMatchObject({
        ok: true,
        filled: ["number", "expiry", "cvc"],
      });
      expect(await valueIn(page, "/card-stack", "[name=cvc]")).toBe(CARD.cvc);
      await page.close();
    });

    it("fills a same-origin srcdoc card frame as the page's own origin", async () => {
      const page = await open("/srcdoc");
      const result = await fill(page);
      expect(result).toMatchObject({ ok: true, untrusted: [] });
      expect(result.origins.number).toBe(topUrl);
      await page.close();
    });

    it("never types into a sandboxed srcdoc frame, whose origin is opaque", async () => {
      const page = await open("/sandboxed");
      const result = await fill(page, { timeoutMs: 1000 });
      expect(result).toMatchObject({
        ok: false,
        filled: [],
        untrusted: ["null"],
      });
      await page.close();
    });

    it("reports what is missing, without values, when there is no card form", async () => {
      const page = await open("/none");
      const result = await fill(page, { timeoutMs: 1000 });
      expect(result).toEqual({
        ok: false,
        filled: [],
        missing: ["number", "expiry", "cvc"],
        unconfirmed: [],
        origins: {},
        untrusted: [],
      });
      expect(JSON.stringify(result)).not.toContain(CARD.number);
      await page.close();
    });
  },
);
