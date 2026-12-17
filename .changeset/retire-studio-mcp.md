---
"@sapiom/mcp": minor
---

Remove the Agent Studio host handshake, delegated credentials, and `sapiom_send_feedback`. Use the standard stdio server and call `performBrowserAuth(appURL, apiURL)` for API key login. The standalone `sapiom_dev_map` tool and `@sapiom/mcp/map` exports remain available.
