---
"@sapiom/core": minor
---

Allow an exact vaultBaseURL override and reject malformed JSON and invalid single-secret values on successful Vault reads, so existing HTTP adapters can adopt SDK retries without changing endpoint configuration or treating invalid data as empty secrets.
