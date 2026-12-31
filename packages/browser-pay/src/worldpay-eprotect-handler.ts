import type { RelayedHttpResponse } from "./contract.js";
import { textHoldsPlaceholderNumber } from "./detect.js";
import { isRecord } from "./guards.js";
import {
  CardShapedMetadata,
  type PspHandler,
  type Recognised,
} from "./psp-handler.js";

const ORIGIN = "https://request.eprotect.vantivcnp.com";
const PRELIVE = "https://request.eprotect.vantivprelive.com";
const PRELIVE_SECONDARY = "https://secondary.eprotect.vantivprelive.com";
const SECONDARY = "https://secondary.eprotect.vantivcnp.com";
const PATH = "/eProtect/paypage";
const SUMMIT_ORIGIN = "https://www.summitracing.com";
const SUMMIT_PATH = "/data/checkout/paymentcomplete";

function summitPath(url: URL): boolean {
  return url.pathname.toLowerCase().replace(/\/+$/, "") === SUMMIT_PATH;
}

// Read only the backend's projected JSONP success. Never evaluate JavaScript.
function summitRegistration(
  url: string,
  response: RelayedHttpResponse,
): string | undefined {
  const callback = new URL(url).searchParams.get("jsoncallback");
  const prefix = callback + "(";
  const body = response.body.trim();
  if (
    response.status !== 200 ||
    !callback ||
    !body.startsWith(prefix) ||
    !/\);?$/.test(body)
  )
    return;
  try {
    const value: unknown = JSON.parse(
      body.slice(prefix.length, body.endsWith(";") ? -2 : -1),
    );
    if (
      isRecord(value) &&
      value.response === "870" &&
      typeof value.paypageRegistrationId === "string" &&
      /^[A-Za-z0-9+/_=-]{1,256}$/.test(value.paypageRegistrationId)
    )
      return value.paypageRegistrationId;
  } catch {
    return;
  }
}

function otherPaymentMethod(body: string): boolean {
  try {
    const value: unknown = JSON.parse(body);
    return (
      isRecord(value) &&
      typeof value.PaymentMethod === "string" &&
      !/card/i.test(value.PaymentMethod) &&
      !("EprotectCard" in value)
    );
  } catch {
    return false;
  }
}

function matchesSummitPayment(body: string, registration: string): boolean {
  try {
    const payment: unknown = JSON.parse(body);
    return (
      isRecord(payment) &&
      (payment.PaymentMethod === "CreditCard" ||
        payment.PaymentMethod === "DebitCard") &&
      isRecord(payment.EprotectCard) &&
      payment.EprotectCard.RegistrationId === registration
    );
  } catch {
    return false;
  }
}

/**
 * Owned by one interceptor, never shared by the singleton handler. Reserve
 * each leg before the relay awaits so a lost response cannot permit another
 * tokenization or payment, even with fresh ciphertext or a changed body.
 */
export class SummitCheckout {
  private attempt?: {
    frameId: string;
    registration?: string;
    spent?: string;
  };

  reserve(
    recognised: Recognised,
    pageOrigin: string,
    frameId: string | undefined,
    method: string,
    headers: Record<string, string>,
    body: string,
  ): "handler_conflict" | "headers_unrelayable" | undefined {
    if (
      method === "GET" &&
      pageOrigin !== SUMMIT_ORIGIN &&
      recognised.origin !== SUMMIT_ORIGIN
    )
      return; // Other eProtect merchants retain their existing flow.
    if (
      pageOrigin !== SUMMIT_ORIGIN ||
      recognised.environment !== "live" ||
      !frameId
    )
      return "handler_conflict";
    if (method === "GET") {
      if (this.attempt || recognised.origin !== SUMMIT_ORIGIN)
        return "handler_conflict";
      this.attempt = { frameId };
      return;
    }
    if (
      !this.attempt?.registration ||
      this.attempt.frameId !== frameId ||
      !matchesSummitPayment(body, this.attempt.registration)
    )
      return "handler_conflict";
    if (
      !headers.cookie?.trim() ||
      !headers["x-csrf-token"]?.trim() ||
      (headers.origin !== undefined && headers.origin !== pageOrigin) ||
      headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
        "application/json"
    )
      return "headers_unrelayable";
    headers.origin = pageOrigin;
    this.attempt.spent = this.attempt.registration;
    delete this.attempt.registration;
  }

  /** Undo the matching reserve. Only for a request the relay never sent. */
  release(pageOrigin: string, method: string): void {
    if (!this.attempt || pageOrigin !== SUMMIT_ORIGIN) return;
    if (method === "GET") this.attempt = undefined;
    else this.attempt.registration = this.attempt.spent;
  }

  register(
    pageOrigin: string,
    url: string,
    response: RelayedHttpResponse,
  ): boolean {
    if (!this.attempt || pageOrigin !== SUMMIT_ORIGIN) return false;
    this.attempt.registration = summitRegistration(url, response);
    return !!this.attempt.registration;
  }
}

const NAMES = new Set([
  "paypageId",
  "reportGroup",
  "id",
  "orderId",
  "encryptedAccount",
  "encryptedCvv",
  "publicKeyId",
  "pciNonSensitive",
  "requestType",
  "targetServer",
  "jsoncallback",
  "_",
]);

// eProtect-api3.js writes the RSA result as a minimal hex number, so leading
// zero bytes drop; the relay checks the exact key length.
function ciphertext(value: string | null): boolean {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64");
  return (
    bytes.length >= 253 &&
    bytes.length <= 1024 &&
    bytes.toString("base64") === value
  );
}

