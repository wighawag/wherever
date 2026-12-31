---
title: Widgets an agent can show, pins to keep them, and a dock for trusted apps
slug: widgets
---

> Launch snapshot: records intent at creation, NOT maintained. Current truth: `docs/adr/` (decisions) + the code; remaining work: `work/tasks/ready/` tasks. (The technical-detail sections below are trimmed by `to-task` once the work is tasked.)

## Problem Statement

An agent in wherever can only answer with text and files. A chart, a form, a checklist or a small tool has to be described in words or built as a separate page. The user, often on a phone, answers a list of questions by typing. The agent can already extend itself (pi extensions and skills), but nothing it makes can appear in the web app.

The user also has small web apps of their own, such as over-my-shoulder (a voice partner that needs the microphone and camera). Using one means leaving wherever for another tab.

Letting agents change wherever's own interface would solve this, and is ruled out: that code would run with the user's login token, and one bad change could break the remote control while the user is away from the machine.

## Solution

Two things, kept strictly apart by who wrote them.

**Widgets** are HTML written by an agent, shown in the chat in a locked frame: no network, no login, no storage, no devices. A widget can keep state and can offer a value to the agent, which the user confirms before it is sent. The user can pin one to its session or to home.

**Trusted apps** are the user's own web apps, on addresses the user listed in the config. One opens in a floating dock that survives switching session, and may use the microphone, camera and screen after the browser asks.

A throwaway prototype answered the main questions (branch `prototype/widgets`). What it proved, and what it did not, is in `work/notes/findings/widget-frames.md`.

## User Stories

### Widgets in the chat

1. As a user, I want the agent to show an interactive widget in its reply, so that I see a chart or fill a form instead of reading and typing.
2. As a user, I want a widget to fit a phone 320 px wide with no sideways scrolling, and to open full screen, so that I can use it anywhere.
3. As a user, I want a widget to look like wherever without the agent having to style everything, so that it is readable.
4. As a user, I want to see a widget's source, so that I can check what it does.
5. As a user, I want to change a widget by asking, and see the new version keep what I had done in it, so that improving it is cheap.
6. As a user, I want what I typed to survive switching apps, a reconnect and a reload, so that a phone does not lose my work.
7. As a user, I want a widget's errors shown with a one-tap "Ask to fix", so that a broken one is easy to repair.
8. As an agent, I want a short, exact description of what a widget can and cannot do, so that my first version works.
9. As a user of a terminal pi connected to wherever, I want the same tool there, so that the session type does not matter.

### Answering the agent

10. As a user, I want to see exactly what a widget wants to send and confirm it, so that nothing is said in my name without me.
11. As a user, I want a confirmed value to arrive as my message, marked as coming from that widget, so that the transcript stays honest.
12. As a user of a read-only session, I want widgets to work but not send, so that observing stays observing.

### Pins

13. As a user, I want to pin a widget to its session, so that a checklist or a status stays reachable above that chat while I work.
14. As a user, I want a session pin to be a small button that opens the widget, so that it takes almost no room.
15. As a user, I want to pin a widget to home, so that a dashboard is there whichever session I am in.
16. As a user, I want home pins as one thin row of small live previews that open big when tapped, so that the start screen stays usable.
17. As a user, I want a pin to follow the newest version of its widget, so that I never look at an old one.
18. As a user, I want pins and saved state on the server, so that they are the same on my phone and my desktop.
19. As a user, I want a home pin to say when it was made and from where, with a button that asks its session for a fresh version, so that I know how old its numbers are.
20. As a user, I want a home pin to stay when its session is closed or deleted, without its refresh button if there is nobody left to ask, so that it goes only when I remove it.

### Trusted apps

21. As a user, I want to list the addresses of my own apps in the config, so that an agent can offer only those.
22. As a user, I want an app to open only when I tap, so that an agent cannot start my microphone.
23. As a user, I want the app in a floating panel I can minimise, that keeps running when I change session, so that a voice call is not cut.
24. As a user, I want closing the panel to ask first, so that I do not end a call by mistake.
25. As a user, I want over-my-shoulder to work this way unchanged, so that I can talk to it inside wherever.

### Safety and stability

26. As a user, I want a widget to be unable to read my token, the page or other sessions, so that a page built from untrusted text cannot take over wherever.
27. As a user, I want a widget to have no way to send data anywhere but to me, so that what I type in it stays here. (Holds in Firefox. In Chromium one way stays open to a widget written to steal, see "What the lock does not stop".)
28. As a user, I want to be able to open a session again after one of its widgets froze the page, so that a bad widget never locks me out.
29. As a user who never uses widgets, I want nothing to change, and a setting to turn them off, so that the feature costs nothing.
30. As a user, I want widgets not to run where wherever cannot lock them properly, so that there is no weaker mode.

