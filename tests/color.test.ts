import { describe, expect, it } from "vitest";
import { darkDisplay, darkSource, luminance, parseHex, prefersDarkText } from "../src/lib/color";

const close = (a: string, b: string, tol = 3) => {
  const x = parseHex(a)!, y = parseHex(b)!;
  return x.every((v, i) => Math.abs(v - y[i]) * 255 <= tol);
};

describe("canvas background colours", () => {
  it("models Excalidraw's dark mode: white paper shows as near-black", () => {
    expect(luminance(darkDisplay("#ffffff"))).toBeLessThan(0.02);
    expect(prefersDarkText(darkDisplay("#ffffff"))).toBe(false);
  });

  it("finds the colour to store so dark mode shows exactly what you picked", () => {
    for (const wanted of ["#1d2533", "#203040", "#2a2420", "#121212", "#304a3a"]) {
      expect(close(darkDisplay(darkSource(wanted)), wanted), wanted).toBe(true);
    }
  });

  it("picks readable text for the background on screen", () => {
    expect(prefersDarkText("#f3e9d2")).toBe(true);
    expect(prefersDarkText("#1d1f24")).toBe(false);
  });

  it("parses short and long hex", () => {
    expect(parseHex("#fff")).toEqual([1, 1, 1]);
    expect(parseHex("102030")).toEqual([16 / 255, 32 / 255, 48 / 255]);
    expect(parseHex("nope")).toBeNull();
  });
});
