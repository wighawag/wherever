---
"wherever-dev": patch
"@wherever-dev/pi": patch
---

`attach_file` and `assistant_notify` are now sequential tools, so writing a file and attaching it (or sending it as a notification attachment) in the same batch of tool calls works. pi used to run that batch in parallel, and the attach checked for the file before the write had created it, failing with "file not found".