function metadata(value: string | null): boolean {
  if (
    !value ||
    value.length > 128 ||
    /[{}%\\]/.test(value) ||
    [...value].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return false;
  // Match the backend's card-shaped metadata exclusion without reading a card field.
  const cardShaped = [...value.matchAll(/\d[\d\s-]{11,}\d/g)].some(
    ([candidate]) => {
      const digits = candidate.replace(/[\s-]/g, "");
      if (!/^\d{13,19}$/.test(digits)) return false;
      let sum = 0;
      for (let offset = 0; offset < digits.length; offset++) {
        let digit = Number(digits[digits.length - 1 - offset]);
        if (offset % 2 === 1) {
          digit *= 2;
          if (digit > 9) digit -= 9;
        }
        sum += digit;
      }
      return sum % 10 === 0;
    },
  );
  if (cardShaped) throw new CardShapedMetadata();
  return true;
}

/** Recognition is a hint; the backend independently binds keys and recipient. */
export const worldpayEprotectHandler: PspHandler = {
  profileId: "worldpay-eprotect",
  candidateUrl(value) {
    try {
      const url = new URL(value);
      return (
        (url.hostname === "www.summitracing.com" && summitPath(url)) ||
        ([ORIGIN, PRELIVE, SECONDARY, PRELIVE_SECONDARY].includes(url.origin) &&
          url.pathname === PATH)
      );
    } catch {
      return false;
    }
  },
  async recognise(request, ports) {
    const url = new URL(request.url);
    // A named candidate never falls through to generic or secondary delivery.
    const invalid = () => {
      throw new Error("unsupported_eprotect_request");
    };
    if (
      summitPath(url) &&
      (url.hostname === "www.summitracing.com" ||
        ports.profileRelayed?.("worldpay-eprotect"))
    ) {
      const holdsNumber =
        !request.placeholderDigits ||
        textHoldsPlaceholderNumber(
          request.url + request.body,
          request.placeholderDigits,
        );
      if (
        ["GET", "HEAD"].includes(request.method) &&
        !request.body &&
        !holdsNumber
      )
        return undefined;
      // A wallet order is unrelated only while no card is held or registered.
      if (
        request.url === SUMMIT_ORIGIN + SUMMIT_PATH &&
        request.method === "POST" &&
        otherPaymentMethod(request.body) &&
        !holdsNumber &&
        !ports.profileRelayed?.("worldpay-eprotect") &&
        request.frameId &&
        (await ports.frameInSession(request.frameId, true)) &&
        !(await ports.placeholderOrigin(request.frameId))
      )
        return undefined;
      if (
        request.url !== SUMMIT_ORIGIN + SUMMIT_PATH ||
        request.method !== "POST" ||
        !["Fetch", "XHR"].includes(request.resourceType ?? "") ||
        !ports.profileSelected?.("worldpay-eprotect", "live") ||
        !ports.profileRelayed?.("worldpay-eprotect") ||
        !request.frameId ||
        !(await ports.frameInSession(request.frameId, true))
      )
        return invalid();
      // The placeholder has already been masked by the client. The interceptor
      // binds the continuation to the original frame and registration instead.
      return { environment: "live", forwardHeaders: "request" };
    }
    if (
      ![ORIGIN, PRELIVE, SECONDARY, PRELIVE_SECONDARY].includes(url.origin) ||
      url.pathname !== PATH
    )
      return undefined;
    if (
      ![ORIGIN, PRELIVE].includes(url.origin) ||
      url.username ||
      url.password ||
      url.hash ||
      request.method !== "GET" ||
      request.body !== "" ||
      request.resourceType !== "Script" ||
      !request.frameId
    )
      return invalid();
    const query = url.searchParams;
    if (
      request.url.length > 2048 ||
      [...query.keys()].some(
        (name) => !NAMES.has(name) || query.getAll(name).length !== 1,
      ) ||
      !ciphertext(query.get("encryptedAccount")) ||
      (query.has("encryptedCvv") && !ciphertext(query.get("encryptedCvv"))) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(query.get("publicKeyId") ?? "") ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(query.get("paypageId") ?? "") ||
      !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(
        query.get("jsoncallback") ?? "",
      ) ||
      query.get("requestType") !== "eProtect" ||
      query.get("targetServer") !== "primary" ||
      (query.has("_") && !/^\d{1,20}$/.test(query.get("_")!))
    )
      return invalid();
    for (const name of ["paypageId", "publicKeyId", "reportGroup", "id"])
      if (!metadata(query.get(name))) return invalid();
    if (!(await ports.frameInSession(request.frameId, true))) return invalid();
    const environment = url.origin === PRELIVE ? "test" : "live";
    const origin = await ports.placeholderOrigin(request.frameId);
    // Without the placeholder in its frame, this is someone else's card.
    if (!origin && !ports.profileSelected?.("worldpay-eprotect", environment))
      return request.placeholderDigits &&
        textHoldsPlaceholderNumber(request.url, request.placeholderDigits)
        ? invalid()
        : undefined;
    if (!origin || !/^https:\/\//.test(origin)) return invalid();
    // Summit sets orderId to CustomerNumber, explicitly empty for a guest.
    const guest =
      origin === SUMMIT_ORIGIN &&
      url.origin === ORIGIN &&
      query.get("orderId") === "" &&
      url.search.slice(1).split("&").includes("orderId=");
    if (!guest && !metadata(query.get("orderId"))) return invalid();
    const pci = query.get("pciNonSensitive");
    if (
      pci !== null &&
      !["", "true", "false"].includes(pci) &&
      !(guest && pci === "undefined")
    )
      return invalid();
    // JSONP retries change their callback and cache buster without changing the card request.
    query.delete("jsoncallback");
    query.delete("_");
    query.sort();
    return {
      uncertaintyUrl: url.href,
      environment,
      forwardHeaders: [],
      origin,
    };
  },
};
