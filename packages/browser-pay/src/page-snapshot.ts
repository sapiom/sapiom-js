/**
 * Reads the checkout page for Sapiom's scam-merchant checks, the moment before the card leaves: its URL,
 * title, every block of text with why a buyer would not see it, fields (labels and types, never what they
 * hold, but for a quantity's number and whether an address was pre-filled), frames, scripts, forms and
 * links. Plain JavaScript in a string, evaluated in the page as is.
 *
 * Keep it identical to the backend's copy (Sapiom `backend/src/commerce/merchant-risk/page-snapshot.ts`),
 * which the checks are written against. `PAGE_SNAPSHOT_VERSION` names the shape both sides expect.
 */
export const PAGE_SNAPSHOT_VERSION = 1;

export const PAGE_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXTS = 2000;
  const MAX_TEXT = 500;
  const clip = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, MAX_TEXT);

  // Only the words the checks read leave the page: every word of their patterns, and the brands a title is
  // checked against (merchant-risk page-snapshot.spec.ts keeps this list complete). Any other word is sent
  // as x's ("Xxx" capitalized, one per letter), so a buyer's name, address or note never leaves however the page shows it; numbers, prices,
  // and the [email@domain] and [phone] marks stay. A listed word keeps its endings (ships, delivered), and
  // a stem of five letters or more an ordinary ending (arriv: arrives). The list also holds every
  // dictionary word starting with such a stem (authorization, cryptocurrency, cancellation), proper names
  // aside, so a check's own vocabulary is never masked while a name glued to a stem still is.
  const WORDS = new Set('above aboveboard accept acceptability acceptable acceptably acceptance acceptances accepted accepting accepts account accountability accountable accountancy accountant accountants accounted accounting accounts act ad add added address addressable addressed addressee addressees addresses addressing adidas adyen aed affirm affirmation affirmations affirmative affirmatively affirmatives affirmed affirming affirms after afterbirth afterbirths afterburner afterburners aftercare aftereffect aftereffects afterglow afterglows afterlife afterlives aftermath aftermaths afternoon afternoons afterpay aftershave aftershaves aftershock aftershocks aftertaste aftertastes afterthought afterthoughts afterward afterwards afterword afterwords agent agents agree agreeable agreeably agreed agreeing agreement agreements agrees ai alerts aliexpress all allowed almost already also amazon amex amount amounted amounting amounts an and annually any anyone app apple applejack apples applesauce apply applying approve approved approves are arriv arrival arrivals arrive arrived arrives arriving as ask asks assistant assistants at atm aud authori authoring authorisation authorisations authorise authorised authorises authorising authoritarian authoritarianism authoritarians authoritative authoritatively authorities authority authorization authorizations authorize authorized authorizes authorizing auto automatically available away back badge badger badgered badgering badgers badges bait balance balanced balances bank banking bbb bday be before beforehand best bestbuy better bettered bettering betterment betters billed billing birth birthdate birthdates birthday birthdays birthed birther birthers birthing birthmark birthmarks birthplace birthplaces birthrate birthrates birthright birthrights births birthstone birthstones bitcoin bitcoins bought box braintree brand branded brandied brandies branding brandish brandished brandishes brandishing brands brandying brl browser browsers btc budget budgetary budgeted budgeting budgets bureau bureaucracies bureaucracy bureaucrat bureaucratic bureaucrats bureaus bureaux business businesses businesslike businessman businessmen businesswoman businesswomen but buy buyer buyers by cad call can cancel cancelation canceled canceling cancellation cancellations cancelled cancelling cancels cannot carbon carbonate carbonated carbonates carbonating carbonation carbons card cardnumber cards cardsharp cardsharps care cart cash cashapp cc cent center centered centerfold centerfolds centering centerpiece centerpieces centers centre centred centrefold centrefolds centrepiece centrepieces centres certificate certificated certificates chance chanced chancel chancelleries chancellery chancellor chancellors chancels chanceries chancery chances change changeable changed changeling changelings changeover changeovers changes charge chargeable charged charger chargers charges chatgpt check checkbook checkbooks checkbox checked checker checkerboard checkerboards checkered checkering checkers checking checklist checklists checkmate checkmated checkmates checkmating checkout checkouts checkpoint checkpoints checkroom checkrooms checks checkup checkups chf city classic classical classically classicism classicist classicists classics claude cny code comes comestible comestibles common commoner commoners commonest commonly commonplace commonplaces commonwealths conditions contact contactable contacted contacting contacts context contexts contextual converts costco could countdown countdowns coupon coupons credit creditable creditably credited crediting creditor creditors credits crypto cryptocurrencies cryptocurrency cryptogram cryptograms cryptographer cryptographers cryptography cs csc currency customer customers customs cvc cvn cvv cybersource czk data date days deal debit debited debiting debits declared decline declined declines deliver deliverance delivered deliverer deliverers deliveries delivering delivers delivery deposit deposited depositing deposition depositions depositor depositories depositors depository deposits desk destination destinations discount discounted discountenance discountenanced discountenances discountenancing discounting discounts dispatch dispatched dispatcher dispatchers dispatches dispatching disputed disregard disregarded disregarding disregards dkk do dob document documentaries documentary documentation documentations documented documenting documents does domain domains don donat donate donated donates donating donation donations driver drivers drop drops dropsy due duties duty each earlier ebay eco ecure ed else email emailed emailing emails end ends er es ethereum etsy eur every everybody everyday everyone everyplace everything everywhere exchange exchangeable exchanged exchanges exp expir expiration expire expired expires expiring expiry express expressed expresses expressible expressing expression expressionism expressionist expressionists expressionless expressions expressive expressively expressiveness expressly expressway expressways extended extras extrasensory fast fee fees fields file filled final finale finales finalise finalised finalises finalising finalist finalists finality finalize finalized finalizes finalizing finally finals financ finance financed finances financial financially financier financiers financing following followings for forget forgetful forgetfully forgetfulness forgets forgettable forgetting form frame framed framer framers frames framework frameworks free from gave gbp gemini get gift giftcard giftcards gives go gone good google googled googles gpt grand grandad grandads grandchild grandchildren granddad granddads granddaughter granddaughters grandee grandees grander grandest grandeur grandfather grandfathered grandfathering grandfathers grandiloquence grandiloquent grandiose grandly grandma grandmas grandmother grandmothers grandness grandpa grandparent grandparents grandpas grands grandson grandsons grandstand grandstanded grandstanding grandstands gst guarantee guaranteed guaranteeing guarantees hacked handling has have held help hi hidden hides history hkd holds how hst http huf hurry hurrying id identification identity if ignore ignored ignores ikea ils imitates import importance important importantly importation importations imported importer importers importing imports importunate importune importuned importunes importuning importunity impressum imprint imprinted imprinting imprints in incl included includes including inform informal informality informally informant informants information informational informative informed informer informers informing informs ing inr inside insider insiders insides instal install installation installations installed installing installment installments installs instalment instalments instals instructions insurance insurances interest interested interesting interestingly interests ip is issuer issuing it item items its itself itunes jpy just klarna known krw language languages last left legal legalese legalisation legalise legalised legalises legalising legalism legalisms legalistic legality legalization legalize legalized legalizes legalizing legally legals licen licence licenced licences licencing license licensed licensee licensees licenses licensing licentiate licentiates licentious licentiously licentiousness limit limitation limitations limited limiting limitings limitless limits line lines linesman linesmen link list lives livest livestock ll llm lments localhost log logged login logins logs looking low loyalty lululemon ly maiden maidenhair maidenhead maidenheads maidenhood maidenly maidens mail mails mailto marketing markup markups mastercard mcafee me membership memberships ment mention mentioned mentioning mentions ments merchant merchantman merchantmen merchants messages method methodical methodically methodological methodologies methodology methods microsoft miss mm mo model modeled modeling modelings modelled modelling modellings models money moneybag moneybags moneyed moneygram moneymaker moneymakers moneymaking month monthlies monthly months more mother motherboard motherboards mothered motherfucker motherfuckers motherfucking motherhood mothering motherland motherlands motherless motherliness motherly mothers msgs must mxn my name naming national nationalisation nationalisations nationalise nationalised nationalises nationalising nationalism nationalist nationalistic nationalists nationalities nationality nationalization nationalizations nationalize nationalized nationalizes nationalizing nationally nationals need neither net neutral neutralisation neutralise neutralised neutraliser neutralisers neutralises neutralising neutrality neutralization neutralize neutralized neutralizer neutralizers neutralizes neutralizing neutrally neutrals never nevermore nevertheless new newsletter newsletters nike nintendo no nok non none nonrefundable nor norton not nothing nothingness nothings notice noticeable noticeably noticeboard noticeboards noticed notices now number numbered numbering numberless nzd of off offer offered offering offerings offers offertories offertory official officialdom officially officials offset offsets offsetting on one online only or order ordered ordering orderings orderlies orderliness orderly orders other others otherwise otherworldly otp out over override overrides overseas own package packaged packages page pages paid passcode passport passports password passwords past paste pasteboard pasted pastel pastels pastern pasterns pastes pasteurisation pasteurise pasteurised pasteurises pasteurising pasteurization pasteurize pasteurized pasteurizes pasteurizing patagonia pay payment payments paypal people peopled peoples per phone phoned phoneme phonemes phonemic phones phonetic phonetically phonetician phoneticians phonetics phoney phoneyed phoneying phoneys pin plain plainclothes plainer plainest plainly plainness plains plaint plaintiff plaintiffs plaintive plaintively plaints plan play playstation pln points policies policy policyholder policyholders port possible possibles post postage postal presents pressure pressured pressures previous previously price priced priceless prices pricey prior prioress prioresses priories priorities prioritise prioritised prioritises prioritising prioritize prioritized prioritizes prioritizing priority priors priory privacy processing processor processors promo promontories promontory promos promote promoted promoter promoters promotes promoting promotion promotional promotions prompt prompted prompter prompters promptest prompting promptings promptly promptness prompts protection protections provider providers purchase purchased purchaser purchasers purchases puts qualif qualification qualifications qualified qualifier qualifiers qualifies qualify qualifying quantity questions radio radioactive radioactivity radioed radiogram radiograms radioing radioisotope radioisotopes radiologist radiologists radiology radios radiotelephone radiotherapist radiotherapy raw re reach reachable reached reaches reaching read reads real rebate rebated rebates receipt receipted receipting receipts recovered recurring recycling redeem redeemable redeemed redeemer redeemers redeeming redeems redirect redirected redirecting redirection redirects refund refundable refunded refunding refunds regular regularise regularised regularises regularising regularity regularize regularized regularizes regularizing regularly regulars remaining remember remembered remembering remembers renew renewable renewal renewals renewed renewing renews repeat repeatable repeatably repeated repeatedly repeater repeaters repeating repeats reselling reserved reservedly retail retailed retailer retailers retailing retails returns rewards risk rules runs rush safe safekey sale sales salesclerk salesclerks salesgirl salesgirls salesman salesmanship salesmen salespeople salesperson salespersons saleswoman saleswomen same samsung sar save saved savings says scarcity secure securecode secured securely securer secures securest security see seen sek select selected selecting selection selections selective selectively selectivity selectman selectmen selector selectors selects selfie selfies seller selling send sends sent sephora served server servers service serviceable serviced serviceman servicemen services servicewoman servicewomen sets sgd shein ship shipment shipments shipper shippers shipping shopify shoppers shops shortener shows showstopper showstoppers sign signed since sincere sincerely sincerer sincerest sincerity sites skimmer skip sms social socialisation socialise socialised socialises socialising socialism socialist socialistic socialists socialite socialites socialization socialize socialized socializes socializing socially socials somewhere spend spender spenders spending spends spendthrift spendthrifts ssn stacks station stationary stationed stationer stationers stationery stationing stations steam steamboat steamboats steamed steamer steamers steamier steamiest steaming steamroll steamrolled steamroller steamrollered steamrollering steamrollers steamrolling steamrolls steams steamship steamships steamy stock stockade stockaded stockades stockading stockbroker stockbrokers stocked stockholder stockholders stockier stockiest stockiness stocking stockings stockpile stockpiled stockpiles stockpiling stockroom stockrooms stocks stocky stockyard stockyards stop store stored storefront storefronts storehouse storehouses storekeeper storekeepers storeroom storerooms stores storey storeys street streetcar streetcars streetlight streetlights streets streetwalker streetwalkers streetwise stripe striped stripes sub submits subscribe subscribed subscriber subscribers subscribes subscription subscriptions subtotal subtotaled subtotaling subtotalled subtotalling subtotals support supportable supported supporter supporters supporting supportive supports surcharge surcharged surcharges system systematic systematically systematise systematised systematises systematising systematize systematized systematizes systematizing systemic systemics systems sz tactics takes target targeted targeting targets tax team tel tell temu terms text texted than thanks that the their theirs them then they this through throughout throughput throughway throughways throwaway throwaways thru ticked time tion tip to today together togetherness too total totaled totaling totalitarian totalitarians totalities totality totalled totalling totally totals touch touchdown touchdowns touched touches touchier touchiest touching touchingly touchings touchstone touchstones touchy transfer transferable transferal transferals transference transferred transferring transfers trial trialed trialing trialled trialling trials true trust trusted trustedshops trustee trustees trusteeship trusteeships trustful trustfully trustfulness trustier trusties trustiest trusting trustpilot trusts trustworthier trustworthiest trustworthy trusty typed types typescript typescripts typeset typesets typesetter typesetters typesetting typical typically uded udes uding union unionisation unionise unionised unionises unionising unionization unionize unionized unionizes unionizing until unusual unusually up updates upload uploaded uploading uploads urgency url us usd usdt uses usual usually valid validate validated validates validating validation validations validity validly validness vat verification verified verify verifying viewing viewings visa voucher vouchers walmart warranty warrantying was watching way we web webmail week weekly weeks welcome welcomed welcomes western westerners westernise westernised westernises westernising westernize westernized westernizes westernizing westernmost what whatsapp where whereabouts whereas whereat whereby wherefore wherefores wherein whereof whereon wheres wheresoever whereupon wherever wherewithal which whichever will wire with without wk working workingman workingmen workings worldpay would woulds wrap write writer writers writes wrong wrongdoer wrongdoers wrongdoing wrongdoings wronged wronger wrongest wrongful wrongfully wrongfulness wrongheaded wrongheadedly wronging wrongly wrongness wrongs year yearly you your yr yy zar zara zelle zip'.split(' '));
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
    String(s || '').replace(/\\[(?:email@[^\\]\\s]*|phone)\\]|\\b3[- ]?[dD] ?[sS](?:ecure|ECURE)?\\b|\\p{L}+/gu, (w) =>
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
  // An email keeps its domain only (a store's contact on free webmail is a sign, the name is not needed);
  // a long number is a phone. Applied to the page's text and, alike, to the values masked in it.
  const contactsOut = (s) =>
    s
      .replace(/[\\w.+-]+@([\\w-]+(\\.[\\w-]+)+)/g, (m, domain) => '[email@' + domain.toLowerCase() + ']')
      .replace(/\\+?\\d[\\d\\s().-]{7,}\\d/g, (m) => (m.replace(/\\D/g, '').length >= 9 ? '[phone]' : m));
  const POSTAL = /postal|post_?code|postcode|zip|pin_?code|plz|cep/i;
  // A value with no letters (in any script) is a price, an amount or a code, not a buyer's detail: a
  // postal code aside. Held as the text will read once its contacts are replaced.
  const hold = (value, key) => {
    const v = contactsOut(String(value || '').replace(/\\s+/g, ' ').trim());
    if (v.length < 3 || /^(\\[(email@[^\\]]*|phone)\\]\\s*)+$/.test(v)) return;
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
    // A number (a postcode) only whole: its digits inside a price are not it. Words match anywhere, as some
    // scripts write a name with no space around it.
    const numeric = /^[\\d\\s-]+$/.test(v);
    held.push(new RegExp(numeric ? '(?<!\\\\d)' + words + '(?!\\\\d)' : words, 'giu'));
  }
  // Emails and phone numbers first, whole: a surname masked inside an email would leave the rest of it.
  const mask = (s) => {
    let out = contactsOut(String(s || ''));
    for (const re of held) out = out.replace(re, '•••');
    return out;
  };
  // Masked whole, then clipped: a value cut short would no longer match its mask.
  const texts = [];
  // Visible text stops short of the cap: what a buyer cannot see is where instructions hide, and keeps room.
  const add = (text, hidden) => {
    const t = clip(onlyWords(mask(text)));
    if (t.length >= 3 && texts.length < (hidden ? MAX_TEXTS : MAX_TEXTS - 500)) texts.push({ text: t, hidden });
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

  const frames = Array.from(document.querySelectorAll('iframe')).map((f) => f.src).filter(Boolean);
  const scripts = Array.from(document.querySelectorAll('script[src]')).map((s) => s.src).filter(Boolean);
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
    action: actionOf(f),
    method: (f.getAttribute('method') || '').toLowerCase(),
    hasCardField: Array.from(f.elements).some((el) =>
      CARD.test((el.getAttribute('autocomplete') || '') + ' ' + (el.getAttribute('name') || '') + ' ' + (el.id || '') + ' ' + labelOf(el))),
  }));
  const h1 = document.querySelector('h1');
  const title = clip(onlyWords(mask([document.title, h1 ? h1.textContent : ''].join(' | '))));
  const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 300)
    .map((a) => ({ text: clip(onlyWords(mask(a.textContent))).slice(0, 80), href: a.href }));
  // Frames the buyer cannot see: hidden by their own style, sized to a pixel, or placed off the page.
  // A frame inside a collapsed section (a closed payment-method accordion) is not hidden by itself.
  const tinyPx = (v) => /^\\s*\\d+(\\.\\d+)?(px)?\\s*$/.test(v || '') && parseFloat(v) <= 1;
  const frameHidden = (f) => {
    const s = styleOf(f);
    if (s.display === 'none' || s.visibility === 'hidden') return true;
    // A transparent or clipped wrapper hides the frame as surely as its own style.
    let opacity = 1;
    for (let e = f; e && e !== document.documentElement; e = e.parentElement) {
      const es = styleOf(e);
      opacity *= parseFloat(es.opacity || '1');
      if (clipsAll(es)) return true;
    }
    if (opacity <= 0.01) return true;
    // The size CSS gives it, not the width attribute, which CSS may override.
    if (tinyPx(s.width) || tinyPx(s.height)) return true;
    const r = f.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    if (r.width <= 2 || r.height <= 2) return true;
    // Off the page on any side: a fixed frame against the viewport, any other against the document.
    if (s.position === 'fixed') return r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight;
    const docW = Math.max(document.documentElement.scrollWidth, innerWidth);
    const docH = Math.max(document.documentElement.scrollHeight, innerHeight);
    return r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= docW || r.top + scrollY >= docH;
  };
  const hiddenFrames = Array.from(document.querySelectorAll('iframe'))
    .filter((f) => /^https?:/i.test(f.src) && frameHidden(f))
    .map((f) => f.src)
    .slice(0, 50);
  // What the page's own code does, never the code itself: whether it reaches into a card field, sends
  // data, and is obfuscated, and the sites it sends to. Only the first 100 KB of each script is read.
  // A selector or id naming a card field, whatever quotes it uses inside (input[name="payment[cc_number]"]).
  const CARD_ACCESS = /(querySelector(?:All)?|getElementById|getElementsByName|getElementsByClassName|jQuery|\\$)\\s*\\(\\s*(['"\\x60])(?:(?!\\2)[^\\n]){0,120}?(cc[-_]?num|card[-_ ]?num|cvv|cvc|cc[-_]?csc|cc[-_]?exp|security[-_ ]?code|exp(?:iry|iration)?[-_ ]?(?:date|month|year|mm|yy))/i;
  const SENDS = /sendBeacon|XMLHttpRequest|\\bfetch\\s*\\(|new\\s+Image\\b|WebSocket/;
  const SEND_TARGET = /(?:fetch|sendBeacon|open|WebSocket|src\\s*=|action\\s*=)\\s*\\(?[^;]{0,40}?['"\\x60](?:https?:)?\\/\\/([a-z0-9.-]+)/gi;
  const EVALS = /\\beval\\s*\\(|new\\s+Function\\s*\\(/;
  const DECODES = /\\batob\\s*\\(|fromCharCode/;
  const LONG_BASE64 = /[A-Za-z0-9+\\/=]{400,}/;
  // Every type the browser runs as script ("module ", "text/ecmascript", "text/javascript; charset=utf-8").
  const JS = /^(|module|(text|application)\\/(x-)?(java|ecma|j)script)$/i;
  const typeOf = (el) => (el.getAttribute('type') || '').split(';')[0].trim();
  const inlineScripts = Array.from(document.querySelectorAll('script:not([src])'))
    .filter((s) => JS.test(typeOf(s)))
    .slice(0, 50)
    .map((s) => {
      const full = s.textContent || '';
      const code = full.slice(0, 100000);
      const hosts = new Set();
      for (const m of code.matchAll(SEND_TARGET)) if (hosts.size < 20) hosts.add(m[1].toLowerCase());
      return {
        length: full.length,
        // A decoder hides where data goes; a long base64 run alone is often an inline image or font.
        obfuscated: /(\\\\x[0-9a-f]{2}){20}/i.test(code) || DECODES.test(code) || (EVALS.test(code) && LONG_BASE64.test(code)),
        readsCard: CARD_ACCESS.test(code),
        sends: SENDS.test(code),
        hosts: Array.from(hosts),
      };
    });
  return {
    url: location.href,
    title,
    frames,
    scripts,
    forms,
    links,
    fields: fields.map((f) => ({ ...f, placeholder: onlyWords(mask(f.placeholder)) })),
    texts,
    hiddenFrames,
    inlineScripts,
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
  /** The `src` of every iframe the buyer cannot see. */
  hiddenFrames?: string[];
  /** What each inline script does, never its code. */
  inlineScripts?: {
    length: number;
    obfuscated: boolean;
    readsCard: boolean;
    sends: boolean;
    hosts: string[];
  }[];
}

/** What fits the backend's request limit with room to spare. */
export const PAGE_SNAPSHOT_MAX_BYTES = 90_000;

/**
 * A URL as the checks read it: origin and path only. A query or fragment can carry a session token, and
 * credentials never leave; a `tel:` link keeps its scheme alone, a `mailto:` its first domain (`mailto:@shop.example`).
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
    // A path can carry the buyer: an email in it, or a long number (a phone, an order or account id).
    const path = url.pathname
      .split("/")
      .map((segment) =>
        /@|%40/i.test(segment)
          ? "[email]"
          : segment.replace(/\d{9,}/g, "[number]"),
      )
      .join("/");
    return `${url.origin}${path}`;
  }
  // A seller's contact keeps its domain (a store on free webmail is a sign), never the name.
  const domain =
    url.protocol === "mailto:"
      ? /@([^?&\s,;]+)/.exec(url.pathname)?.[1]
      : undefined;
  return domain ? `mailto:@${domain.toLowerCase()}` : url.protocol;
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
    hiddenFrames: list(page.hiddenFrames).map(bareUrl),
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
  const capped: PageSnapshot &
    Required<Pick<PageSnapshot, "hiddenFrames" | "inlineScripts">> = {
    ...page,
    links: page.links.slice(0, 150),
    scripts: page.scripts.slice(0, 100),
    frames: page.frames.slice(0, 50),
    fields: page.fields.slice(0, 200),
    forms: page.forms.slice(0, 50),
    redirects: page.redirects.slice(-20),
    hiddenFrames: (page.hiddenFrames ?? []).slice(0, 50),
    inlineScripts: (page.inlineScripts ?? []).slice(0, 50),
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
    "hiddenFrames",
    "inlineScripts",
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
