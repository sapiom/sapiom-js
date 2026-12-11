---
"@sapiom/browser-pay": minor
---

Remove the `KnownRefusalReason` and `RefusalReason` types. The `refused` event's `reason` is now `string`: the relay's reason, or `unrecognized` when the SDK cannot show it safely. Each reason and its meaning is in [Relay refusals](https://docs.sapiom.ai/api-reference/errors#relay-refusals). Runtime behavior is unchanged.
