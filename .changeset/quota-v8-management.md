---
"wherever-dev": patch
---

Subscription quota: the `cliproxyapi-antigravity` source uses CLIProxyAPI's `/v8/management` API (`/credentials` and `/requests/api-call`), because CLIProxyAPI 8.2.0 removed `/v0/management`. It needs a CLIProxyAPI 8.x that has the v8 API (tested with 8.1.43 and 8.2.1); nothing to change in the config.
