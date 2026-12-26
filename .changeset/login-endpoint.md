---
"wherever-dev": minor
---

`wherever login --endpoint` adds a compatible endpoint (a gateway, proxy or local server that speaks the OpenAI or Anthropic API) from the terminal, as the dashboard's "Add a compatible endpoint" does. It is also the last entry of the `wherever login` list. It asks for the API, base URL, name, key and models (listed from the endpoint when it can), writes the provider to pi's `models.json` and the key to `auth.json`. `wherever login --endpoint ID` changes an endpoint (Enter keeps a value), and `wherever logout --endpoint ID` removes it with its key.
