export type ProcessorEnvironment = "test" | "live";
export interface ProcessorProfileSelection {
  readonly profileId: string;
  readonly environment: ProcessorEnvironment;
}

/** Read-only request recognition; the interceptor owns every send and outcome. */
export interface PspHandler {
  readonly profileId: string;
  /** Hold a body-free candidate for recognition; this never authorizes relay. */
  candidateUrl?(url: string): boolean;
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
  /** The placeholder's digits, for a processor that sends some of them in clear. */
  readonly placeholderDigits?: string;
}
export interface HandlerPorts {
  profileSelected?(
    profileId: string,
    environment: ProcessorEnvironment,
  ): boolean;
  profileRelayed?(profileId: string): boolean;
  frameInSession(frameId: string, includeRoot?: boolean): Promise<boolean>;
  placeholderOrigin(frameId: string): Promise<string | undefined>;
}
/** A refusal that deliberately omits any untrusted field value. */
export class CardShapedMetadata extends Error {}

export interface Recognised {
  readonly environment: ProcessorEnvironment;
  readonly forwardHeaders: readonly string[] | "request";
  readonly origin?: string;
  /** Reserve this operation once per attachment. Relay and replay still use the exact request URL. */
  readonly uncertaintyUrl?: string;
}
