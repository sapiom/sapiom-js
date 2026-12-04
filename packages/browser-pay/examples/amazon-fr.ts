/// <reference lib="dom" />
/**
 * The relay happens at add-card; Amazon charges the saved card itself at Place order.
 * Start headed Chrome as described in README's "The checkout browser", sign in,
 * leave the cart open before running this recipe. Use a card already saved
 * through the relay; a new add-card flow needs the interceptor attached first.
 * APPROVED_LAST4 may name the saved card's approved suffix instead of the placeholder.
 * Without PLACE_ORDER=1 this stops at review. Only a human may set
 * HUMAN_CONFIRMED_RETRY=<transactionId> after inspecting the previous attempt.
 * A 3-D Secure challenge pauses driving for up to two minutes; timeout stops.
 */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  chromium,
  type CDPSession,
  type ElementHandle,
  type Locator,
  type Page,
} from "playwright";
import {
  assertBeforeSubmit,
  attachInterceptor,
  ElementNotFoundError,
  findInFrames,
  httpPaymentRelay,
  SubmitMismatchError,
  type InterceptorHandle,
} from "../src/index.js";
import { placeOrderOnce, type PlaceOutcome } from "./place-order-once.js";

const AMAZON_FR = {
  origin: "https://www.amazon.fr",
  ordersUrl: "https://www.amazon.fr/gp/css/your-orders/orders?language=en_GB",
  selectors: {
    body: "body",
    checkout:
      'input[name="proceedToRetailCheckout"], #sc-buy-box-ptc-button input',
    placeOrder:
      '#placeOrder, input[name="placeYourOrder1"], #submitOrderButtonId input',
    total: [
      "#subtotals-marketplace-table .order-summary-grand-total",
      "#subtotals-marketplace-table .grand-total-price",
      "#order-summary .grand-total-price",
    ],
    card: ["#payment-method-summary", "#payment-information"],
    confirmationHeading: "h1",
    confirmationSibling: "p",
    confirmationRef:
      "h1 ~ p, #orderConfirmation .order-number, #orderConfirmation .order-id",
    orders: "#yourOrders, #ordersContainer, .your-orders-content",
    emptyOrders: '#orders-empty, .no-orders, [data-testid="empty-orders"]',
    loadedOrders:
      '#yourOrders[role="list"][aria-busy="false"], #ordersContainer[role="list"][aria-busy="false"], .orders-list[aria-busy="false"]',
    orderEntry: '.order-card, .order, [role="listitem"]',
    busy: '[aria-busy="true"]',
    captcha: '#captchacharacters, form[action*="validateCaptcha"]',
    signIn: '#ap_email, #ap_password, #auth-mfa-otpcode, input[name="code"]',
  },
  names: {
    address: /Use this address|Utiliser cette adresse/i,
    payment: /Use this payment method|Utiliser ce mode de paiement/i,
    noPrime: /No thanks, continue without Prime|Non merci/i,
    euros: /^(?:(?:Pay in|Payer en)\s+)?(?:EUR|€|Euros?)$/i,
    currencyChoice: /\b(?:EUR|USD|GBP|currency|devise)\b|€/i,
  },
  text: {
    antiBot: /cs_503|automated access|validateCaptcha/i,
    signIn:
      /sign in to your account|connexion [àa] votre compte|one.time password|code [àa] usage unique/i,
    orderRef: /\b\d{3}-\d{7}-\d{7}\b/g,
    nonTotal: /subtotal|sous.total|promo|savings|discount|[ée]conom|remise/i,
    previousRef: /\b(?:previous|earlier|old|ancienne?|pr[ée]c[ée]dente?)\b/i,
    historyError:
      /\b(?:error|failed|unavailable|problem|erreur|indisponible|probl[èe]me)\b|could not retrieve|couldn['’]t retrieve|unable to (?:load|retrieve)|impossible de (?:charger|r[ée]cup[ée]rer)|(?:pas pu|[ée]chec du) (?:charg|r[ée]cup)/i,
    historyLoading: /\b(?:loading|retrieving|chargement|r[ée]cup[ée]ration)\b/i,
    emptyOrders:
      /\bno (?:new )?orders\b|\byou (?:have no orders|have not placed any orders|haven['’]t placed any orders)\b|\baucune (?:nouvelle )?commande\b|vous n['’]avez pas (?:de commande|pass[ée] de commande)/i,
  },
  outcomes: [
    {
      text: /\b(?:not|never|no|cannot|can't|couldn't|hasn't|wasn't|isn't|don't|didn't|pas|jamais|aucun|aucune)\b|\bn['’]/i,
      kind: "ambiguous",
      reason: "Merchant result contains negated text",
    },
    {
      text: /\b(?:pending|verification|verifying|checking|en attente|en cours|v[ée]rification|v[ée]rifier)\b|payment status/i,
      kind: "ambiguous",
      reason: "Payment confirmation is pending",
    },
    {
      text: /cs_503|automated access|validateCaptcha/i,
      kind: "ambiguous",
      reason: "Merchant returned an anti-bot page",
    },
    {
      text: /(?:payment|card)[^.!?\n]*declined|(?:paiement|carte)[^.!?\n]*refus[ée]/i,
      kind: "failed",
      reason: "Payment declined",
    },
    {
      text: /(?:^|[^\p{L}])(?:failed|failures?|errors?|declined|problems?|erreurs?|[ée]checs?|[ée]chou[ée]e?|refus[ée]e?|probl[èe]me)(?=$|[^\p{L}])|something went wrong|update[ -]+your[ -]+payment|mise [àa] jour[^.!?\n]*paiement|met(?:tre|tez) [àa] jour (?:votre |le )?(?:mode de )?paiement/iu,
      kind: "ambiguous",
      reason: "Merchant returned an error page",
    },
    {
      text: /thank you for your order|\border (?:has been|was|is) (?:successfully )?(?:placed|confirmed)\b|merci pour votre commande|\bcommande (?:a [ée]t[ée]|est) (?:effectu[ée]e|confirm[ée]e)\b/i,
      kind: "placed",
      reason: "Order confirmation has no visible reference",
    },
  ] as const,
  paths: {
    cart: /\/gp\/cart|\/cart(?:\/|$)/,
    human: /\/ap\/signin|\/ap\/mfa|validateCaptcha|\/captcha/i,
  },
};

class HumanRequired extends Error {}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

type PinnedElement = ElementHandle<Node>;

async function readElements(
  locator: Locator,
  {
    pinned,
    clickTarget,
    requirePaint = false,
    includeOutcomeText = false,
  }: {
    pinned?: PinnedElement;
    clickTarget?: PinnedElement;
    requirePaint?: boolean;
    includeOutcomeText?: boolean;
  } = {},
) {
  const key = `browserPayPaint_${randomUUID().replace(/-/g, "")}`;
  const snapshot = () =>
    locator.evaluateAll(
      (
        elements,
        {
          selectors,
          pinned,
          clickTarget,
          requirePaint,
          includeOutcomeText,
          key,
        },
      ) => {
        const parent = (node: Node): Node | null =>
          (node instanceof Element || node instanceof Text
            ? node.assignedSlot
            : null) ??
          node.parentNode ??
          (node instanceof ShadowRoot ? node.host : null);
        const contains = (element: Element, node: Node | null): boolean => {
          for (; node; node = parent(node)) if (node === element) return true;
          return false;
        };
        const composed = (root: Node): Node[] => {
          const children =
            root instanceof HTMLSlotElement && root.assignedNodes().length
              ? root.assignedNodes({ flatten: true })
              : Array.from(
                  (root instanceof Element && root.shadowRoot
                    ? root.shadowRoot
                    : root
                  ).childNodes,
                );
          return [root, ...children.flatMap(composed)];
        };
        const query = (root: Node, selector: string): Element[] =>
          composed(root).filter(
            (node): node is Element =>
              node instanceof Element && node.matches(selector),
          );
        const rendered = (
          element: Element,
          bounds = element.getBoundingClientRect(),
        ): boolean =>
          element.isConnected &&
          element.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          }) &&
          bounds.width > 0 &&
          bounds.height > 0;
        const textPaintsInk = (text: Node): boolean => {
          // Finite conservative exclusions, including flat-tree ancestors:
          // transparent text fill (or currentcolor), zero-opacity filters,
          // zero font size, nonzero text indent, clips and masks. Geometry/CDP
          // checks still apply. Unreadable styles cannot approve evidence.
          // Warning reads deliberately skip this test so no warning is lost.
          try {
            for (let node: Node | null = text; node; node = parent(node)) {
              if (!(node instanceof Element)) continue;
              const style = getComputedStyle(node);
              const fill = style.webkitTextFillColor;
              const color =
                fill && fill.toLowerCase() !== "currentcolor"
                  ? fill
                  : style.color;
              if (!color || !style.fontSize || !style.filter) return false;
              const alpha = color.includes("/")
                ? color.slice(color.lastIndexOf("/") + 1)
                : /^rgba\(/i.test(color)
                  ? color.slice(color.lastIndexOf(",") + 1)
                  : "1";
              const opacity = Number.parseFloat(alpha);
              if (
                color === "transparent" ||
                !Number.isFinite(opacity) ||
                opacity === 0 ||
                !Number.isFinite(Number.parseFloat(style.fontSize)) ||
                Number.parseFloat(style.fontSize) === 0 ||
                [...style.filter.matchAll(/opacity\(\s*([^)]*)\)/gi)].some(
                  (match) => Number.parseFloat(match[1]) === 0,
                ) ||
                !/^0(?:px|%)?$/.test(style.textIndent) ||
                style.clip !== "auto" ||
                style.clipPath !== "none" ||
                style.maskImage !== "none"
              )
                return false;
            }
            return true;
          } catch {
            return false;
          }
        };
        const receivesHit = (element: Element): boolean => {
          const bounds = element.getBoundingClientRect();
          const x = bounds.x + bounds.width / 2;
          const y = bounds.y + bounds.height / 2;
          let hit = document.elementFromPoint(x, y);
          while (hit?.shadowRoot) {
            const inner = hit.shadowRoot.elementFromPoint(x, y);
            if (!inner || inner === hit) break;
            hit = inner;
          }
          return element.isConnected && contains(element, hit);
        };
        // CDP and Playwright share DOM identities through this temporary array.
        const probes: { element: Element; text?: Node }[] = [];
        Object.defineProperty(globalThis, key, {
          value: probes,
          configurable: true,
        });
        const humanControls =
          query(document, `${selectors.captcha}, ${selectors.signIn}`).length >
          0;
        return elements.map((element) => {
          const checks: { index: number; x: number; y: number }[] = [];
          const probe = (
            node: Element,
            bounds = node.getBoundingClientRect(),
            textNode?: Node,
            paint = requirePaint,
          ): boolean => {
            if (!rendered(node, bounds) || (paint && !textPaintsInk(node)))
              return false;
            if (paint) {
              checks.push({
                index: probes.length,
                x: Math.floor(bounds.x + bounds.width / 2),
                y: Math.floor(bounds.y + bounds.height / 2),
              });
              probes.push({ element: node, text: textNode });
            }
            return true;
          };
          const text = (root: Element, paint = requirePaint): string =>
            composed(root)
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => {
                if (!node.textContent?.trim()) return "";
                if (paint && !textPaintsInk(node)) return "";
                const range = document.createRange();
                range.selectNodeContents(node);
                let owner: Node | null = parent(node);
                while (owner) {
                  if (owner instanceof Element) {
                    const style = getComputedStyle(owner);
                    if (style.visibility !== "visible") return "";
                    if (style.display !== "contents") break;
                  }
                  owner = parent(owner);
                }
                return owner instanceof Element &&
                  probe(owner, range.getBoundingClientRect(), node, paint)
                  ? node.textContent
                  : "";
              })
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
          const siblings = parent(element);
          const previous = siblings
            ? composed(siblings).filter(
                (node): node is Element =>
                  node instanceof Element && parent(node) === siblings,
              )
            : [];
          let index = previous.indexOf(element) - 1;
          while (previous[index]?.matches(selectors.confirmationSibling))
            index--;
          const heading = previous[index];
          let busy = query(element, selectors.busy).length > 0;
          for (let node = parent(element); node; node = parent(node))
            if (node instanceof Element && node.matches(selectors.busy))
              busy = true;
          const nodes = composed(element);
          return {
            rendered: probe(element),
            painted: false,
            checks,
            pinned: !pinned || element === pinned,
            receivesClick:
              !clickTarget ||
              (clickTarget instanceof Element && receivesHit(clickTarget)),
            busy,
            emptyOrders: query(element, selectors.emptyOrders).some((node) =>
              probe(node),
            ),
            loadedEmptyOrders: query(element, selectors.loadedOrders).some(
              (node) =>
                probe(node) &&
                !query(node, selectors.orderEntry).length &&
                !text(node),
            ),
            humanControls,
            text: text(element),
            outcomeText: includeOutcomeText ? text(document.body, false) : "",
            innerText: nodes.some(
              (node) =>
                node instanceof Element &&
                (node.shadowRoot || node instanceof HTMLSlotElement),
            )
              ? nodes
                  .filter((node) => node.nodeType === Node.TEXT_NODE)
                  .map((node) => node.textContent ?? "")
                  .join(" ")
              : (element as HTMLElement).innerText,
            confirmation:
              heading?.matches(selectors.confirmationHeading) && probe(heading)
                ? text(heading)
                : "",
          };
        });
      },
      {
        selectors: AMAZON_FR.selectors,
        pinned,
        clickTarget,
        requirePaint,
        includeOutcomeText,
        key,
      },
    );
  const [anchor] = await locator.elementHandles();
  if (!anchor) return [];
  const frame = await anchor.ownerFrame();
  if (!frame) throw new HumanRequired("Page state cannot be inspected");
  let session: CDPSession | undefined;
  try {
    let candidates;
    try {
      candidates = await snapshot();
    } catch (error) {
      if (
        !(error as Error)?.message?.includes("Execution context was destroyed")
      )
        throw error;
      candidates = await snapshot();
    }
    if (!requirePaint) return candidates;
    try {
      session = await frame.page().context().newCDPSession(frame);
      const { result } = await session.send("Runtime.evaluate", {
        expression: `globalThis[${JSON.stringify(key)}]`,
        objectGroup: key,
      });
      if (!result.objectId) throw new Error("Paint probes are unavailable");
      for (const candidate of candidates) {
        candidate.painted = candidate.rendered;
        for (const { index, x, y } of candidate.checks) {
          const hit = await session.send("DOM.getNodeForLocation", {
            x,
            y,
            includeUserAgentShadowDOM: true,
            ignorePointerEventsNone: true,
          });
          const { object } = await session.send("DOM.resolveNode", {
            backendNodeId: hit.backendNodeId,
            objectGroup: key,
          });
          const { result: match } = await session.send(
            "Runtime.callFunctionOn",
            {
              objectId: result.objectId,
              functionDeclaration: `function(i, hit) {
              const probe = this[i];
              const target = probe.element;
              if (!target.isConnected) return false;
              if (probe.text) {
                // Chrome may hit an assigned Text's physical parent.
                return probe.text.isConnected && (
                  hit === probe.text || hit === target ||
                  (Boolean(probe.text.assignedSlot) && hit === probe.text.parentElement)
                );
              }
              for (let node = hit; node; node = node.assignedSlot || node.parentNode || node.host) {
                if (node === target) return true;
              }
              return false;
            }`,
              arguments: [{ value: index }, { objectId: object.objectId }],
              returnByValue: true,
            },
          );
          if (match.value !== true) candidate.painted = false;
        }
      }
      return candidates;
    } catch {
      throw new HumanRequired(
        "Page painting cannot be verified; inspect the window",
      );
    }
  } finally {
    try {
      await frame.evaluate(
        (key) => Reflect.deleteProperty(globalThis, key),
        key,
      );
    } finally {
      if (session) {
        try {
          await session.send("Runtime.releaseObjectGroup", {
            objectGroup: key,
          });
        } finally {
          await session.detach();
        }
      }
    }
  }
}

