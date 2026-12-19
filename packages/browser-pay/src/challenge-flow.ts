import { challengeFormScript } from "./challenge-form.js";
import {
  type Session,
  type PausedRequest,
  readPageOrigin,
  topPageSession,
  parsePaused,
  readStringField,
  headerValue,
} from "./paused-request.js";
import { CdpConnection, type CdpEvent } from "./cdp.js";
import { isRecord } from "./guards.js";
import { eventUrl, inflightKey } from "./request-identity.js";
import type { InterceptorEvent, AttachOptions } from "./interceptor.js";
import { submitChallengeCode } from "./challenge-entry.js";
const DEFAULT_CHALLENGE_TIMEOUT_MS = 600_000;
const CHALLENGE_FIELDS = [
  { start: "creq", end: "cres" },
  { start: "pareq", end: "pares" },
];

interface ChallengeObservation {
  origin: string;
  start: boolean;
  end: boolean;
  correlation?: Partial<
    Record<"threeDSServerTransID" | "acsTransID" | "MD", string>
  >;
}

type ChallengeEvent = Extract<
  InterceptorEvent,
  {
    type:
      | "challenge"
      | "challenge_ended"
      | "challenge_timeout"
      | "challenge_prompt"
      | "challenge_denied";
  }
>;

export interface PageChallenge {
  owner: string;
  start: ChallengeRequest;
  state: "open" | "ending" | "ended" | "timed_out" | "denied";
  interaction?:
    | { phase: "locating" | "app" }
    | {
        phase: "code" | "submitting" | "waiting";
        attempt: 1 | 2;
        sessionId: string;
        contextId: number;
      };
  verification?: {
    requests: Set<string>;
    generation: number;
    triggered?: boolean;
  };
  navigation?: { loading: boolean; scheduled: boolean; generation: number };
  poll?: ReturnType<typeof setTimeout>;
  world: string;
}

export interface ChallengeRequest {
  receivedAt: number;
  deadline: number;
  networkId?: string;
  documentOrigin: string;
  kind: "request";
  owner: string;
  sessionId: string;
  frameId?: string;
  pageId?: string;
  challenge?: PageChallenge;
  observation: "pending" | ChallengeObservation | undefined;
  status: "pending" | "settling" | "ready" | "dropped";
  applied: boolean;
  event?: ChallengeEvent;
  timer?: ReturnType<typeof setTimeout>;
}

type ChallengeEntry =
  | {
      kind: "rejection";
      navigationGeneration: number;
      networkGeneration: number;
      sessionId: string;
      contextId: number;
      challenge: PageChallenge;
      interaction: PageChallenge["interaction"];
      applied: boolean;
      event?: ChallengeEvent;
    }
  | ChallengeRequest
  | {
      kind: "timeout";
      start: ChallengeRequest;
      applied: boolean;
      event?: ChallengeEvent;
    };

type Pause = { challenge?: ChallengeRequest };

export class ChallengeFlow {
  private readonly frameNavigation = new Map<
    string,
    { sessionId?: string; state: NonNullable<PageChallenge["navigation"]> }
  >();
  private challengeSequence = 0;
  private readonly challenges: {
    open: Map<string, PageChallenge>;
    timers: Set<ReturnType<typeof setTimeout>>;
    log: ChallengeEntry[];
    drain?: ReturnType<typeof setImmediate>;
    stopped: boolean;
  } = { open: new Map(), timers: new Set(), log: [], stopped: false };

  constructor(
    private readonly connection: CdpConnection,
    private readonly sessions: Map<string, Session>,
    private readonly options: Pick<
      AttachOptions,
      "challengeTimeoutMs" | "placeholder"
    >,
    private readonly emit: (event: ChallengeEvent) => void,
  ) {}

  submit(pageId: string, code: string): Promise<boolean> {
    return submitChallengeCode(
      {
        connection: this.connection,
        sessions: this.sessions,
        open: this.challenges.open,
        canResolve: (challenge) => this.canResolveChallenge(challenge),
        nextSequence: () => ++this.challengeSequence,
      },
      pageId,
      code,
    );
  }

