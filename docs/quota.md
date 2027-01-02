# Subscription quota

wherever reads the usage windows of the subscriptions its models draw on (Claude through the claude-max-proxy, Ollama cloud, Google AI Pro through a local CLIProxyAPI) and shows them in the composer, beside the context ring, for the open session's model. It is the one reader: other tools (quota-harvest) consume `GET /quota` instead of calling the APIs themselves.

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
    },
    "antigravity": {
      "label": "Antigravity",
      "source": "cliproxyapi-antigravity",
      "endpoint": "http://127.0.0.1:8317",
      "secretFile": "/run/secrets/pi/cliproxyapi",
      "providers": ["antigravity-gemini", "antigravity-claude"],
      "intervalMinutes": 15
    }
  }
}
```

- `intervalMinutes` (default 5, from 1 to 1440): how often every subscription is read. No source costs tokens. A subscription may set its own `intervalMinutes` (same range) to be read less often: it is then read on the first round at least that long (less a minute of slack) after its last read.
- `source`: `claude-oauth-usage` (`GET <endpoint>/api/oauth/usage` on the claude-max-proxy, the secret sent as `x-api-key`; default endpoint `https://claude.etherplay.io`), `ollama-balance` (`GET <endpoint>/api/balance`, the account API key as a Bearer token; default endpoint `https://ollama.com`), or `cliproxyapi-antigravity` (see below; default endpoint `http://127.0.0.1:8317`).
- `secret` (inline, on NixOS a `@sops:` placeholder the deployment renders into the 0400 config file) or `secretFile` (read on every poll; `~` expanded, a relative path taken from the config dir). `secret` wins. An unrendered `@sops:` placeholder, a missing or empty file are reported as the subscription's error; they never fail the server. The secret is never logged, never sent to a client, and redacted from errors. `wherever config show` redacts both keys.
- `providers`: the pi provider names whose models use this subscription. The composer shows the chip of the subscription whose `providers` contains the open session's model provider.
- `label` (default: the key) and `windowHours` (default `{"session": 5, "weekly": 168}`: the length of each window, used for the projection; `weekly:<model>` windows use `weekly`'s length unless given their own).

### `cliproxyapi-antigravity`

A Google AI Pro subscription signed in through Antigravity in a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). The proxy holds the Google token, so wherever reads through its **management API**, the secret being the management key (`management.secret-key`; the API is off while that is empty, and stays loopback-only unless `allow-remote` is set):

1. `GET <endpoint>/v8/management/credentials`: the first enabled credential whose provider is `antigravity`, for its `auth_index` and `project_id`.
2. `POST <endpoint>/v8/management/requests/api-call`, asking the proxy to send Google's `POST https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary` (`{"project": <project_id>}`) with that credential's token (`$TOKEN$`) and the Antigravity Hub User-Agent (`userAgent` overrides it). When the daily host's summary has no Gemini group, `cloudcode-pa.googleapis.com` is asked too and the groups are merged.

This is the route the proxy's own control panel uses; upstream declined a dedicated quota endpoint (router-for-me/CLIProxyAPI#3876). Each summary group (`Gemini Models`, `Claude and GPT models`) has a 5 h and a weekly bucket, read as `session:<scope>` and `weekly:<scope>`, the scope being the group name without "models" (`Gemini`, `Claude/GPT`). A bucket with a reset time but no `remainingFraction` is read as 100% used: proto3 JSON leaves out a zero. There is no paid state (`paidEnabled` absent).

## Readings

Each subscription has windows: `session` and `weekly`, plus Claude's scoped weekly limits as `weekly:<model display name>` (for example `weekly:Opus`). Antigravity's are all scoped (`session:Gemini`, `weekly:Claude/GPT`); a scoped window's length is its base window's (`session`: 5 h) unless `windowHours` names it. Each window has `usedPercent` (null when unknown), `resetsAt`, and `projectedPercent`: the percent it reaches at its reset if use goes on at the average pace since the window began (`used × length / elapsed`). The projection is null during the first 10% of a window, where extrapolating says nothing. A failed read keeps the previous windows and sets `error` (a short reason such as `HTTP 401`); `readAt` is the time of the last good read. A window past its reset shows 0% until the next read.

## Wire

- `quota_update` (server to every dashboard): the snapshot `{intervalMinutes, subscriptions: [{name, label, source, providers, readAt, error?, paidEnabled?, windows: [{window, usedPercent, resetsAt, projectedPercent}]}]}`, on connect and after every poll.
- `GET /quota` (token-gated like `/sessions`): `{"quota": <the same snapshot> | null}`.

## Composer chip

`⛽ 5h 12%→20% · wk 36%→72%`: each known window's used percent, with `→` the projection when it is higher. A scoped window shows only when the model id names its scope, or one of the scope's `/`-separated parts (`weekly:Opus` for `claude-opus-…`, `session:Claude/GPT` for `gpt-oss-…`). When every shown window has the same scope, the chip leaves the scope out (`5h 2% · wk 4%` for a Gemini model). Amber when a window is 70% used or projected past 100%, red from 90% used. The tooltip lists every window with its reset time, the age of the reading, and the last error. `Name ?` when the subscription has no reading but an error. Code: `server/src/quota-readers.ts`, `server/src/quota-service.ts`, `web/src/lib/core/quota.ts`.
