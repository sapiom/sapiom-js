import type { SealedExchangeProtocol } from "./sealed-exchange.js";
export type ProcessorEnvironment = "test" | "live";
export interface ProcessorProfileSelection {
  readonly profileId: string;
  readonly environment: ProcessorEnvironment;
}

/** Read-only request recognition; the interceptor owns every send and outcome. */
export interface PspHandler {
  readonly profileId: string;
  readonly sealedExchange?: SealedExchangeProtocol;
  recognise(
    request: HeldRequest,
    ports: HandlerPorts,
  ): Promise<Recognised | undefined>;
}
export interface HeldRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string;
  readonly frameId: string | undefined;
  readonly resourceType: string | undefined;
  readonly observedHashes: Iterable<string>;
}
export interface HandlerPorts {
  frameInSession(frameId: string): Promise<boolean>;
  placeholderOrigin(frameId: string): Promise<string | undefined>;
}
export interface Recognised {
  readonly delivery?: { readonly kind: "sealed-exchange" };
  readonly environment: ProcessorEnvironment;
  readonly forwardHeaders: readonly string[];
  readonly origin?: string;
}
