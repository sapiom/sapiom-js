---
"@sapiom/browser-pay": minor
---

Emit 3-D Secure lifecycle and typed user prompts. Let agents submit only caller-supplied checkout 3DS codes through `submitChallengeCode`, with one retry and terminal denial. App approval waits for the user; timeout or denial never retries Pay. Codes are excluded from events, logs and errors.

Offer code prompts immediately when the ACS form appears. Wait for document completion and a two-second no-code settle window before asking for bank-app approval.

Bind each code prompt to its document. Settle submitted responses for two seconds before retry or denial, including inline rejections. Submit reactive forms through their live controls and preserve attempts when submission is unconfirmed.

Recognize initially disabled Verify controls, exclude alternate submit actions, follow only the original ACS HTTP redirect chain, and refuse same-origin checkout code prompts.
