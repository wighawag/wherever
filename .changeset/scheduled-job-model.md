---
"wherever-dev": minor
"@wherever-dev/pi": patch
---

Scheduled isolated jobs can choose their model: `assistant_schedule_add` (and its CLI twin) accepts `model` (`"provider:id"`, the id may contain colons) and `thinking` for an isolated prompt job, refusing a model that is not available. The job's session is created with them; if the model has gone away by the time the job fires, it runs on the default model and the run log and `assistant_schedule_list` say so. `model` / `thinking` on an inline or command job make the entry invalid (ADR 0030).
