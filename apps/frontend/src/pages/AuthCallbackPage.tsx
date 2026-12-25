import { useEffect } from "react";
import { Link, Navigate } from "react-router";
import { callbackPath } from "@/auth/auth.config";
import { useAuthSession } from "@/auth/useAuthSession";
import { Button } from "@/components/ui/button";
import { AuthLayout, SessionLoading } from "@/layouts/AuthLayout";

export function AuthCallbackPage() {
  const session = useAuthSession();
  const loading = session?.status === "loading";
  const signedIn = session?.status === "authenticated";
  useEffect(() => {
    // Also remove the query and fragment after an incomplete or failed callback.
    if (!loading && !signedIn) window.history.replaceState(window.history.state, "", callbackPath);
  }, [loading, signedIn]);

  if (loading) return <SessionLoading />;
  if (signedIn) return <Navigate replace to={session.destination} />;
  return (
    <AuthLayout>
      <title>Sign-in failed | InfraPilot</title>
      <h1 className="text-3xl font-semibold tracking-tight">Sign-in failed</h1>
      <p role="alert" className="mt-3 leading-7 text-muted-foreground">
        We couldn't complete your sign-in. Return to the sign-in page to try again.
      </p>
      <Button asChild className="mt-7 h-12"><Link replace to="/login">Back to sign in</Link></Button>
    </AuthLayout>
  );
}
