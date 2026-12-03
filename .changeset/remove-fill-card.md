---
"@sapiom/browser-pay": minor
---

Remove `fillCard` (SAP-5470) and its types (`CardField`, `CardToFill`, `FillCardOptions`, `FillCardResult`, `FrameLike`, `LocatorLike`, `PageLike`). Breaking: its field guessing typed into card vaults' hidden decoy inputs (Shopify's expiry among them). Type the placeholder into the checkout's real card fields yourself; the README's "Typing the card" names Shopify's fields.
