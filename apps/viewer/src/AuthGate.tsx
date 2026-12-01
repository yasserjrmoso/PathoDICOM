import { useCallback, useEffect, useState } from "react";
import App from "./App";
import { api, UNAUTHORIZED_EVENT } from "./api";
import { LoginPage } from "./components/LoginPage";

/** Shows the login page until the server confirms a session, then the viewer. */
export function AuthGate() {
  // undefined = still asking the server, null = not logged in
  const [user, setUser] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    api
      .me()
      .then((me) => setUser(me.username))
      .catch(() => setUser(null));
  }, []);

  // any 401 (e.g. the session expired) sends the user back to the login page
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined);
    setUser(null);
  }, []);

  if (user === undefined) return null;
  if (user === null) return <LoginPage onLogin={setUser} />;
  return <App username={user} onLogout={logout} />;
}
