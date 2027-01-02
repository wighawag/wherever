/**
 * The terminal TWIN of the server's `show_widget` tool (server/src/show-widget-tool.ts,
 * work/specs/proposed/widgets.md).
 *
 * The widget itself needs nothing from here: the web app finds the HTML in the tool
 * CALL, in the events of a bridged session or in its transcript, as with `say`.
 * What is different in a terminal is WHETHER the tool is there. Widgets are a
 * setting of the SERVER, off by default, so like the `assistant_*` twins (ADR 0016)
 * it is registered inactive and made active only once the server said yes
 * (`widgets_info`, asked after each register). A server that has widgets off, an
 * older one, a sandboxed session or no server at all leave the terminal's tools and
 * prompt as they are.
 *
 * The setting can change meanwhile, so each call asks again. Without an answer the
 * call still succeeds: it is in the transcript, and is shown when the session is
 * opened in wherever.
 *
 * The text, the limits and the checks are a COPY of the server's: this package is
 * published on its own. `server/test/show-widget-tool.test.ts` runs both and fails
 * on a difference.
 */

import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BridgeRequestResult } from "./bridge-requests.js";

export const SHOW_WIDGET = "show_widget";
const MAX_WIDGET_BYTES = 300 * 1024;
const MAX_NAME = 80;

