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
import { resolve } from "node:path";
import {
  chromium,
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
  pinned?: PinnedElement,
  clickTarget?: PinnedElement,
) {
  const snapshot = () =>
    locator.evaluateAll(
      (elements, { selectors, pinned, clickTarget }) => {
        const { confirmationHeading, confirmationSibling, captcha, signIn } =
          selectors;
        const receivesHit = (
          element: Element,
          bounds = element.getBoundingClientRect(),
        ): boolean => {
          const hit = document.elementFromPoint(
            bounds.x + bounds.width / 2,
            bounds.y + bounds.height / 2,
          );
          return element.isConnected && hit !== null && element.contains(hit);
        };
        const visible = (
          element: Element,
          bounds = element.getBoundingClientRect(),
        ): boolean => {
          if (
            !element.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            }) ||
            bounds.width <= 0 ||
            bounds.height <= 0
          )
            return false;
          return receivesHit(element, bounds);
        };
        const text = (element: Element): string => {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
          );
          const parts: string[] = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const range = document.createRange();
            range.selectNodeContents(node);
            if (
              node.parentElement &&
              visible(node.parentElement, range.getBoundingClientRect())
            ) {
              parts.push(node.textContent ?? "");
            }
          }
          return parts.join(" ").replace(/\s+/g, " ").trim();
        };
        return elements.map((element) => {
          let heading = element.previousElementSibling;
          while (heading?.matches(confirmationSibling))
            heading = heading.previousElementSibling;
          return {
            visible: visible(element),
            pinned: !pinned || element === pinned,
            receivesClick:
              !clickTarget ||
              (clickTarget instanceof Element && receivesHit(clickTarget)),
            busy: Boolean(
              element.closest(selectors.busy) ||
              element.querySelector(selectors.busy),
            ),
            emptyOrders:
              (element.matches(selectors.emptyOrders) && visible(element)) ||
              Array.from(element.querySelectorAll(selectors.emptyOrders)).some(
                (node) => visible(node),
              ),
            loadedEmptyOrders: [
              element,
              ...Array.from(element.querySelectorAll(selectors.loadedOrders)),
            ].some(
              (node) =>
                node.matches(selectors.loadedOrders) &&
                visible(node) &&
                !node.querySelector(selectors.orderEntry) &&
                !text(node),
            ),
            humanControls: Boolean(
              document.querySelector(captcha) || document.querySelector(signIn),
            ),
            text: text(element),
            innerText: (element as HTMLElement).innerText,
            confirmation:
              heading?.matches(confirmationHeading) && visible(heading)
                ? text(heading)
                : "",
          };
        });
      },
      { selectors: AMAZON_FR.selectors, pinned, clickTarget },
    );
  try {
    return await snapshot();
  } catch (error) {
    if (!(error as Error)?.message?.includes("Execution context was destroyed"))
      throw error;
    return snapshot();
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
  const candidates = await readElements(locator, element, clickTarget);
  if (
    candidates.length !== 1 ||
    !candidates[0].visible ||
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
  const challenge: {
    status: "idle" | "open" | "timed_out";
    done?: Promise<void>;
    finish?: () => void;
  } = { status: "idle" };

  const waitForChallenge = async (): Promise<void> => {
    while (challenge.status === "open") await challenge.done;
    if (challenge.status === "timed_out") {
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
    const receivesClick = await target.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      return element.isConnected && hit !== null && element.contains(hit);
    });
    if (!receivesClick)
      throw new HumanRequired(
        "Checkout control is covered; inspect the window",
      );
    await validate?.(target);
    if (challenge.status !== "idle") {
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
      if (challenge.status === "timed_out") return;
      if (event.type === "challenge" && challenge.status !== "open") {
        challenge.status = "open";
        challenge.done = new Promise<void>((resolve) => {
          challenge.finish = resolve;
        });
        process.stderr.write(
          "Buyer must complete 3-D Secure in the window; waiting for completion\n",
        );
      } else if (event.type === "challenge_ended") {
        challenge.status = "idle";
        challenge.finish?.();
      } else if (event.type === "challenge_timeout") {
        challenge.status = "timed_out";
        challenge.finish?.();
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
          );
          const refs = new Set<string>();
          for (const candidate of candidates) {
            if (!candidate.visible || !rule.text.test(candidate.confirmation))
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
        );
        if (
          AMAZON_FR.text.historyError.test(body?.text ?? "") ||
          AMAZON_FR.text.historyLoading.test(body?.text ?? "") ||
          body?.busy ||
          lists.length !== 1 ||
          !lists[0].visible ||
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
