---
"@sapiom/browser-pay": minor
---

Emit 3-D Secure lifecycle and typed user prompts. Let agents submit only caller-supplied checkout 3DS codes through `submitChallengeCode`, with one retry and terminal denial. App approval waits for the user; timeout or denial never retries Pay. Codes are excluded from events, logs and errors.

Offer code prompts immediately when the ACS form appears. Wait for document completion and a two-second no-code settle window before asking for bank-app approval.

Bind each code prompt to its document. Settle submitted responses for two seconds before retry or denial, including inline rejections. Submit reactive forms through their live controls and reserve attempts after a Verify click or uncertain CDP execution.

Recognize initially disabled Verify controls, exclude alternate submit actions, follow only the original ACS HTTP redirect chain, and refuse same-origin checkout code prompts.

Wait for ACS verification requests to finish before the two-second rejection window. Queue rejection behind received challenge responses, re-prompt replacement documents on the same attempt, and rewrite an entry-replaced input once before clicking. Pending navigation resets bank-app classification.

Classify code inputs independently of submit readiness. Support form-associated external Verify controls and method alternatives, exclude disabled fieldsets, honor native validation opt-outs, and reserve every refusal after entry events, including native validation failures.

Require an eligible Verify for rejection evidence. Exclude transparent controls and refuse incompatible numeric codes before entry.

Skip Verify when entry already triggers submission, navigation or an ACS request. Preserve frame navigation state while the challenge request body is still being decoded.
