---
"wherever-dev": patch
---

wherever marks every session it loads again for its mail in shipmates' database (shipmates 0.8, its D46 `markResumer`): as a session leaves the pool, at spawn, and for all of them when its shipmates connection opens; `forget` clears the mark. A `session_tell` to a session wherever unloaded now says "within seconds: wherever unloaded it and is running" instead of "only when someone resumes it". Depends on shipmates 0.8 and @shipmates/pi 0.9.2 (schema migration 4: older shipmates copies refuse the database, so the pi extension on terminals moves with this release).
