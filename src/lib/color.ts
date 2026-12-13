/**
 * Canvas background colours.
 *
 * Excalidraw renders dark mode by putting a CSS filter on the canvas:
 * `invert(93%) hue-rotate(180deg)`. Everything on the canvas, background
 * included, is shown through that filter. So in dark mode, to *show* a
 * colour you picked, the canvas has to be given the colour that the filter
 * turns into it. Both steps are linear maps in sRGB, so we can invert them.
 *
 * A note stores one background. Picked in light mode it is shown as is, and
 * dark mode shows the filtered (dark-adapted) version; picked in dark mode
 * it is the other way round. The text colour always follows what is
 * actually on screen.
 */

export type RGB = [number, number, number]; // 0..1

export function parseHex(hex: string): RGB | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
}

export const toHex = (rgb: RGB): string =>
  "#" + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");

// hue-rotate(180deg), from the Filter Effects spec (cos = -1, sin = 0).
const HUE180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
];
const INVERT = 0.93; // invert(93%): v -> 0.93 + (1 - 2 * 0.93) * v

const mul = (m: number[][], v: RGB): RGB => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as RGB;

function inverse3(m: number[][]): number[][] {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}
const HUE180_INV = inverse3(HUE180);
const clamp01 = (rgb: RGB): RGB => rgb.map((v) => Math.min(1, Math.max(0, v))) as RGB;

/** What a stored canvas colour looks like on screen in dark mode. */
export function darkDisplay(stored: string): string {
  const c = parseHex(stored);
  if (!c) return stored;
  const inverted = c.map((v) => INVERT + (1 - 2 * INVERT) * v) as RGB;
  return toHex(clamp01(mul(HUE180, inverted)));
}

/** The colour to store so that dark mode shows `wanted` (as closely as possible). */
export function darkSource(wanted: string): string {
  const d = parseHex(wanted);
  if (!d) return wanted;
  const inverted = mul(HUE180_INV, d);
  return toHex(clamp01(inverted.map((v) => (v - INVERT) / (1 - 2 * INVERT)) as RGB));
}

/** On-screen colour of a stored background in the given theme. */
export const displayedBackground = (stored: string, theme: "light" | "dark") => (theme === "dark" ? darkDisplay(stored) : stored);

/** Stored colour that shows `wanted` in the given theme. */
export const storedBackground = (wanted: string, theme: "light" | "dark") => (theme === "dark" ? darkSource(wanted) : wanted);

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const c = parseHex(hex);
  if (!c) return 1;
  const lin = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** Dark ink on light backgrounds, light ink on dark ones. */
export const prefersDarkText = (displayed: string) => luminance(displayed) > 0.18;

/**
 * Background tones. Each is stored as its light-theme colour; in dark theme
 * Excalidraw's inversion turns it into the matching dark tint (warm stays
 * warm, sage stays green), so a note's background always fits the theme
 * you're in. The first one is the plain default page.
 */
export const BACKGROUND_PRESETS: { name: string; color: string }[] = [
  { name: "Default", color: "#ffffff" },
  { name: "Warm", color: "#fbf7ee" },
  { name: "Sepia", color: "#f4ead5" },
  { name: "Sage", color: "#e9f1e6" },
  { name: "Mint", color: "#e3f3ee" },
  { name: "Sky", color: "#e7eff9" },
  { name: "Lavender", color: "#efeaf8" },
  { name: "Rose", color: "#f9eaee" },
  { name: "Stone", color: "#ecebe7" },
  { name: "Slate", color: "#e4e8ee" },
];
