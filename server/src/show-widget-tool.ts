import { Type } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

export const MAX_WIDGET_BYTES = 300 * 1024;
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

/**
 * The `show_widget` tool of a SERVER session (work/specs/proposed/widgets.md),
 * registered only while `widgets.enabled` is true. Like `say` it only checks its
 * arguments: the web app finds the HTML in the tool CALL and runs it in a locked
 * frame. `name` is the widget's identity, so the same name again is a new version.
 *
 * KEEP IN LOCKSTEP with the terminal's twin, extension/src/show-widget-twin.ts.
 */
export function createShowWidgetTool(): ToolDefinition {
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
    // A refusal is THROWN: that is what makes pi mark the call as failed.
    async execute(_toolCallId: string, params: unknown) {
      const p = params as { name?: unknown; html?: unknown };
      const name = typeof p.name === 'string' ? p.name.trim() : '';
      const html = typeof p.html === 'string' ? p.html : '';
      if (!name) throw new Error('show_widget: give the widget a name.');
      if (name.length > MAX_NAME) throw new Error(`show_widget: the name is over ${MAX_NAME} characters.`);
      if (!html.trim()) throw new Error('show_widget: html is empty.');
      const bytes = Buffer.byteLength(html);
      if (bytes > MAX_WIDGET_BYTES) throw new Error(`show_widget: html is ${bytes} bytes, over the limit of ${MAX_WIDGET_BYTES}.`);
      const notes = WILL_NOT_WORK.filter(([pattern]) => pattern.test(html)).map(([, note]) => `- ${note}`);
      const text = `The widget "${name}" is in the chat.`;
      return {
        content: [
          { type: 'text' as const, text: notes.length ? `${text} Parts of it will probably not work, since a widget is locked:\n${notes.join('\n')}` : text },
        ],
        details: undefined,
      };
    },
  } as unknown as ToolDefinition;
}
