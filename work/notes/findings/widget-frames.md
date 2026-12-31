---
title: What a locked widget frame can and cannot do in real browsers
slug: widget-frames
source: 'spike and prototype on telemaque, 2026-12-31: Chromium (system build) and Firefox (Playwright 1538), scripts in ~/dev/spikes/widget-spike (frames.mjs, frames2.mjs, rtc.mjs, rtc2.mjs, hang.mjs); prototype on branch prototype/widgets. Corrected the same day while building slice 1 (Chromium 152 and Playwright 1234, Firefox 153): server/test/widget-frames-browser.test.ts and widget-freeze-browser.test.ts'
---

# What a locked widget frame can and cannot do in real browsers

Measured for the spec `widgets`. "Locked" is `<iframe sandbox="allow-scripts" srcdoc>` with a CSP of `default-src 'none'` plus inline script and style.

- **Isolation holds.** The frame cannot read the parent's `localStorage` and has none of its own.
- **Microphone and screen are refused** in it, even with `allow="microphone *"`. A frame on a REAL origin of its own, with `allow="microphone; display-capture"`, gets them in Chromium. In Firefox the microphone worked; screen sharing was allowed but not provable headless (no screen).
- **Self navigation leaks.** The frame can navigate ITSELF to an outside address, and the CSP inside it does not stop that. A `frame-src` rule on the PARENT page does. `srcdoc` needs no allowance there, so the rule can be `'none'`.
- **WebRTC** sends packets despite the CSP, and `webrtc 'block'`, in a meta tag or a header, did not stop Chromium. Deleting `RTCPeerConnection` before the widget's code runs helps only in that one realm: it is back in a nested `srcdoc` or `javascript:` frame, and after navigating to `data:` or `blob:`. The first version of this note said nested frames were safe: that test never ran its attack (an unclosed script tag), and its Firefox runs had no control (Firefox gathers no loopback candidates by default, so silence meant nothing).
- **Ways to an `iframe` element that are easy to miss,** each of which got WebRTC out in both browsers until closed: `DOMImplementation.createDocument(xhtml, 'iframe')`; an object whose `toString()` moves the element to an XML document between the check and the parsing; a Trusted Types `default` policy, which rewrites HTML after it was cleaned. In Chromium, HTML pasted into an editable element keeps an `<iframe src>`.
- **A `MutationObserver` can take a `srcdoc` frame out before it loads,** in both browsers, closed shadow roots included when `attachShadow` is wrapped. It is too late for `<link>`, which acts on insertion.
- **An attack test can disarm itself:** the lock cleans the whole page, scripts included, so a literal `<iframe` in an attack's script never arrived. The tests write it as `\x3ciframe`.
- **`<link rel=prerender>` sends a full GET** in Chromium, whatever the CSP and `frame-src` say.
- **Names are looked up before a request is refused.** Firefox: on `fetch`, `dns-prefetch`, `prefetch` and links in the page, all gone once `fetch` and `<link>` are and `x-dns-prefetch-control` is off. Chromium: on every navigation of the frame, plus a TCP connection with nothing sent. `credentialless`, `x-dns-prefetch-control`, COEP, a wider page CSP and one more frame around it changed nothing. `location=...; stop()` in a loop got 83 names out in 2.5 seconds.
- **Playwright hides leaks:** its headless shell and `--disable-background-networking` make no such lookups. Use the full browser without that flag. Chromium also keeps a page that is not itself on loopback from reaching loopback, so a control has to be served from there.
- **Forms need `allow-forms`:** without it the submit event never fires. With `form-action 'none'` nothing is submitted, and the leak tests still pass.
- **An endless loop freezes the parent page** in Firefox, and in Chromium without process isolation for sandboxed frames. With isolation (desktop Chromium's default) the parent did not notice.
- **Frames below the visible area report a height of 0 and are then paused,** observers included. Measure again by timer, and ignore 0.
- **A reconnect rebuilds the frame** if it is keyed by message id, since wherever gives history messages new ids on each resync. Typed values were lost until the key was made stable.
- **A trusted app survives a session switch** only when its frame lives outside the chat list. over-my-shoulder needed no change to run this way.
- **Playwright's Firefox loses the first click into a frame** while a field of the page has the focus: the frame gets the focus, the field in it does not, and text typed then is lost. Any iframe on any page does it. Not seen in Chromium, not tried in a Firefox driven by hand.
- **What survives a killed browser:** a `localStorage` write is lost when every process is killed 0.3 or 3 seconds later, and kept after 8, in both browsers. An IndexedDB transaction with `durability: 'strict'` that completed is kept in all cases.
