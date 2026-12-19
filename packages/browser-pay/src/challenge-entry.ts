import {
  CHALLENGE_ENTRY_DEBOUNCE_MS,
  CHALLENGE_ENTRY_AUTHORIZATION_MAX_AGE_MS,
} from "./challenge-form.js";
import {
  type Session,
  readPageOrigin,
  topPageSession,
  headerValue,
} from "./paused-request.js";
import { CdpConnection } from "./cdp.js";
import { isRecord } from "./guards.js";

import type { PageChallenge } from "./challenge-flow.js";

interface ChallengeEntryContext {
  connection: CdpConnection;
  sessions: Map<string, Session>;
  open: ReadonlyMap<string, PageChallenge>;
  canResolve(challenge: PageChallenge): boolean;
  nextSequence(): number;
}
export async function submitChallengeCode(
  {
    connection,
    sessions,
    open,
    canResolve,
    nextSequence,
  }: ChallengeEntryContext,
  pageId: string,
  code: string,
): Promise<boolean> {
  if (
    typeof code !== "string" ||
    code.trim().length === 0 ||
    typeof pageId !== "string"
  )
    return false;
  const challenge = [...open.values()].find(
    (open) => open.start.pageId === pageId,
  );
  if (!challenge || !canResolve(challenge)) return false;
  const interaction = challenge.interaction;
  if (
    interaction?.phase !== "code" ||
    challenge.navigation?.loading ||
    challenge.navigation?.scheduled
  )
    return false;
  challenge.interaction = { ...interaction, phase: "submitting" };
  let invoked = false;
  let stopCheckpoint: (() => void) | undefined;
  const pendingBodies = new Set<Promise<unknown>>();
  let bodyReadFailed = false;
  const matchesValue = (value: unknown): boolean => {
    if (!code || (typeof value !== "string" && typeof value !== "number"))
      return false;
    const text = String(value);
    const encoded = Buffer.from(code).toString("base64");
    const encodedUrl = Buffer.from(code).toString("base64url");
    return [
      code,
      encoded,
      encoded.replace(/=+$/, ""),
      encodedUrl,
      encodedUrl + "=".repeat((4 - (encodedUrl.length % 4)) % 4),
    ].includes(text);
  };
  const containsCode = (
    value: unknown,
    url = false,
    headers?: unknown,
  ): boolean => {
    if (typeof value !== "string") return false;
    if (url) {
      try {
        return [...new URL(value).searchParams.values()].some(matchesValue);
      } catch {
        return false;
      }
    }
    if (
      headerValue(headers, "content-type")
        .split(";")[0]
        .trim()
        .toLowerCase() === "application/x-www-form-urlencoded"
    )
      return [...new URLSearchParams(value).values()].some(matchesValue);
    if (value === code) return true;
    try {
      const leafMatches = (leaf: unknown): boolean =>
        matchesValue(leaf) ||
        (typeof leaf === "object" &&
          leaf !== null &&
          Object.values(leaf).some(leafMatches));
      return leafMatches(JSON.parse(value));
    } catch {
      if (value.startsWith("--") && value.includes("\r\n")) {
        const boundary = value.slice(0, value.indexOf("\r\n"));
        const delimiter = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return value
          .split(
            new RegExp("\\r\\n(?=" + delimiter + "(?:\\r\\n|--(?:\\r\\n|$)))"),
          )
          .some((part) => {
            const split = part.indexOf("\r\n\r\n");
            return (
              split >= 0 &&
              /content-disposition:\s*form-data;/i.test(part.slice(0, split)) &&
              matchesValue(part.slice(split + 4))
            );
          });
      }
      return [...new URLSearchParams(value).values()].some(matchesValue);
    }
  };
  const binding = `__sapiomChallengeEntryReady_${nextSequence()}`;
  try {
    encodeURIComponent(code);
    const pageOrigin = await readPageOrigin(
      connection,
      sessions,
      challenge.start.sessionId,
      topPageSession(sessions, challenge.start.sessionId),
    );
    if (!canResolve(challenge)) return false;
    if (!pageOrigin || pageOrigin === challenge.start.documentOrigin) {
      challenge.interaction = interaction;
      return false;
    }
    const world = await connection.send(
      "Page.createIsolatedWorld",
      {
        frameId: challenge.start.frameId,
        worldName: challenge.world,
      },
      interaction.sessionId,
    );
    if (!canResolve(challenge)) return false;
    if (
      !isRecord(world) ||
      world.executionContextId !== interaction.contextId
    ) {
      challenge.interaction = interaction;
      return false;
    }
    if (challenge.navigation?.loading || challenge.navigation?.scheduled) {
      challenge.interaction = interaction;
      return false;
    }
    await connection.send(
      "Runtime.addBinding",
      { name: binding, executionContextId: interaction.contextId },
      interaction.sessionId,
    );
    if (!canResolve(challenge)) return false;
    if (challenge.navigation?.loading || challenge.navigation?.scheduled) {
      challenge.interaction = interaction;
      return false;
    }
    challenge.verification = { requests: new Set(), generation: 0 };
    const navigationGeneration = challenge.navigation?.generation ?? 0;
    const verification = challenge.verification;
    stopCheckpoint = connection.onEvent((event) => {
      if (
        event.method === "Network.requestWillBeSent" &&
        event.sessionId === interaction.sessionId &&
        event.params.frameId === challenge.start.frameId &&
        typeof event.params.requestId === "string" &&
        isRecord(event.params.request)
      ) {
        const request = event.params.request;
        if (
          containsCode(request.url, true) ||
          containsCode(request.postData, false, request.headers)
        )
          verification.triggered = true;
        else if (
          request.postData === undefined &&
          request.hasPostData === true
        ) {
          const body = connection
            .send(
              "Network.getRequestPostData",
              { requestId: event.params.requestId },
              interaction.sessionId,
            )
            .then((result) => {
              if (
                isRecord(result) &&
                containsCode(result.postData, false, request.headers)
              )
                verification.triggered = true;
            })
            .catch(() => {
              bodyReadFailed = true;
            });
          pendingBodies.add(body);
          void body.finally(() => pendingBodies.delete(body));
        }
        return;
      }
      if (
        event.method !== "Runtime.bindingCalled" ||
        event.sessionId !== interaction.sessionId ||
        event.params.executionContextId !== interaction.contextId ||
        event.params.name !== binding
      )
        return;
      void (async () => {
        while (pendingBodies.size) await Promise.all([...pendingBodies]);
        if (!code) return;
        const safe =
          !bodyReadFailed &&
          canResolve(challenge) &&
          challenge.interaction?.phase === "submitting" &&
          challenge.interaction.contextId === interaction.contextId &&
          !challenge.verification?.triggered &&
          !challenge.navigation?.loading &&
          !challenge.navigation?.scheduled &&
          navigationGeneration === (challenge.navigation?.generation ?? 0);
        await connection
          .send(
            "Runtime.evaluate",
            {
              expression: `globalThis.__sapiomChallengeForm?.entryReady?.(${safe})`,
              contextId: interaction.contextId,
              returnByValue: true,
            },
            interaction.sessionId,
          )
          .catch(() => {});
      })().catch(() => {});
    });
    const browserClock = await connection.send(
      "Runtime.evaluate",
      {
        expression: "performance.now()",
        contextId: interaction.contextId,
        returnByValue: true,
      },
      interaction.sessionId,
    );
    if (!canResolve(challenge)) return false;
    if (
      !isRecord(browserClock) ||
      !isRecord(browserClock.result) ||
      typeof browserClock.result.value !== "number" ||
      !Number.isFinite(browserClock.result.value) ||
      challenge.navigation?.loading ||
      challenge.navigation?.scheduled
    ) {
      challenge.interaction = interaction;
      return false;
    }
    const browserDeadline =
      browserClock.result.value + challenge.start.deadline - performance.now();
    invoked = true;
    const result = await connection.send(
      "Runtime.callFunctionOn",
      {
        functionDeclaration: `async function(code, origin, binding, deadline) {
          if (location.origin !== origin || document.readyState !== "complete") return false;
          const form = globalThis.__sapiomChallengeForm;
          if (!form || !form.ready()) return false;
          let input = form.input;
          const canEnter = (element) => element.type !== "number" || !/[^0-9]/.test(code);
          if (!canEnter(input)) return false;
          delete form.responseSince;
          let submitted = false;
          let triggered = false;
          const onSubmit = () => { submitted = true; };
          const checkpoint = async () => {
            await Promise.resolve();
            if (typeof requestAnimationFrame === "function") {
              await new Promise(resolve => {
                const timer = setTimeout(resolve, 50);
                requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
              });
            }
            const safe = await new Promise(resolve => {
              const timer = typeof setTimeout === "function" ? setTimeout(() => resolve(false), 1000) : undefined;
              const requestedAt = performance.now();
              form.entryReady = (safe) => { if (timer !== undefined) clearTimeout(timer); resolve(safe && performance.now() - requestedAt <= ${CHALLENGE_ENTRY_AUTHORIZATION_MAX_AGE_MS}); };
              globalThis[binding]("");
            });
            delete form.entryReady;
            if (!safe || submitted) triggered = true;
            return !triggered;
          };
          const enter = async (element) => {
            if (performance.now() >= deadline) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, code);
            element.dispatchEvent(new Event("input", { bubbles: true }));
            element.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, ${CHALLENGE_ENTRY_DEBOUNCE_MS}));
            return true;
          };
          document.addEventListener?.("submit", onSubmit, true);
          try {
            if (!await checkpoint()) return false;
            if (!form.ready() || form.input !== input) return false;
            if (!await enter(input)) return false;
            if (!await checkpoint()) return;
            if (!form.ready()) return false;
            if (form.input !== input) {
              input = form.input;
              if (!canEnter(input)) return false;
              if (!await enter(input)) return false;
              if (!await checkpoint()) return;
              if (!form.ready() || form.input !== input) return false;
            }
            if (form.submit.disabled || form.submit.matches?.(":disabled") ||
                form.submit.isConnected === false || input.isConnected === false ||
                ("form" in form.submit && form.submit.form !== input.form)) return false;
            const submit = form.submit;
            const valid = input.form.noValidate || submit.formNoValidate || input.form.checkValidity();
            if (!await checkpoint()) return;
            if (!valid) return false;
            if (!form.ready() || form.input !== input || form.submit !== submit ||
                submit.disabled || submit.matches?.(":disabled") ||
                submit.isConnected === false || input.isConnected === false ||
                ("form" in submit && submit.form !== input.form)) return false;
            if (!input.form.noValidate && !submit.formNoValidate &&
                Array.from(input.form.elements).some(control => control.willValidate && !control.validity.valid)) return;
            if (performance.now() >= deadline) return false;
            submit.click();
            return true;
          } finally {
            document.removeEventListener?.("submit", onSubmit, true);
          }
        }`,
        executionContextId: interaction.contextId,
        arguments: [
          { value: code },
          { value: challenge.start.documentOrigin },
          { value: binding },
          { value: browserDeadline },
        ],
        returnByValue: true,
        awaitPromise: true,
      },
      interaction.sessionId,
    );
    if (!canResolve(challenge)) return false;
    let value =
      isRecord(result) && isRecord(result.result)
        ? result.result.value
        : undefined;
    if (
      value === false &&
      (challenge.verification?.triggered ||
        navigationGeneration !== (challenge.navigation?.generation ?? 0))
    )
      value = undefined;
    challenge.interaction = {
      ...interaction,
      phase: value === false ? "code" : "waiting",
    };
    if (value === false) challenge.verification = undefined;
    return value === true;
  } catch {
    if (canResolve(challenge)) {
      challenge.interaction = invoked
        ? { ...interaction, phase: "waiting" }
        : interaction;
    }
    return false;
  } finally {
    stopCheckpoint?.();
    code = "";
    await connection
      .send("Runtime.removeBinding", { name: binding }, interaction.sessionId)
      .catch(() => {});
  }
}
