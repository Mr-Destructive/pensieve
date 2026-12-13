import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource-variable/inter";
import "@fontsource-variable/literata/opsz.css";
import "@fontsource-variable/literata/opsz-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";

// No <StrictMode>: it double-invokes effects, and both Excalidraw and Tiptap
// are long-lived imperative owners of a DOM subtree.
createRoot(document.getElementById("root")!).render(<App />);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}

// Dev-only handles for the browser test harness (tests/e2e.mjs).
if (import.meta.env.DEV) {
  void Promise.all([import("./lib/store"), import("./lib/sync"), import("./lib/backup")]).then(([s, y, b]) => {
    (window as unknown as Record<string, unknown>).__drawkey = { store: s.store, sync: y.sync, backup: b };
  });
}
