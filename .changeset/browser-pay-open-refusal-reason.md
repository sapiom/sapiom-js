---
"@sapiom/browser-pay": minor
---

Remove `KNOWN_REFUSAL_REASONS`, `KnownRefusalReason` and `RefusalReason`. The SDK's list fell behind the reasons the Sapiom relay sends, and it served only types. The `refused` event's `reason` is now typed as `string`: the relay's reason, or `unrecognized` when the SDK cannot show it safely. The reasons and their meanings are listed in the Sapiom docs under Relay refusals. Runtime behavior is unchanged.
