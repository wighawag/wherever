---
"wherever-dev": minor
---

Subscription quota: new `cliproxyapi-antigravity` source for a Google AI Pro subscription served by a local CLIProxyAPI. wherever asks the proxy's management API (`/v0/management/auth-files`, then `/v0/management/api-call`) to send Google's `retrieveUserQuotaSummary` with the Antigravity credential's token, and shows the 5 h and weekly buckets of the Gemini and Claude/GPT groups as `session:<group>` / `weekly:<group>` windows. The composer picks the group the open model belongs to and leaves the shared scope out of the chip. A subscription can now set its own `intervalMinutes` to be read less often than the others. See docs/quota.md.