  onFrame(event: CdpEvent): void {
    if (
      event.method === "Page.frameDetached" &&
      event.params.reason !== "swap"
    ) {
      if (typeof event.params.frameId === "string")
        this.frameNavigation.delete(event.params.frameId);
      for (const challenge of this.challenges.open.values()) {
        if (challenge.start.frameId === event.params.frameId) {
          challenge.interaction = undefined;
          clearTimeout(challenge.poll);
        }
      }
    } else if (
      [
        "Page.frameStartedLoading",
        "Page.frameStoppedLoading",
        "Page.frameScheduledNavigation",
        "Page.frameClearedScheduledNavigation",
      ].includes(event.method)
    ) {
      const frameId = readStringField(event.params, "frameId");
      if (!frameId) return;
      const tracked = this.frameNavigation.get(frameId) ?? {
        sessionId: event.sessionId,
        state: { loading: false, scheduled: false, generation: 0 },
      };
      tracked.sessionId = event.sessionId;
      this.frameNavigation.set(frameId, tracked);
      const navigation = tracked.state;
      if (event.method === "Page.frameStartedLoading") {
        navigation.loading = true;
        navigation.generation++;
      } else if (event.method === "Page.frameStoppedLoading") {
        navigation.loading = false;
        navigation.scheduled = false;
      } else if (event.method === "Page.frameScheduledNavigation") {
        navigation.scheduled = true;
        navigation.generation++;
      } else navigation.scheduled = false;
      for (const challenge of this.challenges.open.values()) {
        if (challenge.start.frameId === frameId)
          challenge.navigation = navigation;
      }
    }
  }

  onDetach(sessionId: string): void {
    for (const [frameId, tracked] of this.frameNavigation) {
      if (tracked.sessionId === sessionId) this.frameNavigation.delete(frameId);
    }
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.frameNavigation.delete(session.targetId);
    for (const challenge of this.challenges.open.values()) {
      if (
        challenge.owner === sessionId ||
        challenge.start.sessionId === sessionId ||
        (challenge.interaction &&
          "sessionId" in challenge.interaction &&
          challenge.interaction.sessionId === sessionId)
      ) {
        challenge.interaction = undefined;
        clearTimeout(challenge.poll);
      }
    }
  }
  onRequestWillBeSent(
    event: CdpEvent,
    parsed: ReturnType<typeof parsePaused>,
  ): void {
    for (const challenge of this.challenges.open.values()) {
      const interaction = challenge.interaction;
      const verification = challenge.verification;
      if (
        verification &&
        interaction &&
        "sessionId" in interaction &&
        interaction.sessionId === event.sessionId &&
        challenge.start.frameId === event.params.frameId &&
        typeof event.params.requestId === "string"
      ) {
        verification.requests.add(
          inflightKey(interaction.sessionId, event.params.requestId),
        );
        verification.generation++;
      }
    }
    if (!parsed || !this.sessions.has(event.sessionId ?? "")) return;
    if (
      event.params.type !== "Document" ||
      !isRecord(event.params.redirectResponse)
    )
      return;
    const starts = new Set([
      ...this.challenges.log.filter(
        (entry): entry is ChallengeRequest => entry.kind === "request",
      ),
      ...[...this.challenges.open.values()].map((challenge) => challenge.start),
    ]);
    for (const start of starts) {
      if (
        start.networkId &&
        start.networkId === event.params.requestId &&
        start.sessionId === event.sessionId &&
        start.frameId === event.params.frameId &&
        (!start.challenge || start.challenge.interaction?.phase === "locating")
      ) {
        start.documentOrigin = eventUrl(
          parsed.request.url,
          this.options.placeholder.number,
        );
      }
    }
  }

