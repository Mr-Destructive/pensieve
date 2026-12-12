import { createRoot } from "react-dom/client";
import App from "./App";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";

// No <StrictMode>: it double-invokes effects, and both Excalidraw and Tiptap
// are long-lived imperative owners of a DOM subtree. The dev-only double-mount
// check buys nothing here and costs real bugs.
createRoot(document.getElementById("root")!).render(<App />);
