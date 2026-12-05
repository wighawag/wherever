# A scheduled isolated job may choose its model, and a missing model falls back rather than failing

Every isolated job used to run on the jobs folder's default model, so a routine briefing cost as much as the hardest job. A prompt job in `schedule.json` (ADR 0015) may now carry `model` (`"provider:id"`, split at the first colon as the pool does, since ids such as `kimi-k3.1-pro:cloud` contain colons) and `thinking`, applied when its fresh session is created. Only ISOLATED jobs accept them: an inline job is delivered into the current assistant conversation, whose model belongs to that conversation, and a command job (ADR 0028) has no model. On either, the keys make the entry invalid rather than being silently ignored, so nobody believes a job runs cheaper than it does.

The model is checked twice. Adding a job through `assistant_schedule_add` refuses a model that is not available now (nothing is written). At fire time, a model that has gone away since (a provider removed, a key expired, a hand edit with a typo) does not stop the run: the session is created with the default, the server logs a warning, and the run log's `fired` entry records `modelFallback: {requested, reason}`, which `assistant_schedule_list` shows. A scheduled job that silently does not run is worse than one that ran on a more expensive model and says so.

## Considered Options

- **Fail the run when the model is missing.** Rejected: a reminder or briefing that never happens is the failure the scheduler exists to prevent; the fallback is visible in the listing.
- **Ignore `model` on inline jobs.** Rejected: it would look configured and do nothing.
- **Switch the assistant conversation's model for an inline job and back.** Rejected: it races with the human using that conversation.
