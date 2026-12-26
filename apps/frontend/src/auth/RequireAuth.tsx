import { LifecycleProvider } from "@/hooks/useLifecycle";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useAuth } from "react-oidc-context";
import { Navigate, Outlet, useLocation } from "react-router";
import { checkApplicationAccess, type AccessResult } from "./applicationAccess";
import { dashboardPath } from "./auth.config";
import { useAuthSession, type Session } from "./useAuthSession";
import { SessionLoading } from "@/layouts/AuthLayout";
import { AccessNotice } from "@/pages/AccessNotice";

export function RequireAuth() {
  const session = useAuthSession();
  const { pathname } = useLocation();
  if (session?.status === "loading") return <SessionLoading />;
  if (session?.status !== "authenticated") {
    return <Navigate to="/login" replace state={{ returnTo: dashboardPath(pathname) }} />;
  }
  return <ApplicationAccess session={session} />;
}

// Leaving the authenticated route tree discards the decision.
function ApplicationAccess({ session }: { session: Session }) {
  const { user } = useAuth();
  const { expire } = session;
  const [attempt, setAttempt] = useState(0);
  // Invalidate synchronously on identity change, before effect cleanup runs.
  const check = useMemo(() => Symbol(), [user, user?.access_token, user?.profile.sub, attempt]);
  const [decision, setDecision] = useState<{
    check: symbol;
    result: Exclude<AccessResult, "expired">;
  }>();

  // Only the current check can expire the session, even before passive cleanup.
  const finish = useEffectEvent((started: symbol, result: AccessResult) => {
    if (started !== check) return;
    if (result === "expired" || user?.expired !== false) return expire();
    setDecision({ check, result });
  });

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Let Strict Mode clean up its first mount before dispatching the request.
    queueMicrotask(async () => {
      if (signal.aborted) return;
      const result = await checkApplicationAccess(user.access_token, signal);
      if (!signal.aborted) finish(check, result);
    });
    return () => controller.abort();
  }, [user, check]);

  if (decision?.check !== check || user?.expired !== false) {
    return <SessionLoading message="Checking your access…" />;
  }
  if (typeof decision.result === "object") return (
    <LifecycleProvider access={decision.result}>
      <Outlet context={decision.result.permissions} />
    </LifecycleProvider>
  );
  return (
    <AccessNotice result={decision.result} signOut={session.signOut}
      retry={() => setAttempt((value) => value + 1)} />
  );
}
