import { useEffect } from "react";
import { restoreSession, useSession } from "./lib/session";
import { AuthScreen } from "./ui/AuthScreen";
import { Workspace } from "./ui/Workspace";
import { useTheme } from "./lib/theme";
import { Logo } from "./ui/icons";
import { ShareView } from "./ui/ShareView";

const shareMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9_-]{16,40})\/?$/);

export default function App() {
  // Share links work without an account, so they bypass the sign-in gate.
  if (shareMatch) return <ShareView id={shareMatch[1]} />;
  return <Vault />;
}

function Vault() {
  const { ready, session } = useSession();
  useTheme();

  useEffect(() => {
    void restoreSession();
  }, []);

  if (!ready) {
    return (
      <div className="splash">
        <Logo size={52} />
      </div>
    );
  }
  return session ? <Workspace /> : <AuthScreen />;
}
