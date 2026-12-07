---
"@sapiom/browser-pay": minor
---

Emit 3-D Secure lifecycle and typed user prompts. Let agents submit only caller-supplied checkout 3DS codes through `submitChallengeCode`, with one retry when the ACS offers the code form again, then terminal denial. App approval waits for the user; timeout or denial never retries Pay. Codes are excluded from events, logs and errors.

Offer code prompts when the ACS form appears with no pending frame navigation. Wait for document completion and a two-second no-code settle window before asking for bank-app approval.

Bind each code prompt to its document. Settle submitted responses for two seconds before retry or denial, including inline rejections. Submit reactive forms through their live controls and reserve attempts after a Verify click or uncertain CDP execution.

Recognize initially disabled Verify controls, exclude alternate submit actions, follow only the original ACS HTTP redirect chain, and refuse same-origin checkout code prompts.

Wait for ACS verification requests to finish before the two-second rejection window. Queue rejection behind received challenge responses, re-prompt replacement documents on the same attempt, and rewrite an entry-replaced input once before clicking. Pending navigation resets bank-app classification.

Classify code inputs independently of submit readiness. Support form-associated external Verify controls and method alternatives, exclude disabled fieldsets, honor native validation opt-outs, and preserve proven refusals before any verification trigger, including native validation failures.

Require an eligible Verify for rejection evidence. Exclude transparent controls and refuse incompatible numeric codes before entry.

Run entry, deferred replacement settlement and Verify within one browser function. Wait 800 ms after each entry. Skip Verify when entry triggers submission, frame navigation or a challenge-frame request containing the caller argument verbatim or URL-encoded, regardless of method or resource type; telemetry without the argument does not suppress Verify. Preserve frame navigation state while the challenge request body is still being decoded.

Use monotonic receipt deadlines for prompt and submission eligibility as well as passive responses, with private protocol correlation. Keep later starts eligible behind unconfirmed starts, retain challenges after failed end continuations, and suppress ends for dropped starts.

Match complete raw or decoded 3DS request values, including base64, before Verify.
Authorize queued entry against the attached challenge before typing.
Recheck browser expiry before entry and click; settle rejection only after
submission and ignore zero-area or collapsed challenge controls.

Recheck live form validity after the final submission checkpoint, retaining the
entered attempt if validity changes there. Use browser monotonic time for app
and rejection settlement. Document promptless handoff and session restore cleanup.

Refuse browser entry when an authorization reply arrives more than 500 ms after its request.
