/** Identify a single variant by its product page or the merchant's item ID. */
export type CheckoutLineItem = {
  quantity: number;
  options?: Record<string, string>;
} & (
  | { url: string; merchantItemId?: never }
  | { merchantItemId: string; url?: never }
);

/** Managed checkouts cannot use a network token. Never supply card details. */
export type CheckoutFunding = { credentialRoute?: "real_card_number" } & (
  | { paymentMethodId: string; source?: never; paymentCardId?: never }
  | { source: "external_card"; paymentCardId?: string; paymentMethodId?: never }
);

interface CheckoutTerms {
  merchant: { origin: string };
  lineItems: CheckoutLineItem[];
  /** A positive decimal string in major units, including shipping and taxes. */
  limits: { maxTotal: { amount: string; currency: "USD" } };
  metadata?: Record<string, unknown>;
}

/** One purchase at one store. Buyer and address fields use their wire names. */
export type CreateCheckoutRequest = CheckoutTerms & {
  /** Retain this key with the exact request. Sent only as Idempotency-Key. */
  idempotencyKey: string;
  buyer: {
    email: string;
    first_name: string;
    last_name: string;
    phone_number?: string;
  };
  fulfillment: {
    address: {
      first_name?: string;
      last_name?: string;
      street_address: string;
      extended_address?: string;
      address_locality: string;
      address_region?: string;
      postal_code?: string;
      address_country: string;
    };
    preference?: "cheapest_standard";
  };
  funding: CheckoutFunding;
  traceId?: string;
  returnUrl?: string;
} & (
    | { agentId?: string; agentName?: never }
    | { agentName: string; agentId?: never }
  );

export type CheckoutStatus =
  | "building"
  | "quoted"
  | "authorizing"
  | "completing"
  | "completed"
  | "denied"
  | "closed";

export interface CheckoutBudget {
  available: { value: string; currency: string };
  expiresAt: string | null;
}

/** Follow the server's action. Only share a hosted link with its intended actor. */
export type CheckoutNextAction =
  | {
      type: "wait";
      actor: "system";
      reason: "building" | "governing" | "paying";
      retryAfterSeconds: number;
    }
  | ((
      | { type: "approval"; actor: "approver" }
      | { type: "buyer_security_code"; actor: "buyer" }
    ) & {
      url: string | null;
      expiresAt: string | null;
    })
  | {
      type: "closed";
      actor: "none";
      reason: string;
      message: string;
      requestId?: string;
      ruleMessages?: string[];
      budget?: CheckoutBudget;
      missing?: string;
      messages?: Array<{
        type: string;
        code?: string;
        content?: string;
        severity?: string;
        path?: string;
        content_type?: string;
      }>;
    }
  | { type: "none"; actor: "none" };

/** A merchant can confirm an order without returning its ID. */
export type CheckoutOrder =
  | {
      outcome: "confirmed";
      id: string | null;
      label: string | null;
      permalinkUrl: string | null;
      /** Managed checkout returns the confirmation URL separately. */
      links: [];
    }
  | { outcome: "unknown" };

/** The unwrapped checkout. Buyer, address and funding are omitted on reads. */
export interface CheckoutResponse extends CheckoutTerms {
  id: string;
  status: CheckoutStatus;
  nextAction: CheckoutNextAction;
  /** Even a completed checkout can have an unknown order. Never pay again to resolve it. */
  order: CheckoutOrder | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
}
