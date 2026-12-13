import { describe, expect, it } from "vitest";
import { applyTemplate, formatDate, renderVariables } from "../src/lib/daily";
import { docToMarkdown, fuzzyScore, outgoingLinks, searchNotes } from "../src/lib/text";
import { markdownToDoc } from "../src/lib/backup";
import type { Note } from "../src/lib/model";

const day = new Date(2026, 11, 12, 9, 5); // Saturday, Dec 12 2026

describe("dates and templates", () => {
  it("formats moment-style tokens with literals", () => {
    expect(formatDate(day, "dddd, MMMM D, YYYY")).toBe("Saturday, December 12, 2026");
    expect(formatDate(day, "YYYY-MM-DD")).toBe("2026-12-12");
    expect(formatDate(day, "[Week of] MMM D")).toBe("Week of Dec 12");
    expect(formatDate(day, "ddd DD/MM/YY HH:mm")).toBe("Sat 12/12/26 09:05");
  });

  it("fills template variables", () => {
    expect(renderVariables("{{date}} · {{weekday}} · {{title}}", { date: day, title: "Plan" })).toBe("2026-12-12 · Saturday · Plan");
    expect(renderVariables("{{yesterday}} → {{tomorrow:MMM D}}", { date: day, title: "" })).toBe("2026-12-11 → Dec 13");
    expect(renderVariables("{{unknown}}", { date: day, title: "" })).toBe("{{unknown}}");
  });

  it("applies a template without mutating it", () => {
    const tpl = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Day: {{date:D MMM}}" }] }] };
    const out = applyTemplate(tpl, { date: day, title: "" });
    expect(out.content![0].content![0].text).toBe("Day: 12 Dec");
    expect(tpl.content[0].content[0].text).toBe("Day: {{date:D MMM}}");
  });
});

const n = (id: string, title: string, doc: Note["doc"]): Note => ({ id, kind: "note", type: "doc", title, folderId: null, doc, createdAt: 1, updatedAt: 1 });

describe("markdown and search", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plan" }] },
      { type: "paragraph", content: [{ type: "text", text: "See " }, { type: "wikiLink", attrs: { id: "b", label: "old" } }, { type: "text", text: "now", marks: [{ type: "bold" }] }] },
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "done" }] }] }] },
      { type: "drawing", attrs: { scene: { elements: [] } } },
    ],
  };

  it("exports Obsidian-flavoured markdown", () => {
    const md = docToMarkdown(doc, { titleOf: (id) => (id === "b" ? "Book notes" : ""), drawingPath: () => "attachments/d1.excalidraw" });
    expect(md).toBe("## Plan\n\nSee [[Book notes]]**now**\n\n- [x] done\n\n![[attachments/d1.excalidraw]]\n");
  });

  it("finds outgoing links and ranks title matches first", () => {
    const a = n("a", "Garden plan", doc);
    const b = n("b", "Book notes", { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a plan for chapters" }] }] });
    expect([...outgoingLinks(a)]).toEqual(["b"]);
    expect(searchNotes([b, a], "plan").map((h) => h.note.id)).toEqual(["a", "b"]);
    expect(fuzzyScore("Garden plan", "gpl")).toBeGreaterThan(0);
    expect(fuzzyScore("Garden plan", "xyz")).toBe(-1);
  });

  it("imports markdown headings, tasks and lists", () => {
    const out = markdownToDoc("---\nid: x\n---\n# Title\n- [ ] one\n- [x] two\n- bullet\ntext");
    expect(out.content!.map((c) => c.type)).toEqual(["heading", "taskList", "bulletList", "paragraph"]);
    expect(out.content![1].content).toHaveLength(2);
  });
});
