import { useEffect } from "react";
import { restoreSession, useSession } from "./lib/session";
import { store } from "./lib/store";
import { seedVault } from "./ui/actions";
import { Workspace } from "./ui/Workspace";
import { useTheme } from "./lib/theme";
import { Logo } from "./ui/icons";
import { ShareView } from "./ui/ShareView";

const shareMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9_-]{16,40})\/?$/);

export default function App() {
  if (shareMatch) return <ShareView id={shareMatch[1]} />;
  return <Vault />;
}

/** No sign-up gate: the app opens straight onto a notes vault on this device. */
function Vault() {
  const { ready, session } = useSession();
  useTheme();

  useEffect(() => {
    void restoreSession();
  }, []);

  // A device with no vault yet (first visit, or after signing out) gets the
  // welcome note. A synced device waits for its notes to arrive instead.
  useEffect(() => {
    if (ready && session?.mode === "local" && store.allRecords().length === 0) seedVault();
  }, [ready, session]);

  if (!ready || !session) {
    return (
      <div className="splash">
        <Logo size={52} />
      </div>
    );
  }
  return <Workspace />;
}
