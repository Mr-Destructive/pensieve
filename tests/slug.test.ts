import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORDS,
  SLUG_MAX,
  SLUG_MIN,
  cryptoRandomInt,
  isReservedSlug,
  randomSlug,
  validateSlug,
} from "../src/lib/slug";

describe("slug validation", () => {
  it("accepts readable slugs", () => {
    for (const slug of ["my-notes", "a-b-c", "sheet2", "2024-plan", "x".repeat(SLUG_MIN)]) {
      expect(validateSlug(slug)).toEqual({ ok: true });
    }
  });

  it("normalises case and surrounding whitespace", () => {
    expect(validateSlug("  My-Notes  ")).toEqual({ ok: true });
  });

  it("rejects reserved words, which would otherwise masquerade as app routes", () => {
    expect(validateSlug("api")).toEqual({ ok: false, problem: "reserved" });
    expect(validateSlug("login")).toEqual({ ok: false, problem: "reserved" });
    expect(validateSlug("API")).toEqual({ ok: false, problem: "reserved" });
    expect(isReservedSlug("Docs")).toBe(true);
  });

  it("rejects shapes that break URLs or read as typosquatting", () => {
    expect(validateSlug("")).toEqual({ ok: false, problem: "empty" });
    expect(validateSlug("ab")).toEqual({ ok: false, problem: "too-short" });
    expect(validateSlug("a".repeat(SLUG_MAX + 1))).toEqual({ ok: false, problem: "too-long" });
    expect(validateSlug("has space")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("has_underscore")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("../etc/passwd")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("-leading")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("trailing-")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("double--hyphen")).toEqual({ ok: false, problem: "bad-characters" });
    expect(validateSlug("unicode-café")).toEqual({ ok: false, problem: "bad-characters" });
  });
});

describe("slug generation", () => {
  it("produces the memorable word-word-XXXX fallback", () => {
    let n = 0;
    const randomInt = (max: number) => {
      // Deterministic, and deliberately exercises the padding path.
      const values = [3, 11, 0, 42];
      return values[n++ % values.length] % max;
    };
    const slug = randomSlug(DEFAULT_WORDS, randomInt);
    expect(slug).toMatch(/^[a-z]+-[a-z]+-[a-z0-9]{4}$/);
    expect(validateSlug(slug)).toEqual({ ok: true });
  });

  it("stays inside the length limit", () => {
    for (let i = 0; i < 50; i++) {
      const slug = randomSlug(DEFAULT_WORDS, (max) => cryptoRandomInt(max));
      expect(slug.length).toBeLessThanOrEqual(SLUG_MAX);
      expect(validateSlug(slug)).toEqual({ ok: true });
    }
  });

  it("is uniform enough to resist trivial collisions", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 400; i++) {
      const slug = randomSlug(DEFAULT_WORDS, (max) => cryptoRandomInt(max));
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    // With 68 words and a 4-char suffix the space is huge; 400 draws should
    // essentially never repeat. A biased modulo would show repeats here.
    const repeats = [...counts.values()].filter((c) => c > 1).length;
    expect(repeats).toBe(0);
  });
});
