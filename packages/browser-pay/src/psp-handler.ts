/** Internal capture seam. The interceptor owns request state and transport. */
export interface PspHandler<SendInput, Preparation> {
  recognise(
    body: string,
    observedHashes: Iterable<string>,
    url: string,
  ): boolean;
  /** Prepare existing relay context or a refusal; do not send the request. */
  send?(input: SendInput): Preparation;
}
