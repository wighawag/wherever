---
"wherever-dev": patch
---

Rendered markdown: code blocks get a copy button (it works even when the block is collapsed). A new `:::prompt` ... `:::` block marks text meant to be pasted elsewhere: its body renders as markdown in a labelled box, with a copy button that copies the raw source verbatim. Unlike a ```prompt fence, the body may itself contain ``` code fences (a `:::` inside a code fence does not close the block).
