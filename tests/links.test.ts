import { describe, expect, it } from "vitest";
import { autoSlug, slugPatch, slugify, uniqueSlug, validateSlug } from "../src/lib/links";
import type { Note } from "../src/lib/model";

const note = (patch: Partial<Note>): Note => ({ id: "n1", kind: "note", type: "canvas", title: "", folderId: null, createdAt: 1, updatedAt: 1, ...patch });

describe("readable links", () => {
  it("turns titles into clean slugs", () => {
    expect(slugify("Chapter One: The Beginning!")).toBe("chapter-one-the-beginning");
    expect(slugify("  Café crème — notes ")).toBe("cafe-creme-notes");
    expect(slugify("Don't panic")).toBe("dont-panic");
    expect(slugify("!!!")).toBe("");
    expect(slugify("a".repeat(100))).toHaveLength(60);
  });

  it("keeps links unique across notes", () => {
    const others = [note({ id: "a", slug: "plan" }), note({ id: "b", slug: "plan-2" })];
    expect(uniqueSlug("plan", "c", others)).toBe("plan-3");
    expect(uniqueSlug("plan", "a", others)).toBe("plan");
    expect(uniqueSlug("ideas", "c", others)).toBe("ideas");
  });

  it("validates hand-typed links", () => {
    const others = [note({ id: "a", slug: "taken" })];
    expect(validateSlug("my-book", "n1", others)).toBeNull();
    expect(validateSlug("taken", "n1", others)).toBe("taken");
    expect(validateSlug("Has Spaces", "n1", others)).toBe("characters");
    expect(validateSlug("", "n1", others)).toBe("empty");
  });

  it("follows the title until set by hand; daily notes use their date", () => {
    expect(autoSlug(note({ title: "Weekly plan" }), [])).toBe("weekly-plan");
    expect(autoSlug(note({ title: "Renamed", slug: "mine", slugCustom: true }), [])).toBe("mine");
    expect(autoSlug(note({ title: "Saturday, December 12, 2026", daily: "2026-12-12" }), [])).toBe("2026-12-12");
    expect(autoSlug(note({ title: "" }), [])).toBeUndefined();
  });

  it("keeps old links as aliases, but not every keystroke of a title", () => {
    const settled = note({ slug: "old-name", updatedAt: Date.now() - 60_000 });
    expect(slugPatch(settled, "new-name", false)).toEqual({ slug: "new-name", slugCustom: undefined, slugAliases: ["old-name"] });
    const typing = note({ slug: "chap", updatedAt: Date.now() });
    expect(slugPatch(typing, "chapt", false).slugAliases).toBeUndefined();
    // Setting a link by hand always keeps the previous one working.
    expect(slugPatch(typing, "my-book", true)).toEqual({ slug: "my-book", slugCustom: true, slugAliases: ["chap"] });
  });
});
