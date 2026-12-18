import { CardShapedMetadata, type PspHandler } from "./psp-handler.js";

const ORIGIN = "https://request.eprotect.vantivcnp.com";
const PRELIVE = "https://request.eprotect.vantivprelive.com";
const PRELIVE_SECONDARY = "https://secondary.eprotect.vantivprelive.com";
const SECONDARY = "https://secondary.eprotect.vantivcnp.com";
const PATH = "/eProtect/paypage";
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

function ciphertext(value: string | null): boolean {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64");
  return (
    bytes.length >= 256 &&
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
        [ORIGIN, PRELIVE, SECONDARY, PRELIVE_SECONDARY].includes(url.origin) &&
        url.pathname === PATH
      );
    } catch {
      return false;
    }
  },
  async recognise(request, ports) {
    const url = new URL(request.url);
    if (
      ![ORIGIN, PRELIVE, SECONDARY, PRELIVE_SECONDARY].includes(url.origin) ||
      url.pathname !== PATH
    )
      return undefined;
    // A named candidate never falls through to generic or secondary delivery.
    const invalid = () => {
      throw new Error("unsupported_eprotect_request");
    };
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
      (query.has("pciNonSensitive") &&
        !["", "true", "false"].includes(query.get("pciNonSensitive")!)) ||
      (query.has("_") && !/^\d{1,20}$/.test(query.get("_")!))
    )
      return invalid();
    for (const name of [
      "paypageId",
      "publicKeyId",
      "reportGroup",
      "id",
      "orderId",
    ])
      if (!metadata(query.get(name))) return invalid();
    if (!(await ports.frameInSession(request.frameId, true))) return invalid();
    const origin = await ports.placeholderOrigin(request.frameId);
    if (!origin || !/^https:\/\//.test(origin)) return invalid();
    // JSONP retries change their callback and cache buster without changing the card request.
    query.delete("jsoncallback");
    query.delete("_");
    query.sort();
    return {
      uncertaintyUrl: url.href,
      environment: url.origin === PRELIVE ? "test" : "live",
      forwardHeaders: [],
      origin,
    };
  },
};
