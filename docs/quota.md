# Subscription quota

wherever reads the usage windows of the subscriptions its models draw on (Claude through the claude-max-proxy, Ollama cloud) and shows them in the composer, beside the context ring, for the open session's model. It is the one reader: other tools (quota-harvest) consume `GET /quota` instead of calling the APIs themselves.

## Config

The `quota` block of `config.json`, read once at start (a change takes effect on restart). Without it nothing is read, no frame is sent and `GET /quota` answers `{"quota": null}`.

```json
"quota": {
  "intervalMinutes": 5,
  "subscriptions": {
    "claude": {
      "label": "Claude",
      "source": "claude-oauth-usage",
      "endpoint": "https://claude.etherplay.io",
      "secret": "@sops:pi/etherplay",
      "providers": ["etherplay"]
    },
    "ollama": {
      "label": "Ollama",
      "source": "ollama-balance",
      "secretFile": "/run/secrets/wherever/ollamaApiKey",
      "providers": ["ollama"]
    }
  }
}
```

- `intervalMinutes` (default 5, from 1 to 1440): how often every subscription is read. Both endpoints cost no tokens.
- `source`: `claude-oauth-usage` (`GET <endpoint>/api/oauth/usage` on the claude-max-proxy, the secret sent as `x-api-key`; default endpoint `https://claude.etherplay.io`) or `ollama-balance` (`GET <endpoint>/api/balance`, the account API key as a Bearer token; default endpoint `https://ollama.com`).
- `secret` (inline, on NixOS a `@sops:` placeholder the deployment renders into the 0400 config file) or `secretFile` (read on every poll; `~` expanded, a relative path taken from the config dir). `secret` wins. An unrendered `@sops:` placeholder, a missing or empty file are reported as the subscription's error; they never fail the server. The secret is never logged, never sent to a client, and redacted from errors. `wherever config show` redacts both keys.
- `providers`: the pi provider names whose models use this subscription. The composer shows the chip of the subscription whose `providers` contains the open session's model provider.
- `label` (default: the key) and `windowHours` (default `{"session": 5, "weekly": 168}`: the length of each window, used for the projection; `weekly:<model>` windows use `weekly`'s length unless given their own).

## Readings

Each subscription has windows: `session` and `weekly`, plus Claude's scoped weekly limits as `weekly:<model display name>` (for example `weekly:Opus`). Each window has `usedPercent` (null when unknown), `resetsAt`, and `projectedPercent`: the percent it reaches at its reset if use goes on at the average pace since the window began (`used × length / elapsed`). The projection is null during the first 10% of a window, where extrapolating says nothing. A failed read keeps the previous windows and sets `error` (a short reason such as `HTTP 401`); `readAt` is the time of the last good read. A window past its reset shows 0% until the next read.

## Wire

- `quota_update` (server to every dashboard): the snapshot `{intervalMinutes, subscriptions: [{name, label, source, providers, readAt, error?, paidEnabled?, windows: [{window, usedPercent, resetsAt, projectedPercent}]}]}`, on connect and after every poll.
- `GET /quota` (token-gated like `/sessions`): `{"quota": <the same snapshot> | null}`.

## Composer chip

`⛽ 5h 12%→20% · wk 36%→72%`: each known window's used percent, with `→` the projection when it is higher. A scoped weekly window shows only when the model id names its scope (`weekly:Opus` for `claude-opus-…`). Amber when a window is 70% used or projected past 100%, red from 90% used. The tooltip lists every window with its reset time, the age of the reading, and the last error. `Name ?` when the subscription has no reading but an error. Code: `server/src/quota-readers.ts`, `server/src/quota-service.ts`, `web/src/lib/core/quota.ts`.