async function checkoutText(
  page: Page,
  selectors: string[],
  pinned?: PinnedElement,
  clickTarget?: PinnedElement,
) {
  const locator = page.locator(selectors.join(", "));
  const elements = pinned ? [pinned] : await locator.elementHandles();
  if (elements.length !== 1)
    throw new HumanRequired("Checkout evidence is missing or competing");
  const element = elements[0];
  const candidates = await readElements(locator, {
    pinned: element,
    clickTarget,
    requirePaint: true,
  });
  if (
    candidates.length !== 1 ||
    !candidates[0].painted ||
    !candidates[0].pinned ||
    !candidates[0].receivesClick ||
    !candidates[0].text ||
    candidates[0].text.replace(/\s/g, "") !==
      candidates[0].innerText.replace(/\s/g, "")
  ) {
    throw new HumanRequired(
      "Checkout evidence is missing, hidden or competing",
    );
  }
  return { element, text: candidates[0].innerText };
}

async function main(): Promise<void> {
  const apiKey = required("SAPIOM_API_KEY");
  if (apiKey.includes("sk_live")) throw new Error("Live keys are forbidden");
  const transactionId = required("TRANSACTION_ID");
  const injectionRef = required("INJECTION_REF");
  const number = required("PLACEHOLDER_NUMBER");
  const approved = {
    total: {
      amount: required("APPROVED_TOTAL"),
      currency: required("APPROVED_CURRENCY"),
    },
    last4: process.env.APPROVED_LAST4 ?? number.replace(/\D/g, "").slice(-4),
  };
  if (approved.total.currency !== "EUR") {
    throw new Error("Amazon.fr recipe requires approved merchant currency EUR");
  }
  const cdpUrl = process.env.CDP_URL ?? "http://127.0.0.1:9222";
  const browser = await chromium.connectOverCDP(cdpUrl);
  let handle: InterceptorHandle | undefined;
  // Missing pageId events share one unknown owner, separate from known pages.
  const challenges = new Map<
    string | undefined,
    { done: Promise<void>; finish: () => void }
  >();
  let challengeTimedOut = false;
  let stopForChallengeTimeout!: () => void;
  const challengeTimeout = new Promise<void>((resolve) => {
    stopForChallengeTimeout = resolve;
  });

  const waitForChallenge = async (): Promise<void> => {
    while (!challengeTimedOut && challenges.size > 0) {
      await Promise.race([
        challengeTimeout,
        ...[...challenges.values()].map((entry) => entry.done),
      ]);
    }
    if (challengeTimedOut) {
      throw new HumanRequired(
        "3-D Secure timed out; buyer must inspect the window before continuing",
      );
    }
  };

  const checkHuman = async (page: Page): Promise<void> => {
    await waitForChallenge();
    for (const frame of page.frames()) {
      const [body] = await readElements(
        frame.locator(AMAZON_FR.selectors.body),
      );
      const text = body?.text ?? "";
      if (
        !body ||
        AMAZON_FR.paths.human.test(frame.url()) ||
        AMAZON_FR.text.antiBot.test(text) ||
        AMAZON_FR.text.signIn.test(text) ||
        body.humanControls
      ) {
        throw new HumanRequired(
          "Captcha or sign-in/OTP page; buyer must continue in the window",
        );
      }
    }
    await waitForChallenge();
  };

  const prepareClick = async (page: Page, locator: Locator) => {
    await checkHuman(page);
    const target = await locator.elementHandle();
    if (!target) throw new HumanRequired("Checkout button is missing");
    await target.click({ trial: true, timeout: 10_000 });
    await checkHuman(page);
    return target;
  };

  const click = async (
    page: Page,
    locator: Locator,
    validate?: (target: PinnedElement) => Promise<void>,
  ): Promise<void> => {
    const target = await prepareClick(page, locator);
    const [control] = await readElements(locator, {
      pinned: target,
      clickTarget: target,
    });
    if (!control?.pinned || !control.receivesClick)
      throw new HumanRequired(
        "Checkout control is covered; inspect the window",
      );
    await validate?.(target);
    if (challengeTimedOut || challenges.size > 0) {
      await waitForChallenge();
      throw new HumanRequired(
        "Checkout changed before dispatch; inspect the window",
      );
    }
    // DOM or challenge state can change in the final CDP check-to-dispatch
    // window, including normal click's bounded wait. Failed clicks never retry.
    await target.click({ timeout: 1_000 });
  };

  const settle = async (page: Page): Promise<void> => {
    await page.waitForLoadState("domcontentloaded");
    await checkHuman(page);
  };

  const optionalButton = async (
    page: Page,
    name: RegExp,
    role = "button",
  ): Promise<boolean> => {
    await checkHuman(page);
    let locator: Locator;
    try {
      // findInFrames returns its narrow public interface; these frames are Playwright's.
      locator = (await findInFrames(page, {
        role,
        name,
        timeoutMs: 1_500,
      })) as Locator;
    } catch (error) {
      if (!(error instanceof ElementNotFoundError)) throw error;
      await checkHuman(page);
      return false;
    }
    await click(page, locator);
    await settle(page);
    return true;
  };

  try {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => {
        try {
          const url = new URL(candidate.url());
          return (
            url.origin === AMAZON_FR.origin &&
            AMAZON_FR.paths.cart.test(url.pathname)
          );
        } catch {
          return false;
        }
      });
    if (!page)
      throw new Error("Open the Amazon.fr cart in headed Chrome first");
    page.setDefaultTimeout(10_000);
    handle = await attachInterceptor(cdpUrl, {
      relay: httpPaymentRelay({
        baseUrl: process.env.SAPIOM_BASE_URL ?? "https://api.sapiom.ai",
        apiKey,
        transactionId,
      }),
      placeholder: { number, injectionRef },
      challengeTimeoutMs: 120_000,
    });
    handle.on((event) => {
      if (challengeTimedOut) return;
      if (event.type === "challenge") {
        if (challenges.has(event.pageId)) return;
        let finish!: () => void;
        const done = new Promise<void>((resolve) => {
          finish = resolve;
        });
        challenges.set(event.pageId, { done, finish });
        process.stderr.write(
          "Buyer must complete 3-D Secure in the window; waiting for completion\n",
        );
      } else if (
        event.type === "challenge_ended" ||
        event.type === "challenge_timeout"
      ) {
        const entry = challenges.get(event.pageId);
        if (!entry) return;
        challenges.delete(event.pageId);
        if (event.type === "challenge_timeout") {
          challengeTimedOut = true;
          stopForChallengeTimeout();
        }
        entry.finish();
      }
    });
    await checkHuman(page);
    await click(page, page.locator(AMAZON_FR.selectors.checkout).first());
    await settle(page);
    await optionalButton(page, AMAZON_FR.names.address);
    await optionalButton(page, AMAZON_FR.names.payment);
    await optionalButton(page, AMAZON_FR.names.noPrime);
    if (!(await optionalButton(page, AMAZON_FR.names.euros, "radio"))) {
      try {
        await findInFrames(page, {
          role: "radio",
          name: AMAZON_FR.names.currencyChoice,
          timeoutMs: 1_500,
        });
        throw new HumanRequired("Select merchant currency EUR in the window");
      } catch (error) {
        if (!(error instanceof ElementNotFoundError)) throw error;
      }
    }
    await page.bringToFront();
    await checkHuman(page);
    const total = await checkoutText(page, AMAZON_FR.selectors.total);
    const card = await checkoutText(page, AMAZON_FR.selectors.card);
    const seen = { totalText: total.text, cardText: card.text };
    await checkHuman(page);
    if (AMAZON_FR.text.nonTotal.test(seen.totalText)) {
      throw new HumanRequired(
        "Checkout element does not identify the final total",
      );
    }
    try {
      assertBeforeSubmit(approved, seen);
    } catch (error) {
      if (!(error instanceof SubmitMismatchError)) throw error;
      process.stderr.write(
        `${JSON.stringify({ mismatches: error.mismatches })}\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (process.env.PLACE_ORDER !== "1") {
      process.stdout.write(
        "Review checked; dry run stopped before Place order\n",
      );
      return;
    }

    const placeOrder = page.locator(AMAZON_FR.selectors.placeOrder).first();
    await prepareClick(page, placeOrder);
    const result = await placeOrderOnce({
      transactionId,
      journalDir: process.env.JOURNAL_DIR ?? resolve(".browser-pay-orders"),
      humanConfirmedRetry: process.env.HUMAN_CONFIRMED_RETRY === transactionId,
      submit: async () => {
        await click(page, placeOrder, async (target) => {
          const [currentTotal, currentCard] = await Promise.all([
            checkoutText(
              page,
              AMAZON_FR.selectors.total,
              total.element,
              target,
            ),
            checkoutText(page, AMAZON_FR.selectors.card, card.element, target),
          ]);
          const current = {
            totalText: currentTotal.text,
            cardText: currentCard.text,
          };
          assertBeforeSubmit(approved, current);
          if (
            current.totalText !== seen.totalText ||
            current.cardText !== seen.cardText
          )
            throw new HumanRequired(
              "Checkout evidence changed; inspect the window",
            );
        });
      },
      readOutcome: async (): Promise<PlaceOutcome> => {
        await page.waitForLoadState("domcontentloaded");
        await page.bringToFront();
        await checkHuman(page);
        const [body] = await readElements(
          page.locator(AMAZON_FR.selectors.body),
        );
        const text = body?.text ?? "";
        const rule = AMAZON_FR.outcomes.find((rule) => rule.text.test(text));
        if (rule) {
          if (rule.kind !== "placed") {
            return { kind: rule.kind, reason: rule.reason };
          }
          const candidates = await readElements(
            page.locator(AMAZON_FR.selectors.confirmationRef),
            { requirePaint: true, includeOutcomeText: true },
          );
          for (const candidate of candidates) {
            const warning = AMAZON_FR.outcomes.find(
              (rule) =>
                rule.kind !== "placed" && rule.text.test(candidate.outcomeText),
            );
            if (warning && warning.kind !== "placed")
              return { kind: warning.kind, reason: warning.reason };
          }
          const refs = new Set<string>();
          for (const candidate of candidates) {
            if (!candidate.painted || !rule.text.test(candidate.confirmation))
              continue;
            if (AMAZON_FR.text.previousRef.test(candidate.text)) {
              return {
                kind: "ambiguous",
                reason: "Reference belongs to an earlier order",
              };
            }
            for (const ref of candidate.text.match(AMAZON_FR.text.orderRef) ??
              [])
              refs.add(ref);
          }
          if (refs.size === 1)
            return { kind: "placed", orderRef: [...refs][0] };
          return { kind: "ambiguous", reason: rule.reason };
        }
        return { kind: "ambiguous", reason: "No confirmed order result" };
      },
      recentOrders: async () => {
        await waitForChallenge();
        const history = await page.context().newPage();
        const response = await history.goto(AMAZON_FR.ordersUrl, {
          waitUntil: "domcontentloaded",
        });
        if (!response?.ok())
          throw new Error("Order history HTTP request failed");
        await history.bringToFront();
        await checkHuman(history);
        const [body] = await readElements(
          history.locator(AMAZON_FR.selectors.body),
        );
        const lists = await readElements(
          history.locator(AMAZON_FR.selectors.orders),
          { requirePaint: true },
        );
        if (
          AMAZON_FR.text.historyError.test(body?.text ?? "") ||
          AMAZON_FR.text.historyLoading.test(body?.text ?? "") ||
          body?.busy ||
          lists.length !== 1 ||
          !lists[0].painted ||
          lists[0].busy
        ) {
          throw new Error("Order history is unavailable or unrecognised");
        }
        const text = lists[0].text;
        if (
          !text.match(AMAZON_FR.text.orderRef) &&
          !AMAZON_FR.text.emptyOrders.test(text) &&
          !lists[0].emptyOrders &&
          !lists[0].loadedEmptyOrders
        )
          throw new Error(
            "Order history has no recognised loaded or empty state",
          );
        return [...text.matchAll(AMAZON_FR.text.orderRef)]
          .filter(
            (match, index, matches) =>
              matches.findIndex((item) => item[0] === match[0]) === index,
          )
          .map((match) => ({
            ref: match[0],
            text: text
              .slice(
                Math.max(0, (match.index ?? 0) - 60),
                (match.index ?? 0) + match[0].length + 100,
              )
              .replace(/\s+/g, " "),
          }));
      },
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.kind === "stopped_for_human") {
      process.stderr.write(
        "Stopped; buyer must inspect orders before authorizing any retry\n",
      );
    }
  } finally {
    await handle?.detach();
    await browser.close();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof HumanRequired
      ? error.message
      : "Amazon.fr recipe stopped; inspect the browser before continuing";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
