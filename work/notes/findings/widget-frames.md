---
title: What a locked widget frame can and cannot do in real browsers
slug: widget-frames
source: 'spike and prototype on telemaque, 2026-12-31: Chromium (system build) and Firefox (Playwright 1538), scripts in ~/dev/spikes/widget-spike (frames.mjs, frames2.mjs, rtc.mjs, rtc2.mjs, hang.mjs); prototype on branch prototype/widgets'
---

# What a locked widget frame can and cannot do in real browsers

Measured for the spec `widgets`. "Locked" is `<iframe sandbox="allow-scripts" srcdoc>` with a CSP of `default-src 'none'` plus inline script and style.

- **Isolation holds.** The frame cannot read the parent's `localStorage` and has none of its own.
- **Microphone and screen are refused** in it, even with `allow="microphone *"`. A frame on a REAL origin of its own, with `allow="microphone; display-capture"`, gets them in Chromium. In Firefox the microphone worked; screen sharing was allowed but not provable headless (no screen).
- **One leak:** the frame can navigate ITSELF to an outside address. The CSP inside it does not stop that. A `frame-src` rule on the PARENT page does. Fetch, images, styles, nested frames, popups, forms and top navigation did not get out.
- **WebRTC** sends packets despite the CSP, and `webrtc 'block'`, in a meta tag or a header, did not stop Chromium. Deleting `RTCPeerConnection` before the widget's code runs did, including through nested frames.
- **Forms need `allow-forms`:** without it the submit event never fires. With `form-action 'none'` nothing is submitted, and the leak tests still pass.
- **An endless loop freezes the parent page** in Firefox, and in Chromium without process isolation for sandboxed frames. With isolation (desktop Chromium's default) the parent did not notice.
- **Frames below the visible area report a height of 0 and are then paused,** observers included. Measure again by timer, and ignore 0.
- **A reconnect rebuilds the frame** if it is keyed by message id, since wherever gives history messages new ids on each resync. Typed values were lost until the key was made stable.
- **A trusted app survives a session switch** only when its frame lives outside the chat list. over-my-shoulder needed no change to run this way.