/** Things agents write by habit that the lock takes out or the CSP refuses. */
export const WILL_NOT_WORK: Array<[RegExp, string]> = [
  [/<script\b[^>]*\ssrc\s*=/i, '<script src> does not load: put the code in the page.'],
  [/<link[\s/>]/i, '<link> is removed: use <style>.'],
  [/<(?:iframe|object|embed)[\s/>]/i, '<iframe>, <object> and <embed> are removed.'],
  [/<img\b[^>]*\ssrc\s*=\s*["']?(?:https?:)?\/\//i, 'images from an address do not load: use inline SVG or a data: URL.'],
  [/\bfetch\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource|Worker)\b/, 'there is no fetch, XMLHttpRequest, WebSocket or Worker: put the data in the page.'],
  [/\bdocument\s*\.\s*write/, 'document.write is not available: use innerHTML or createElement.'],
  [/(?<![\w$.]|function )(?:window\.)?(?:alert|confirm|prompt)\s*\(/, 'alert, confirm and prompt do nothing: show it in the page.'],
  [/<a\b[^>]*\shref\s*=\s*["']?https?:/i, 'links to other pages do not open.'],
  [/\shref\s*=\s*["']?\s*javascript:(?!\s*(?:void\b|;|["']))/i, 'javascript: links do not run: use a button with a click handler.'],
  [/\b(?:localStorage|sessionStorage|indexedDB)\b/, 'there is no storage: use pi.state and pi.save().'],
];

type Request = (op: string, args?: unknown) => Promise<BridgeRequestResult>;

export class ShowWidgetTwin {
  /** What the server said last; undefined while nobody has. */
  #on: boolean | undefined;

  constructor(
    private readonly request: Request,
    /** Put the tool in the session's active tools, or take it out. */
    private readonly setActive: (on: boolean) => void,
  ) {}

  /** After each register. An older server answers with an error, or not at all. */
  async connected(): Promise<void> {
    const res = await this.request("widgets_info");
    if (res.ok || res.reason !== "disconnected") this.#set(res);
  }

  /** There is no server to ask: a tool that pi gave back to a resumed session goes. */
  unreachable(): void {
    if (this.#on !== undefined) return;
    this.#on = false;
    this.sync();
  }

  /**
   * pi gives a resumed session, and one that moved in its tree, the tools it had
   * there, whatever this server says. Until the server has answered or cannot be
   * reached the tool is left as it is: taking one out makes pi forget the tools of MCP servers
   * that are still connecting.
   */
  sync(): void {
    if (this.#on !== undefined) this.setActive(this.#on);
  }

  #set(res: BridgeRequestResult): void {
    this.#on = res.ok && (res.result as { enabled?: unknown } | null)?.enabled === true;
    this.sync();
  }

  tool(): ToolDefinition {
    return {
      name: 'show_widget',
      label: 'Widget',
      // One at a time: the web app pairs a result with the oldest open call of the
      // same tool, so two at once could swap their results.
      executionMode: 'sequential',
      description:
        'Show the user an interactive HTML widget in the chat of the wherever web app: a chart, a form, a checklist, a small tool. ' +
        'Give the whole page in `html`, with its CSS and JavaScript inline. ' +
        'It runs in a locked frame: no network (no fetch, no CDN scripts, no remote images or fonts), no iframe or link elements, no document.write, no storage, no popups, no links to other pages, no alert, confirm or prompt. ' +
        'Draw with SVG or canvas; images only as data: URLs. ' +
        'It restarts when the user scrolls far away or reloads, so keep what matters: `pi.state` is an object that holds what was last saved ({} at first) and `pi.save()` saves it, up to 256 KB of JSON. Draw the page from pi.state at the start, and save after each change. ' +
        'The next version and the user\'s other devices get it too; when another device saves, pi.state is updated and the window gets a "pi-state" event: draw again. ' +
        'Form fields with an id or a name keep what the user typed without any code. ' +
        '`pi.send(value)` offers a text or a plain object, at most 8000 characters, to the user, who reads it and presses Send or Discard; if sent, it reaches you as their message in <widget-send widget="name">. Call it from a button. You see nothing else of what they do in the widget. ' +
        'It is often read on a phone 320 px wide: make it fluid, with nothing wider than the screen and touch targets of 44 px. ' +
        'The page is dark and basic elements are styled; use the CSS variables --bg --surface --border --text --muted --accent --good --warn --bad, and class "main" for the main button. ' +
        'To change a widget, call show_widget again with the same `name` and the whole new page.',
      promptSnippet: 'Show an interactive HTML widget (chart, form, checklist, small tool) in the chat',
      promptGuidelines: [
        'Use show_widget when the user asks for something visual or interactive, or when a chart or a form is clearly better than text. Keep plain answers as text.',
      ],
      parameters: Type.Object({
        name: Type.String({
          description: `A short name, at most ${MAX_NAME} characters, shown as the title. The same name in this session replaces that widget with a new version.`,
        }),
        html: Type.String({ description: 'The whole page, at most 300 KB.' }),
      }),
      defaultActive: false,
      // A refusal is THROWN: that is what makes pi mark the call as failed.
      execute: async (_toolCallId: string, params: unknown) => {
        const p = params as { name?: unknown; html?: unknown };
        const name = typeof p.name === 'string' ? p.name.trim() : '';
        const html = typeof p.html === 'string' ? p.html : '';
        if (!name) throw new Error('show_widget: give the widget a name.');
        if (name.length > MAX_NAME) throw new Error(`show_widget: the name is over ${MAX_NAME} characters.`);
        if (!html.trim()) throw new Error('show_widget: html is empty.');
        const bytes = Buffer.byteLength(html);
        if (bytes > MAX_WIDGET_BYTES) throw new Error(`show_widget: html is ${bytes} bytes, over the limit of ${MAX_WIDGET_BYTES}.`);
        const notes = WILL_NOT_WORK.filter(([pattern]) => pattern.test(html)).map(([, note]) => `- ${note}`);
        const answer = await this.request("widgets_info");
        if (answer.ok || answer.reason === "server") this.#set(answer);
        if (!this.#on) {
          const why = answer.ok ? "widgets are turned off on the wherever server" : answer.error;
          throw new Error(`show_widget: the user cannot see a widget: ${why}. Answer in text.`);
        }
        const text =
          `The widget "${name}" is in the chat of this session in the wherever web app; the terminal shows only the call.` +
          (answer.ok ? "" : " wherever does not answer now, so the user sees it there once it does.");
        return {
          content: [
            { type: "text" as const, text: notes.length ? `${text} Parts of it will probably not work, since a widget is locked:\n${notes.join("\n")}` : text },
          ],
          details: undefined,
        };
      },
    } as unknown as ToolDefinition;
  }
}
