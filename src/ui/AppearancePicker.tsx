import { useEffect, useState } from "react";
import { BACKGROUND_PRESETS, displayedBackground, parseHex, storedBackground } from "../lib/color";
import type { Settings } from "../lib/model";
import { store } from "../lib/store";
import { useTheme } from "../lib/theme";
import { updateSettings } from "./actions";
import { toast } from "./dialogs";
import { Icon } from "./icons";

/**
 * Background colour controls. Works on the *stored* canvas colour (see
 * lib/color):
 * - tones follow the theme: light paper in Light, the matching dark tint in
 *   Dark -- the swatches show them as they'll look right now;
 * - a custom colour (picker or hex) is exactly what you see in the current
 *   theme, and adapts the same way when you switch.
 */
export function BackgroundControls({ stored, onStored }: { stored: string; onStored: (stored: string) => void }) {
  const theme = useTheme();
  const shown = displayedBackground(stored, theme);
  const [hex, setHex] = useState(shown);
  const [editing, setEditing] = useState(false);
  // Don't rewrite the field under the user's fingers.
  useEffect(() => {
    if (!editing) setHex(shown);
  }, [shown, editing]);
  const custom = (displayed: string) => onStored(storedBackground(displayed, theme));
  const isPreset = BACKGROUND_PRESETS.some((p) => p.color.toLowerCase() === stored.toLowerCase());
  return (
    <div className="bg-controls">
      <div className="swatches" role="radiogroup" aria-label="Background tones">
        {BACKGROUND_PRESETS.map((p) => {
          const active = p.color.toLowerCase() === stored.toLowerCase();
          return (
            <button
              key={p.name}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={p.name}
              className={`swatch ${active ? "is-active" : ""}`}
              style={{ background: displayedBackground(p.color, theme) }}
              title={`${p.name} — follows Light/Dark`}
              onClick={() => onStored(p.color)}
            />
          );
        })}
      </div>
      <div className="bg-custom">
        <label className={`color-well ${!isPreset ? "is-active" : ""}`} title="Any colour">
          <input type="color" value={parseHex(shown) ? shown : "#ffffff"} onChange={(e) => custom(e.target.value)} aria-label="Pick any colour" />
          <span style={{ background: shown }} />
        </label>
        <input
          className="input hex-input"
          value={hex}
          spellCheck={false}
          aria-label="Hex colour"
          placeholder="#rrggbb"
          onFocus={() => setEditing(true)}
          onChange={(e) => {
            setHex(e.target.value);
            // Apply complete 6-digit colours as you type; "#abc" waits for blur,
            // since it's also the first half of "#abcdef".
            const v = e.target.value.trim().replace(/^#?/, "#");
            if (/^#[0-9a-f]{6}$/i.test(v)) custom(v.toLowerCase());
          }}
          onBlur={(e) => {
            setEditing(false);
            const v = e.target.value.trim().replace(/^#?/, "#");
            if (/^#[0-9a-f]{3}$/i.test(v)) custom(v.replace(/[0-9a-f]/gi, (c) => c + c).toLowerCase());
          }}
        />
      </div>
      <p className="bg-hint">Tones follow the {theme === "dark" ? "dark" : "light"} theme. A custom colour is shown exactly in this theme and adapts in the other.</p>
    </div>
  );
}

export function ThemeSwitch() {
  const pref = store.settings().theme;
  const options: { id: Settings["theme"]; label: string }[] = [
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
    { id: "system", label: "System" },
  ];
  return (
    <div className="segmented segmented-3" role="radiogroup" aria-label="Theme">
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={pref === o.id} className={pref === o.id ? "is-active" : ""} onClick={() => updateSettings({ theme: o.id })}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Popover for a note: theme + this canvas's background. */
export function AppearancePicker({
  anchor,
  stored,
  onStored,
  onClose,
}: {
  anchor: DOMRect;
  stored: string;
  onStored: (stored: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const width = 288;
  const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
  return (
    <div className="menu-scrim" onMouseDown={onClose}>
      <div className="popover" style={{ left, top: anchor.bottom + 6, width }} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Appearance">
        <div className="popover-section">
          <span className="popover-label">Theme</span>
          <ThemeSwitch />
        </div>
        <div className="popover-section">
          <span className="popover-label">Canvas background</span>
          <BackgroundControls stored={stored} onStored={onStored} />
        </div>
        <div className="popover-foot">
          <button type="button" className="link-btn" onClick={() => onStored("#ffffff")}>
            Reset
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              updateSettings({ canvasBackground: stored });
              toast("New notes will use this background");
            }}
          >
            <Icon name="check" size={12} /> Use for new notes
          </button>
        </div>
      </div>
    </div>
  );
}
