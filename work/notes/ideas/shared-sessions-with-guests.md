# Shared sessions with guests who can read and write

Let other people join a wherever session through a link, some sessions shared and the rest private. Inspired by Pi Roam's multiplayer. Aimed at partially untrusted guests: curious, careless or with a stolen account, not someone with a kernel exploit.

Depends on the spec `sandboxed-sessions`: a guest who can message an agent can use its shell, so only sandboxed sessions can be shared for writing.

## Direction

- **It lives in `@wherever-dev/sandbox`, not in wherever.** Guests connect to the runner, on its own port, through a minimal endpoint that knows one session. They never hold a wherever token or reach the main WebSocket, which also carries the inbox, quota and session list.
- **Private by default.** Sharing means creating a sandboxed session, optionally with a summary the owner has checked. An existing host session is never shared.
- **Once sandboxed, always sandboxed**, forks included, even after sharing stops.
- **Named guests** through expiring, revocable links. Each message shows its author, to people and to the model.
- **Visibility:** private, shared (watch, or watch and write), and later public (watch only) and shared folders with a private override.

## Who pays

- The owner sets the model. Guests cannot change it.
- A provider is marked as shared or not, and as compatible with others, for example `etherplay` not shared and compatible with `anthropic`. A guest's turn runs the same model through the guest's own compatible provider.
- Whoever starts a turn pays for all of it, so a guest's message queues as a new turn and never steers someone else's.
- No compatible provider means the guest cannot start a turn. It never falls back silently to the owner's credits.
- Guest keys stay in the runner's memory, with a spending cap. pi's virtual models choose the provider per request, which may fit.
- Costs to accept: switching provider loses the prompt cache, and pi drops earlier thinking.
- Check provider terms: plan credentials generally may not serve other people's requests, so guests should use API keys.

## Open

- How a guest proves who they are, and whether links alone are enough.
- Whether one VM user per session is worth it, to protect guests from each other.
- How the endpoint is reached from outside (tunnel, reverse proxy).