  onNetworkCompletion(event: CdpEvent, requestId: string): void {
    for (const challenge of this.challenges.open.values()) {
      const verification = challenge.verification;
      if (
        verification?.requests.delete(
          inflightKey(event.sessionId ?? "", requestId),
        )
      ) {
        verification.generation++;
      }
    }
  }
  readChallenge(
    request: PausedRequest,
    body: string,
  ): ChallengeObservation | undefined {
    const contentType = headerValue(request.headers, "content-type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (!contentType) {
      try {
        JSON.parse(body);
        return;
      } catch {
        // URLSearchParams accepts JSON with ampersands, so exclude JSON first.
      }
    }
    const fields = new Map(
      [...new URLSearchParams(body)].map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    let correlation: ChallengeObservation["correlation"];
    const encoded = fields.get("cres") ?? fields.get("creq");
    if (encoded) {
      try {
        const payload: unknown = JSON.parse(
          Buffer.from(encoded, "base64url").toString("utf8"),
        );
        if (isRecord(payload)) {
          for (const key of ["threeDSServerTransID", "acsTransID"] as const) {
            if (typeof payload[key] === "string" && payload[key]) {
              correlation ??= {};
              correlation[key] = payload[key];
            }
          }
        }
      } catch {
        // Opaque ACS payloads retain tab-based lifecycle matching.
      }
    } else if (
      (fields.has("pareq") || fields.has("pares")) &&
      fields.get("md")
    ) {
      correlation = { MD: fields.get("md")! };
    }
    return {
      origin: eventUrl(request.url, this.options.placeholder.number),
      start: CHALLENGE_FIELDS.some((names) => fields.has(names.start)),
      end: CHALLENGE_FIELDS.some((names) => fields.has(names.end)),
      correlation,
    };
  }

  reserveChallenge(
    request: PausedRequest,
    sessionId: string,
  ): ChallengeRequest | undefined {
    if (this.challenges.stopped || request.method.toUpperCase() !== "POST")
      return;
    const contentType = headerValue(request.headers, "content-type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (contentType && contentType !== "application/x-www-form-urlencoded") {
      return;
    }
    const page = topPageSession(this.sessions, sessionId);
    const pageId = page ? this.sessions.get(page)?.targetId : undefined;
    const receivedAt = performance.now();
    const entry: ChallengeRequest = {
      kind: "request",
      receivedAt,
      deadline:
        receivedAt +
        (this.options.challengeTimeoutMs ?? DEFAULT_CHALLENGE_TIMEOUT_MS),
      networkId: request.networkId,
      documentOrigin: eventUrl(request.url, this.options.placeholder.number),
      owner: page ?? sessionId,
      sessionId,
      frameId: request.frameId,
      ...(pageId ? { pageId } : {}),
      observation: "pending",
      status: "pending",
      applied: false,
    };
    this.challenges.log.push(entry);
    // Reserve the deadline before reading, even when the start is still unknown.
    entry.timer = setTimeout(() => {
      this.challenges.timers.delete(entry.timer!);
      if (this.challenges.stopped) return;
      this.challenges.log.push({
        kind: "timeout",
        start: entry,
        applied: false,
      });
      this.advanceChallenges();
    }, this.options.challengeTimeoutMs ?? DEFAULT_CHALLENGE_TIMEOUT_MS);
    entry.timer.unref();
    this.challenges.timers.add(entry.timer);
    return entry;
  }

  resolveChallenge(
    inflight: Pause,
    observation: ChallengeObservation | undefined,
  ): void {
    const entry = inflight.challenge;
    if (this.challenges.stopped || !entry || entry.observation !== "pending")
      return;
    entry.observation = observation;
    this.advanceChallenges();
  }

  private clearChallengeTimer(entry: ChallengeRequest): void {
    if (!entry.timer) return;
    clearTimeout(entry.timer);
    this.challenges.timers.delete(entry.timer);
    entry.timer = undefined;
  }

  private advanceChallenges(): void {
    if (this.challenges.stopped) return;
    for (const entry of this.challenges.log) {
      if (entry.applied) continue;
      if (entry.kind === "request") {
        if (entry.observation === "pending") break;
        const open = this.challenges.open.get(entry.owner);
        if (
          entry.observation?.start &&
          !entry.observation.end &&
          open?.state === "open" &&
          (open.start.status === "pending" || open.start.status === "settling")
        )
          break;
      }
      entry.applied = true;
      if (entry.kind === "rejection") {
        const { challenge, interaction } = entry;
        if (
          !this.canResolveChallenge(challenge) ||
          challenge.interaction !== interaction ||
          interaction?.phase !== "waiting" ||
          challenge.navigation?.loading ||
          challenge.navigation?.scheduled ||
          entry.navigationGeneration !==
            (challenge.navigation?.generation ?? 0) ||
          challenge.verification?.requests.size ||
          entry.networkGeneration !== (challenge.verification?.generation ?? 0)
        )
          continue;
        if (interaction.attempt === 2) {
          challenge.state = "denied";
          this.challenges.open.delete(challenge.owner);
          this.clearChallengeTimer(challenge.start);
          entry.event = { ...challenge.start.event!, type: "challenge_denied" };
        } else {
          entry.event = {
            ...challenge.start.event!,
            origin: challenge.start.documentOrigin,
            type: "challenge_prompt",
            kind: "code",
            attempt: 2,
          };
        }
        continue;
      }
      if (entry.kind === "timeout") {
        const challenge = entry.start.challenge;
        if (
          challenge?.start === entry.start &&
          challenge.state !== "ended" &&
          challenge.state !== "denied" &&
          entry.start.event
        ) {
          if (this.challenges.open.get(challenge.owner) === challenge) {
            this.challenges.open.delete(challenge.owner);
          }
          if (challenge.state === "open") {
            challenge.state = "timed_out";
            clearTimeout(challenge.poll);
          }
          entry.event = { ...entry.start.event, type: "challenge_timeout" };
        }
        continue;
      }
      const observation = entry.observation;
      if (observation && observation !== "pending") {
        const { origin, start, end, correlation } = observation;
        const open = this.challenges.open.get(entry.owner);
        if (open && end) {
          const startObservation = open.start.observation;
          const expected =
            startObservation && startObservation !== "pending"
              ? startObservation.correlation
              : undefined;
          const shared =
            expected && correlation
              ? (
                  Object.keys(expected) as (keyof NonNullable<
                    typeof expected
                  >)[]
                ).filter((key) => correlation[key] !== undefined)
              : undefined;
          const matches =
            !shared ||
            (shared.length > 0 &&
              shared.every((key) => expected![key] === correlation![key]));
          if (matches && entry.receivedAt < open.start.deadline) {
            open.state = "ending";
            clearTimeout(open.poll);
            entry.challenge = open;
            entry.event = {
              type: "challenge_ended",
              origin,
              ...(entry.pageId ? { pageId: entry.pageId } : {}),
            };
            if (entry.status === "ready") this.completeChallenge(entry);
          }
        } else if (
          (!open || open.state === "ending") &&
          start &&
          !end &&
          entry.status !== "dropped"
        ) {
          // Mixed start/end forms while idle cannot establish a new challenge.
          entry.event = {
            type: "challenge",
            origin,
            ...(entry.pageId ? { pageId: entry.pageId } : {}),
          };
          const challenge: PageChallenge = {
            owner: entry.owner,
            start: entry,
            state: "open",
            interaction: { phase: "locating" },
            navigation: entry.frameId
              ? this.frameNavigation.get(entry.frameId)?.state
              : undefined,
            world: `sapiom-3ds-${++this.challengeSequence}`,
          };
          entry.challenge = challenge;
          this.challenges.open.set(entry.owner, challenge);
          continue;
        }
      }
      this.clearChallengeTimer(entry);
    }
    this.scheduleChallengeDelivery();
  }

  private completeChallenge(entry: ChallengeRequest): void {
    if (entry.event?.type !== "challenge_ended" || !entry.challenge) return;
    const challenge = entry.challenge;
    if (
      challenge.state === "ended" ||
      challenge.state === "timed_out" ||
      challenge.state === "denied"
    ) {
      entry.event = undefined;
      return;
    }
    challenge.state = "ended";
    if (this.challenges.open.get(challenge.owner) === challenge) {
      this.challenges.open.delete(challenge.owner);
    }
    this.clearChallengeTimer(challenge.start);
  }

  beginChallengeSettlement(inflight: Pause): void {
    if (this.challenges.stopped || !inflight.challenge) return;
    inflight.challenge.status = "settling";
    this.scheduleChallengeDelivery();
  }

  settleChallenge(inflight: Pause, continued: boolean): void {
    const entry = inflight.challenge;
    if (this.challenges.stopped || !entry) return;
    entry.status = continued ? "ready" : "dropped";
    if (continued) this.completeChallenge(entry);
    else {
      this.clearChallengeTimer(entry);
      if (this.challenges.open.get(entry.owner)?.start === entry) {
        this.challenges.open.delete(entry.owner);
      }
    }
    // A failed end retains its start's deadline because CRes never reached the merchant.
    this.advanceChallenges();
  }

  private scheduleChallengeDelivery(): void {
    if (this.challenges.stopped || this.challenges.drain) return;
    this.challenges.drain = setImmediate(() => {
      this.challenges.drain = undefined;
      this.deliverChallenges();
    });
  }

  private deliverChallenges(): void {
    const log = this.challenges.log;
    while (!this.challenges.stopped && log.length > 0 && log[0].applied) {
      const entry = log[0];
      const status =
        entry.kind === "request"
          ? entry.status
          : entry.kind === "timeout"
            ? entry.start.status
            : "ready";
      // A listener may detach, so even non-events wait for their decision's command.
      if (status === "pending" || (entry.event && status === "settling")) break;
      log.shift();
      if (entry.kind === "timeout") {
        const challenge = entry.start.challenge;
        if (
          !entry.event ||
          !challenge ||
          challenge.state === "ended" ||
          challenge.state === "denied"
        )
          continue;
        challenge.state = "timed_out";
      }
      if (
        entry.kind === "rejection" &&
        entry.event?.type === "challenge_prompt"
      ) {
        const { challenge, interaction } = entry;
        if (
          !this.canResolveChallenge(challenge) ||
          challenge.interaction !== interaction ||
          interaction?.phase !== "waiting" ||
          challenge.navigation?.loading ||
          challenge.navigation?.scheduled ||
          entry.navigationGeneration !==
            (challenge.navigation?.generation ?? 0) ||
          challenge.verification?.requests.size ||
          entry.networkGeneration !== (challenge.verification?.generation ?? 0)
        )
          continue;
        challenge.interaction = {
          ...interaction,
          sessionId: entry.sessionId,
          contextId: entry.contextId,
          phase: "code",
          attempt: 2,
        };
        challenge.verification = undefined;
      }
      if (
        entry.kind === "request" &&
        entry.event?.type === "challenge_ended" &&
        entry.challenge?.start.status !== "ready"
      )
        continue;
      if (entry.event && status === "ready") {
        this.emit(entry.event);
        if (
          entry.kind === "request" &&
          entry.event.type === "challenge" &&
          entry.challenge
        ) {
          void this.pollChallenge(entry.challenge);
        }
      }
    }
  }

  private canResolveChallenge(challenge: PageChallenge): boolean {
    return (
      !this.challenges.stopped &&
      challenge.state === "open" &&
      performance.now() < challenge.start.deadline &&
      this.challenges.open.get(challenge.owner) === challenge &&
      challenge.interaction !== undefined &&
      this.sessions.has(challenge.owner) &&
      this.sessions.has(challenge.start.sessionId)
    );
  }

  private async pollChallenge(challenge: PageChallenge): Promise<void> {
    if (!this.canResolveChallenge(challenge) || !challenge.start.frameId)
      return;
    try {
      const pageOrigin = await readPageOrigin(
        this.connection,
        this.sessions,
        challenge.start.sessionId,
        topPageSession(this.sessions, challenge.start.sessionId),
      );
      if (
        !this.canResolveChallenge(challenge) ||
        !pageOrigin ||
        pageOrigin === challenge.start.documentOrigin
      )
        return;
      const candidates = [
        this.sessions.get(challenge.start.sessionId)!,
        ...[...this.sessions.values()].filter(
          (session) =>
            session.sessionId !== challenge.start.sessionId &&
            topPageSession(this.sessions, session.sessionId) ===
              challenge.owner,
        ),
      ];
      for (const session of candidates) {
        if (!this.canResolveChallenge(challenge)) return;
        try {
          const world = await this.connection.send(
            "Page.createIsolatedWorld",
            {
              frameId: challenge.start.frameId,
              worldName: challenge.world,
            },
            session.sessionId,
          );
          if (!this.canResolveChallenge(challenge)) return;
          if (!isRecord(world) || typeof world.executionContextId !== "number")
            continue;
          const contextId = world.executionContextId;
          const interaction = challenge.interaction!;
          const navigationGeneration = challenge.navigation?.generation ?? 0;
          const networkGeneration = challenge.verification?.generation ?? 0;
          const result = await this.connection.send(
            "Runtime.evaluate",
            {
              expression: challengeFormScript(
                challenge.start.documentOrigin,
                interaction.phase === "waiting"
                  ? interaction.attempt
                  : undefined,
                !!(
                  challenge.navigation?.loading ||
                  challenge.navigation?.scheduled
                ),
                navigationGeneration,
                !!challenge.verification?.requests.size,
                networkGeneration,
              ),
              contextId,
              returnByValue: true,
            },
            session.sessionId,
          );
          if (
            !this.canResolveChallenge(challenge) ||
            challenge.interaction !== interaction
          )
            return;
          const kind =
            isRecord(result) && isRecord(result.result)
              ? result.result.value
              : undefined;
          if (kind !== "app" && kind !== "code" && kind !== "waiting") continue;
          if (interaction.phase === "submitting") return;
          if (
            challenge.navigation?.loading ||
            challenge.navigation?.scheduled ||
            navigationGeneration !== (challenge.navigation?.generation ?? 0) ||
            !!challenge.verification?.requests.size ||
            networkGeneration !== (challenge.verification?.generation ?? 0)
          )
            continue;
          if (
            kind === "code" &&
            interaction.phase === "code" &&
            interaction.contextId === contextId &&
            interaction.sessionId === session.sessionId
          ) {
            break;
          } else if (kind === "code") {
            if (interaction.phase === "waiting") {
              if (
                !this.challenges.log.some(
                  (entry) =>
                    entry.kind === "rejection" &&
                    entry.challenge === challenge &&
                    entry.interaction === interaction,
                )
              ) {
                this.challenges.log.push({
                  kind: "rejection",
                  navigationGeneration,
                  networkGeneration,
                  sessionId: session.sessionId,
                  contextId,
                  challenge,
                  interaction,
                  applied: false,
                });
                this.advanceChallenges();
              }
              return;
            }
            const attempt =
              interaction.phase === "code" ? interaction.attempt : 1;
            challenge.interaction = {
              phase: "code",
              attempt,
              sessionId: session.sessionId,
              contextId,
            };
            this.emit({
              ...challenge.start.event!,
              origin: challenge.start.documentOrigin,
              type: "challenge_prompt",
              kind: "code",
              attempt,
            });
          } else if (kind === "app" && interaction.phase === "locating") {
            challenge.interaction = { phase: "app" };
            this.emit({
              ...challenge.start.event!,
              origin: challenge.start.documentOrigin,
              type: "challenge_prompt",
              kind: "app",
              attempt: 1,
            });
          }
          break;
        } catch {
          // Frame navigation invalidates execution contexts; retry until the existing deadline.
        }
      }
    } finally {
      if (this.canResolveChallenge(challenge)) {
        challenge.poll = setTimeout(() => {
          void this.pollChallenge(challenge);
        }, 100);
        challenge.poll.unref();
      }
    }
  }

  close(): void {
    this.challenges.stopped = true;
    for (const timer of this.challenges.timers) clearTimeout(timer);
    this.challenges.timers.clear();
    for (const challenge of this.challenges.open.values())
      clearTimeout(challenge.poll);
    this.challenges.open.clear();
    this.frameNavigation.clear();
    this.challenges.log.length = 0;
    clearImmediate(this.challenges.drain);
    this.challenges.drain = undefined;
  }
}
