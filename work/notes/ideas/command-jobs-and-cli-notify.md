---
title: 'Scheduled command jobs and a CLI notify, so tools can be hosted without an LLM turn'
slug: command-jobs-and-cli-notify
---

Every wherever scheduled job is an assistant LLM turn, and `assistant_notify` is only reachable as a tool from a session connected to the server. A tool like quota-harvest (`~/dev/github/wighawag/quota-harvest`), which wants wherever to run `quota-harvest tick` every 30 minutes and relay its notifications, therefore costs one LLM turn per tick, 48 a day, to run a shell command. Two additions would remove that: a schedule job type that runs a command with no model (its stdout or exit code optionally turned into a notification), and a standalone `wherever notify --title ... --body ...` CLI (or local HTTP endpoint) for any process on the machine. Spotted 2026-11-29 while writing the quota-harvest spec; see its `work/notes/findings/host-integration-points.md`.
