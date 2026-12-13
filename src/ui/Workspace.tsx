import { useEffect, useState } from "react";
import { routeNoteId, useRoute } from "../lib/router";
import { useVaultVersion } from "../lib/store";
import { maybeAutoSnapshot } from "../lib/backup";
import { useTheme } from "../lib/theme";
import { setFocusMode, setZenWhileWriting, toggleFocusMode, useFocusMode, useZen } from "../lib/focus";
import { store } from "../lib/store";
import { createNote, openToday } from "./actions";
import { CommandPalette } from "./CommandPalette";
import { DialogHost } from "./dialogs";
import { Home } from "./Home";
import { MenuHost } from "./menu";
import { NoteView, TemplateView } from "./NoteView";
import { SettingsView } from "./Settings";
import { Sidebar } from "./Sidebar";

const MOBILE = "(max-width: 860px)";

export function Workspace() {
  useTheme();
  const route = useRoute();
  useVaultVersion(); // a synced note can change which note a slug points at
  const noteId = routeNoteId(route);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE).matches);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("drawkey:sidebar") === "hidden");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const focus = useFocusMode();
  const zen = useZen();
  const zenSetting = store.settings().zenWriting !== false;
  useEffect(() => setZenWhileWriting(zenSetting), [zenSetting]);

  useEffect(() => {
    const mq = window.matchMedia(MOBILE);
    const on = () => setIsMobile(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // Close the drawer when the route actually changes (picked a note on
  // mobile). Keyed by value: `route` is a fresh object on every render, and
  // background sync re-renders often enough to slam the drawer shut.
  const routeKey = JSON.stringify(route);
  useEffect(() => setDrawerOpen(false), [routeKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "k" || (key === "p" && !e.shiftKey && !e.altKey && e.metaKey)) {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (key === "d" && e.shiftKey) {
        e.preventDefault();
        openToday();
      } else if (key === "n" && e.altKey) {
        e.preventDefault();
        createNote();
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        toggleFocusMode();
      } else if (key === "\\") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    void maybeAutoSnapshot();
    const t = window.setInterval(() => void maybeAutoSnapshot(), 10 * 60_000);
    return () => window.clearInterval(t);
  }, []);

  const toggleSidebar = () => {
    if (isMobile) return setDrawerOpen((o) => !o);
    setCollapsed((c) => {
      localStorage.setItem("drawkey:sidebar", c ? "shown" : "hidden");
      return !c;
    });
  };

  const sidebarHidden = isMobile ? !drawerOpen : collapsed || zen;
  const showSidebar = () => {
    if (focus) return setFocusMode(false);
    if (isMobile) return setDrawerOpen(true);
    toggleSidebar();
  };
  const common = { sidebarHidden, onShowSidebar: showSidebar };

  return (
    <div className={`app ${sidebarHidden ? "sidebar-hidden" : ""} ${isMobile ? "is-mobile" : ""} ${zen ? "is-zen" : ""}`}>
      {isMobile && drawerOpen && <div className="drawer-scrim" onClick={() => setDrawerOpen(false)} />}
      <div className={`sidebar-shell ${drawerOpen ? "is-open" : ""}`}>
        <Sidebar onNavigate={() => setDrawerOpen(false)} onCollapse={toggleSidebar} onSearch={() => setPalette(true)} />
      </div>
      <main className="main">
        {route.name === "note" && noteId && <NoteView key={noteId} id={noteId} {...common} />}
        {route.name === "template" && <TemplateView id={route.id} {...common} />}
        {route.name === "settings" && <SettingsView tab={route.tab} {...common} />}
        {route.name === "home" && <Home {...common} />}
      </main>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <MenuHost />
      <DialogHost />
    </div>
  );
}
