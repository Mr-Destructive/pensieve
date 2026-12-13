import { navigate, notePath } from "../lib/router";
import { store, useVaultVersion } from "../lib/store";
import { formatDate, isoDate } from "../lib/daily";
import { noteText } from "../lib/text";
import { createNote, openToday } from "./actions";
import { Icon } from "./icons";
import { TopBar } from "./NoteView";
import { noteIcon } from "./Sidebar";

export function Home({ sidebarHidden, onShowSidebar }: { sidebarHidden: boolean; onShowSidebar: () => void }) {
  useVaultVersion();
  const notes = store.notes();
  const recent = [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 9);
  const today = isoDate(new Date());
  const hasToday = notes.some((n) => n.daily === today);
  const hour = new Date().getHours();
  const greeting = hour < 5 ? "Burning the midnight oil" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="main-col">
      <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar} />
      <div className="home">
        <p className="home-date">{formatDate(new Date(), "dddd, MMMM D")}</p>
        <h1 className="home-title">{greeting}.</h1>

        <div className="home-actions">
          <button type="button" className="home-card home-card--today" onClick={openToday}>
            <Icon name="sun" size={22} />
            <strong>{hasToday ? "Today's note" : "Start today's note"}</strong>
            <span>Daily journal from your template</span>
          </button>
          <button type="button" className="home-card" onClick={() => createNote()}>
            <Icon name="pen" size={22} />
            <strong>New note</strong>
            <span>Start typing; draw around it on the same canvas</span>
          </button>
          <button type="button" className="home-card" onClick={() => createNote({ type: "sketch" })}>
            <Icon name="canvas" size={22} />
            <strong>New sketch</strong>
            <span>Blank canvas, pen in hand, for brain dumps</span>
          </button>
        </div>

        {recent.length > 0 && (
          <>
            <h2 className="home-section">Recently edited</h2>
            <div className="recent-grid">
              {recent.map((n) => (
                <button key={n.id} type="button" className="recent" onClick={() => navigate(notePath(n.id))}>
                  <span className="recent-head">
                    <Icon name={noteIcon(n)} size={15} />
                    <strong>{n.title || "Untitled"}</strong>
                  </span>
                  <span className="recent-body">{noteText(n).slice(0, 160) || "Drawing"}</span>
                  <span className="recent-time">{new Date(n.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
