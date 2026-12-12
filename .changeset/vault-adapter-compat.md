---
"@sapiom/core": minor
---

Allow an exact vaultBaseURL override and reject malformed JSON and invalid secret maps/single-secret values on successful Vault reads, so existing HTTP adapters can adopt SDK retries without changing endpoint configuration or treating invalid data as empty secrets.

Invalid vaultBaseURL configuration is rejected immediately rather than retried.
