---
"@sapiom/mcp": minor
---

Remove the desktop host handshake and delegated credentials. Use the standard stdio server and call `performBrowserAuth(appURL, apiURL)` for API key login. The standalone `sapiom_dev_map` tool and `@sapiom/mcp/map` exports remain available.
