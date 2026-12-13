import { useEffect, useSyncExternalStore } from "react";
import { store, useVaultVersion } from "./store";

const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function useSystemDark(): boolean {
  return useSyncExternalStore(
    (l) => {
      media?.addEventListener("change", l);
      return () => media?.removeEventListener("change", l);
    },
    () => media?.matches ?? false,
  );
}

/** Resolved theme, applied to <html data-theme>. */
export function useTheme(): "light" | "dark" {
  useVaultVersion();
  const systemDark = useSystemDark();
  const settings = store.settings();
  const pref = settings.theme;
  const theme = pref === "system" ? (systemDark ? "dark" : "light") : pref;
  const font = settings.writingFont ?? "serif";
  const size = settings.textSize ?? "medium";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#18181b" : "#f7f7f9");
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.font = font;
    document.documentElement.dataset.textSize = size;
  }, [font, size]);
  return theme;
}

export const isDarkNow = () => document.documentElement.dataset.theme === "dark";