### Autonomy notes

Neither flag is set: no open question blocks tasking. It sits in `proposed/` for the owner's review. The final check on a real phone (stories 6, 23 and 28) is a human step.

## Implementation Decisions

### The tool

`show_widget { name, html }` or `show_widget { name, app }`. `name` is short, shown as the title, and IS the identity: the same name in the same session is a new version of the same widget. The HTML travels in the tool call itself, as `say` and `attach_file` work, so it is in the transcript, needs no new storage to be shown, and works in a bridged terminal session. Size limit: 300 KB.

It is registered for server sessions and, as a twin, in `@wherever-dev/pi`, in lockstep like `say`. `widgets.enabled: false` removes it from both and shows old calls as ordinary tool calls. Default: on.

A sandboxed session (ADR 0031) may NOT offer a trusted app. It may show widgets only if its network is open: with no network, or only listed sites, a widget would be a way out in Chromium (see "What the lock does not stop"). Decided by the owner on 2026-12-31, who accepted that gap for ordinary sessions and for sandboxed ones with open internet, where the agent can already send out what it knows and the new exposure is what the user types in the widget. The server is never told a sandbox's network, so until a runner can say it (slice 5), no sandboxed session runs widgets (agreed by the owner with the card's mock, slice 2).

### The locked frame

All of these together. Each closes a hole that was seen or tested:

| Measure | Why |
| --- | --- |
| `sandbox="allow-scripts allow-forms"`, never `allow-same-origin` | An origin of its own: no token, no storage, no page. Without `allow-forms` an ordinary form's submit event never fires, and agents write forms. |
| A CSP inside the document: nothing but inline script and style, `data:` and `blob:` media, `form-action 'none'` | No network, and no real form submission. |
| `frame-src 'none'` as a HEADER on wherever's page (slice 6 adds the trusted apps) | Without it a widget leaks by navigating its own frame to an address holding the data. Not `blob:` or `data:`: a page there is a fresh one, with WebRTC back in it. |
| `RTCPeerConnection`, `WebTransport`, `fetch` and the like removed before the widget's code runs | CSP does not stop WebRTC in Chromium: `webrtc 'block'` had no effect. Firefox looks up a name before the CSP refuses the `fetch`. |
| No way to make an `iframe` (or `object`, `embed`, `frame`) or a `link` in a widget, by markup or by script | A nested `srcdoc` frame has WebRTC again. `<link rel=prerender>` sends a full request whatever the CSP says. |
| A watcher in the frame that takes any nested frame out again before its page loads | The row above is a list of known ways, and two reviews found three more. This one does not depend on the list. It does not cover `link`. |
| The widget's HTML is written into the frame by the script that locks it, as its last step | If the lock cannot be put in place, there is no widget. |
| Messages accepted only from the exact frame, of known types, with size limits | The parent trusts nothing it receives. |

#### What the lock does not stop

In Chromium, a frame that navigates itself makes the browser look up the NAME in the address, and open a connection, before the page's rule refuses the navigation. Nothing is requested, but the name itself can carry data to whoever answers for its domain, and a widget can repeat it (83 names in 2.5 seconds in a test). No header, attribute or script tried stops it, and `location` cannot be removed. In Firefox no such lookup was seen.

So a widget WRITTEN to steal can get out what is typed in it, in Chromium. One that is only careless cannot. The agent that wrote the widget usually has the network anyway. A session that was meant to have none gets no widgets, see "The tool".

The leak tests from the prototype become part of the suite and run in Chromium AND Firefox. They are the definition of "locked": a change to this table needs them to pass.

The page can be served by one wherever and connected to another. The rule that matters is the one on the page that was SERVED, so the server marks a page it sent with the header (in the same response, so a cached page has both or neither), and the web app renders widgets only when that mark is there AND the browser really refuses a frame, since a proxy can drop a header. Elsewhere (the VS Code view, a native shell, an older server) the card says to open the session in wherever. There is no weaker fallback.

### A widget that freezes

An endless loop in a widget freezes the whole page in Firefox, and in Chromium whenever frames share a process, which phones with little memory do. This cannot be prevented, so it must always be recoverable:

- While widgets run and the page is visible, the device records which ones. The record is on disk BEFORE the widget starts (IndexedDB: `localStorage` loses what was written in the last seconds before a kill). It is cleared when the page is hidden or left, or the widget is removed. A record still there at the next load, and no longer renewed (another tab may be alive), means the page died with them running: those widgets then show "This widget may have frozen the page" with a **Run** button, and do not start by themselves.
- Where nothing can be recorded, no widget starts by itself either.
- Only widgets near the visible area run, at most four at a time. Others show their title and start when scrolled to.
- Home previews obey the same record, so a bad pin cannot block the start screen.

### Identity, versions, state

