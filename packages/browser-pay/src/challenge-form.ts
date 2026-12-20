export const CHALLENGE_ENTRY_DEBOUNCE_MS = 800;
export const CHALLENGE_ENTRY_AUTHORIZATION_MAX_AGE_MS = 500;
const CHALLENGE_APP_SETTLE_MS = 2000;

export function challengeFormScript(
  origin: string,
  waitingAttempt: 1 | 2 | undefined,
  navigationPending: boolean,
  navigationGeneration: number,
  networkPending: boolean,
  networkGeneration: number,
): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return;
    const state = globalThis.__sapiomChallengeForm ??= {};
    if (state.navigationGeneration !== ${navigationGeneration}) {
      state.navigationGeneration = ${navigationGeneration};
      delete state.noCodeSince;
    }
    if (document.readyState !== "complete" || !document.body?.firstElementChild || ${navigationPending}) {
      delete state.noCodeSince;
      delete state.responseSince;
    }
    if (!document.body?.firstElementChild) return;
    const app = () => {
      if (document.readyState !== "complete" || ${navigationPending}) return;
      state.noCodeSince ??= performance.now();
      return performance.now() - state.noCodeSince >= ${CHALLENGE_APP_SETTLE_MS} ? "app" : undefined;
    };
    const visible = (element) => {
      if (![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0) || getComputedStyle(element).visibility !== "visible") return false;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).opacity === "0") return false;
      }
      return true;
    };
    state.inspect = () => {
      const inputs = [...document.querySelectorAll("input")].filter((input) =>
        ["text", "password", "tel", "number"].includes(input.type) && visible(input) && !input.disabled && !input.matches?.(":disabled"));
      if (inputs.length !== 1) return app();
      const input = inputs[0];
      const form = input.form;
      if (!form) return app();
      delete state.noCodeSince;
      state.input = input;
      return "code";
    };
    state.ready = () => {
      if (state.inspect() !== "code") return false;
      const submits = [...state.input.form.elements].filter((button) =>
        button.type === "submit" && visible(button) &&
        ![button.textContent, button.value, button.getAttribute?.("aria-label")].some((label) =>
          /resend|send\\s+again|new\\s+code|cancel|back|another\\s+method|other\\s+method|try\\s+another\\s+way/i.test(label ?? "")));
      if (submits.length !== 1) return false;
      state.submit = submits[0];
      return true;
    };
    const kind = state.inspect();
    if (!${waitingAttempt ?? 0}) return kind;
    const responseKey = "${waitingAttempt}:${navigationGeneration}:${networkGeneration}";
    if (state.responseKey !== responseKey) {
      state.responseKey = responseKey;
      delete state.responseSince;
    }
    if (kind !== "code" || !state.ready() || state.submit.disabled || state.submit.matches?.(":disabled") || document.readyState !== "complete" || ${navigationPending} || ${networkPending}) {
      delete state.responseSince;
      return "waiting";
    }
    state.responseSince ??= performance.now();
    return performance.now() - state.responseSince >= ${CHALLENGE_APP_SETTLE_MS} ? "code" : "waiting";
  })()`;
}
