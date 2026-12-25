import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AuthProvider as OidcProvider, useAuth } from "react-oidc-context";
import {
  callbackPath, dashboardPath, logoutUrl, oidcSettings, readAuthConfig, type AuthConfig,
} from "./auth.config";
import { SessionContext, type Session } from "./useAuthSession";

function initialize() {
  const config = readAuthConfig({
    VITE_COGNITO_AUTHORITY: import.meta.env.VITE_COGNITO_AUTHORITY,
    VITE_COGNITO_CLIENT_ID: import.meta.env.VITE_COGNITO_CLIENT_ID,
    VITE_COGNITO_DOMAIN: import.meta.env.VITE_COGNITO_DOMAIN,
    VITE_COGNITO_REDIRECT_URI: import.meta.env.VITE_COGNITO_REDIRECT_URI,
    VITE_COGNITO_LOGOUT_URI: import.meta.env.VITE_COGNITO_LOGOUT_URI,
  }, window.location.origin);
  if (!config) return null;
  try {
    return { config, settings: oidcSettings(config) };
  } catch {
    // Browser privacy settings can prevent access to transaction storage.
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [setup] = useState(initialize);
  if (!setup) return children;

  // This single, stable provider owns callback processing, including under Strict Mode.
  return (
    <OidcProvider
      {...setup.settings}
      skipSigninCallback={window.location.pathname !== callbackPath}
      onSigninCallback={() => window.history.replaceState(window.history.state, "", callbackPath)}
    >
      <SessionProvider config={setup.config}>{children}</SessionProvider>
    </OidcProvider>
  );
}

function SessionProvider({ config, children }: { config: AuthConfig; children: ReactNode }) {
  const { isLoading, isAuthenticated, user, error, events, removeUser, signinRedirect } = useAuth();
  const [notice, setNotice] = useState<"expired" | "error" | "logout-error" | "loading">();

  const expire = useCallback(() => {
    setNotice("expired");
    void removeUser().catch(() => setNotice("error"));
  }, [removeUser]);

  useEffect(() => {
    if (!user) return;
    // Timers can be suspended while a tab is in the background.
    function checkExpiry() {
      if (user?.expired !== false) expire();
    }
    checkExpiry();
    const unsubscribe = events.addAccessTokenExpired(expire);
    window.addEventListener("pageshow", checkExpiry);
    document.addEventListener("visibilitychange", checkExpiry);
    return () => {
      unsubscribe();
      window.removeEventListener("pageshow", checkExpiry);
      document.removeEventListener("visibilitychange", checkExpiry);
    };
  }, [user, events, expire]);

  async function signIn(destination: unknown) {
    setNotice(undefined);
    try {
      await signinRedirect({
        nonce: crypto.randomUUID(),
        state: { returnTo: dashboardPath(destination) },
      });
    } catch {
      setNotice("error");
    }
  }

  async function signOut() {
    setNotice("loading");
    try {
      await removeUser();
      window.location.replace(logoutUrl(config));
    } catch {
      setNotice("logout-error");
    }
  }

  const state = user?.state;
  const destination = state && typeof state === "object" && "returnTo" in state
    ? dashboardPath(state.returnTo) : "/";
  // The library reports undefined when expiry is unknown. Only accept a current OIDC session.
  const active = isAuthenticated && user?.expired === false && user.access_token && user.id_token && user.profile?.sub;
  const status: Session["status"] = isLoading ? "loading" : notice ?? (
    error ? "error" : active ? "authenticated" : "signed-out"
  );
  const email = typeof user?.profile?.email === "string" ? user.profile.email : undefined;
  return (
    <SessionContext.Provider value={{ status, email, destination, signIn, signOut, expire }}>
      {children}
    </SessionContext.Provider>
  );
}