History messages get new ids on every resync, so a frame keyed by message id is rebuilt on each reconnect and loses what was typed. The prototype did exactly that. Key a widget by session, name and occurrence.

In the chat, only the newest version of a name runs. Older ones collapse to one line that can be opened.

A widget sees `pi.state` (an object) and `pi.save()`, `pi.send(value)`, and dark theme variables and basic element styles. State belongs to (session, name), so a new version keeps it. It is kept on the server, at most 256 KB, last write wins, and is pushed to the user's other open devices. A widget running there gets it as an event it may ignore; it is never reloaded under the user's hands.

Fields the user typed but the widget did not save are a draft of the DEVICE: they survive a rebuild of the frame, and are not sent to the server.

### Sending

`pi.send` shows the value in a bar outside the frame, with Send and Discard. Send delivers an ordinary user message wrapped as `<widget-send widget="…">`, through the existing send path, so read-only rules, queueing and delivery confirmation apply. It counts as the human's message (ADR 0023), because the human read it and pressed Send. The wrapper is made by wherever, never by the widget. In the chat it renders as a small card, not as raw text.

Every send is confirmed. A "don't ask again for this widget" option was considered and is left out until there is experience with real use.

### Pins

Server state, in one file in the state dir, following the pattern of the starred sessions (atomic write, unreadable is never treated as empty): `{scope: "session" | "home", sessionFile, name, html, at}`. The HTML is copied, so a home pin outlives its session. A widget has at most one pin. Changes are pushed to every open dashboard.

- **Session pin:** a button above the chat; the widget opens under it, up to 45% of the height. The chat then shows "pinned above" in its place, so one widget never runs twice. It goes when the session is deleted.
- **Home pin:** a tile about 110 px wide with a scaled live preview that takes no input, in one row that scrolls sideways. A tap opens it over the page with refresh, unpin and close. The row is absent when empty.
- **Refresh, and a send from home,** open the session that made the widget and send there once its agent is ready. If that session is gone, both are absent.

A pinned widget still has no network, so it is a snapshot with a date. Scheduled refresh can come later through the assistant's jobs.

### Trusted apps

`widgets.apps` in the config: a list of `{name, origin}`, https or localhost. Agents may offer only these. The app runs in its own origin, so it cannot read wherever's page or storage. Its frame gets `microphone; camera; display-capture; autoplay; screen-wake-lock` and the browser still asks the user.

An address on wherever's own origin is refused, since that would hand it the token. An app's link may carry a secret of its own, so the card shows the name and origin, never the whole link.

The dock is mounted beside the page's routes, not inside the chat, and holds one app. Opening another asks first. On a phone it covers the lower 70% of the screen, and minimised it is a pill that must not cover the composer's buttons.

### Suggested slices

1. The locked frame, the page rule, the mark, the record of running widgets, and the leak and freeze tests. No tool yet. This is the slice that must be right.
2. The tool in server sessions, the chat card (with only widgets near the visible area running, at most four), stable identity, drafts, errors.
3. State on the server; sending with confirmation.
4. Pins.
5. The terminal twin.
6. Trusted apps and the dock. Independent of 2 to 5.

Each slice goes out turned off until slice 3 is done.

## Testing Decisions

- **Leaks:** a real browser, a listener that must get nothing, and a control showing the same attack succeeds without the protection. Fetch, images, styles, nested frames, popups, form submission, top navigation, self navigation, WebRTC (direct, through nested frames and through every way to make one), links, in Chromium and Firefox. Also the names the browser looks up, against the list of known ones.
- **Freeze:** a widget that loops at once and one that loops after a tap. Kill the page, open the session again, and it must be usable.
- **Losing work:** fill a form, go offline and back, reload. The values and a pending send bar are still there.
- **Real use at 320, 390 and 1200 px with touch:** height is right for widgets below the fold (browsers pause those and first report 0), no sideways scrolling, every control reachable.
- **Pins:** two clients see the same pins and state; a deleted session; an unreadable file does not wipe pins.
- **Dock:** a stand-in app keeps its microphone stream while the session changes and the panel is minimised.
- **Off:** with `widgets.enabled: false` the existing suites pass unchanged and the page has no new header.

## Out of Scope

- Agents changing wherever's own interface, or plugins that run in its page.
- Widgets with network access. If one needs live data, the agent fetches it.
- Live collaboration in one widget, presence, and guests (`work/notes/ideas/shared-sessions-with-guests.md`).
- pi's extension dialogs and status lines in the web app, and an agent asking for a reload. Both are worth their own spec.
- Scheduled refresh of pins, sharing or exporting widgets.
- Changes to over-my-shoulder.

## Further Notes

Not proven by the prototype: anything saved on the server, the freeze recovery (since proven in slice 1), Safari, and the dock with a real voice call on a phone beyond one short session, where voice and camera worked.
