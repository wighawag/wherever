---
"wherever-dev": minor
---

Add a compatible endpoint from the dashboard: Settings, "Model providers", "+ Add a compatible endpoint" adds a gateway, proxy or local server that speaks the OpenAI (chat completions or responses) or Anthropic messages API, such as AIReiter, LiteLLM, Ollama or LM Studio. Give it a base URL, an API key (or "no key needed") and its models, which "Fetch from the endpoint" can list for you. It is written as a custom provider in pi's `~/.pi/agent/models.json` (backed up first, refused when the file has comments or is a symlink, and put back if pi does not accept it), while the key is stored in `auth.json`, never in `models.json`. Custom endpoints can be edited and removed from the same list.
