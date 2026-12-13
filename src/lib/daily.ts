import type { JSONContent } from "@tiptap/core";
import { dailyNoteId, type Note, type Template } from "./model";
import { store } from "./store";
import { freshNotes, pageScene } from "./canvasNote";
import { uniqueSlug } from "./links";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const pad = (n: number) => String(n).padStart(2, "0");

/** Local-time ISO date. `toISOString` would use UTC and flip days at night. */
export const isoDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const parseIsoDate = (iso: string): Date => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
};

export const addDays = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/**
 * Moment-style tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH mm.
 * Text in [brackets] is literal, e.g. "[Week of] MMM D".
 */
export function formatDate(d: Date, format: string): string {
  const tokens: Record<string, () => string> = {
    YYYY: () => String(d.getFullYear()),
    YY: () => String(d.getFullYear()).slice(-2),
    MMMM: () => MONTHS[d.getMonth()],
    MMM: () => MONTHS[d.getMonth()].slice(0, 3),
    MM: () => pad(d.getMonth() + 1),
    M: () => String(d.getMonth() + 1),
    DD: () => pad(d.getDate()),
    D: () => String(d.getDate()),
    dddd: () => DAYS[d.getDay()],
    ddd: () => DAYS[d.getDay()].slice(0, 3),
    HH: () => pad(d.getHours()),
    mm: () => pad(d.getMinutes()),
  };
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|mm/g, (match, literal) =>
    literal !== undefined ? literal : tokens[match]?.() ?? match,
  );
}

export type TemplateVars = { date: Date; title: string };

/**
 * Template variables: {{date}}, {{date:FORMAT}}, {{time}}, {{title}},
 * {{weekday}}, {{yesterday}}, {{tomorrow}}.
 */
export function renderVariables(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*(\w+)(?::([^}]*))?\s*\}\}/g, (match, name: string, format?: string) => {
    switch (name.toLowerCase()) {
      case "date":
        return formatDate(vars.date, format?.trim() || "YYYY-MM-DD");
      case "time":
        return formatDate(new Date(), format?.trim() || "HH:mm");
      case "title":
        return vars.title;
      case "weekday":
        return DAYS[vars.date.getDay()];
      case "yesterday":
        return formatDate(addDays(vars.date, -1), format?.trim() || "YYYY-MM-DD");
      case "tomorrow":
        return formatDate(addDays(vars.date, 1), format?.trim() || "YYYY-MM-DD");
      default:
        return match;
    }
  });
}

export function applyTemplate(doc: JSONContent, vars: TemplateVars): JSONContent {
  const walk = (node: JSONContent): JSONContent => {
    const next: JSONContent = { ...node };
    if (typeof node.text === "string") next.text = renderVariables(node.text, vars);
    if (node.content) next.content = node.content.map(walk);
    return next;
  };
  return walk(structuredClone(doc));
}

const p = (text?: string): JSONContent => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
const h = (level: number, text: string): JSONContent => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
const task = (text = ""): JSONContent => ({
  type: "taskItem",
  attrs: { checked: false },
  content: [text ? p(text) : p()],
});
const bullets = (...items: string[]): JSONContent => ({
  type: "bulletList",
  content: items.map((t) => ({ type: "listItem", content: [t ? p(t) : p()] })),
});

export const DEFAULT_DAILY_DOC: JSONContent = {
  type: "doc",
  content: [
    h(2, "Top 3 today"),
    { type: "taskList", content: [task(), task(), task()] },
    h(2, "Notes"),
    p(),
    h(2, "End of day"),
    bullets("Went well: ", "Learned: "),
  ],
};

export const STARTER_TEMPLATES: { name: string; doc: JSONContent }[] = [
  { name: "Daily note", doc: DEFAULT_DAILY_DOC },
  {
    name: "Meeting notes",
    doc: {
      type: "doc",
      content: [
        p("{{date:dddd, MMMM D}} · {{time}}"),
        h(2, "Attendees"),
        bullets(""),
        h(2, "Agenda"),
        bullets(""),
        h(2, "Decisions"),
        p(),
        h(2, "Action items"),
        { type: "taskList", content: [task()] },
      ],
    },
  },
  {
    name: "Book chapter",
    doc: {
      type: "doc",
      content: [
        h(1, "Chapter"),
        { type: "blockquote", content: [p("One sentence: what changes in this chapter?")] },
        p(),
        { type: "horizontalRule" },
        h(3, "Scene notes"),
        bullets(""),
      ],
    },
  },
  {
    name: "Weekly review",
    doc: {
      type: "doc",
      content: [
        p("Week of {{date:MMMM D, YYYY}}"),
        h(2, "Wins"),
        bullets(""),
        h(2, "What got in the way"),
        bullets(""),
        h(2, "Next week"),
        { type: "taskList", content: [task(), task()] },
      ],
    },
  },
];

export function dailyTitle(iso: string): string {
  return formatDate(parseIsoDate(iso), store.settings().daily.titleFormat || "YYYY-MM-DD");
}

/** Open (creating if needed) the daily note for a date. Returns its id. */
export function ensureDailyNote(iso: string): string {
  const id = dailyNoteId(iso);
  if (store.get<Note>(id)) return id;

  const settings = store.settings();
  const date = parseIsoDate(iso);
  const title = dailyTitle(iso);
  const template = settings.daily.templateId ? store.get<Template>(settings.daily.templateId) : undefined;
  const folderId = settings.daily.folderId && store.get(settings.daily.folderId) ? settings.daily.folderId : null;
  const now = Date.now();

  const note: Note = {
    id,
    kind: "note",
    type: "canvas",
    title,
    folderId,
    daily: iso,
    slug: uniqueSlug(iso, id),
    scene: pageScene(applyTemplate(template?.doc ?? DEFAULT_DAILY_DOC, { date, title }), settings.canvasBackground),
    createdAt: now,
    updatedAt: now,
  };
  // Pristine: an untouched daily note is replaced quietly if another device
  // created the same day (see reconcile).
  store.put(note, { pristine: true });
  freshNotes.add(id);
  return id;
}
