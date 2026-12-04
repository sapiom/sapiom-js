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
import { chromium, type Locator, type Page } from "playwright";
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
    total:
      "#subtotals-marketplace-table .grand-total-price, #subtotals-marketplace-table .order-summary-grand-total, #order-summary .grand-total-price",
    card: "#payment-information, #payment-method-summary",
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
  },
  outcomes: [
    {
      text: /\b(?:not|never|no|cannot|can't|couldn't|hasn't|wasn't|isn't|don't|didn't|pas|jamais|aucun|aucune)\b|\bn['’]/i,
      kind: "ambiguous",
      reason: "Merchant result contains negated text",
    },
    {
      text: /checking payment|payment (?:status|pending)|v[ée]rification du paiement|paiement en (?:cours|attente)/i,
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
      text: /something went wrong|sorry.*problem|une erreur|un probl[èe]me est survenu/i,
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
      const text = await frame.locator(AMAZON_FR.selectors.body).innerText();
      if (
        AMAZON_FR.paths.human.test(frame.url()) ||
        AMAZON_FR.text.antiBot.test(text) ||
        AMAZON_FR.text.signIn.test(text) ||
        (await frame.locator(AMAZON_FR.selectors.captcha).count()) > 0 ||
        (await frame.locator(AMAZON_FR.selectors.signIn).count()) > 0
      ) {
        throw new HumanRequired(
          "Captcha or sign-in/OTP page; buyer must continue in the window",
        );
      }
    }
    await waitForChallenge();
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
    await checkHuman(page);
    await locator.click();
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
    await page.locator(AMAZON_FR.selectors.checkout).first().click();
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
    const seen = {
      totalText: await page
        .locator(AMAZON_FR.selectors.total)
        .first()
        .innerText(),
      cardText: await page
        .locator(AMAZON_FR.selectors.card)
        .first()
        .innerText(),
    };
    await checkHuman(page);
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

    await checkHuman(page);
    const result = await placeOrderOnce({
      transactionId,
      journalDir: process.env.JOURNAL_DIR ?? resolve(".browser-pay-orders"),
      humanConfirmedRetry: process.env.HUMAN_CONFIRMED_RETRY === transactionId,
      submit: async () => {
        await checkHuman(page);
        await page.locator(AMAZON_FR.selectors.placeOrder).first().click();
      },
      readOutcome: async (): Promise<PlaceOutcome> => {
        await page.waitForLoadState("domcontentloaded");
        await page.bringToFront();
        await checkHuman(page);
        const text = await page.locator(AMAZON_FR.selectors.body).innerText();
        const rule = AMAZON_FR.outcomes.find((rule) => rule.text.test(text));
        if (rule) {
          if (rule.kind !== "placed") {
            return { kind: rule.kind, reason: rule.reason };
          }
          const orderRef = text.match(AMAZON_FR.text.orderRef)?.[0];
          if (orderRef) return { kind: "placed", orderRef };
          return { kind: "ambiguous", reason: rule.reason };
        }
        return { kind: "ambiguous", reason: "No confirmed order result" };
      },
      recentOrders: async () => {
        await waitForChallenge();
        const history = await page.context().newPage();
        await history.goto(AMAZON_FR.ordersUrl, {
          waitUntil: "domcontentloaded",
        });
        await history.bringToFront();
        await checkHuman(history);
        const text = await history
          .locator(AMAZON_FR.selectors.body)
          .innerText();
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
