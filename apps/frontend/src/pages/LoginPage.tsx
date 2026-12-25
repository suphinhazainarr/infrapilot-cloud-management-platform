import { ArrowRight, CircleAlert, LoaderCircle, Mail } from "lucide-react";
import { Navigate, useLocation } from "react-router";
import { dashboardPath } from "@/auth/auth.config";
import { useAuthSession } from "@/auth/useAuthSession";
import { Button } from "@/components/ui/button";
import { AuthLayout } from "@/layouts/AuthLayout";

export function LoginPage() {
  const session = useAuthSession();
  const { state } = useLocation();
  const destination = dashboardPath(state?.returnTo);
  const loading = session?.status === "loading";
  if (session?.status === "authenticated") return <Navigate replace to={destination} />;

  return (
    <AuthLayout>
      <title>Sign in | InfraPilot</title>
      <h1 className="text-[34px] leading-tight font-semibold tracking-tight sm:text-[40px]">Welcome back</h1>
      <p className="mt-3 leading-7 text-muted-foreground">
        Sign in to your workspace to view your EC2 instances and RDS databases.
      </p>
      {!session && (
        <div role="status" className="mt-7 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <CircleAlert size={18} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
          <div>
            <p className="font-semibold">Configuration required</p>
            <p className="mt-1 leading-5 text-amber-900">
              Ask your administrator to check the Amazon Cognito settings before you sign in.
            </p>
          </div>
        </div>
      )}
      {session?.status === "expired" && (
        <p className="mt-6 text-sm text-muted-foreground" role="status">Your session expired. Please sign in again.</p>
      )}
      {session?.status === "error" && (
        <p role="alert" className="mt-6 text-sm text-red-700">We couldn't sign you in. Please try again.</p>
      )}
      {session?.status === "logout-error" && (
        <p role="alert" className="mt-6 text-sm text-red-700">Sign-out didn't finish. Close this tab and try again.</p>
      )}
      <Button
        type="button"
        className="mt-7 h-12 w-full gap-2.5 text-[15px] font-semibold disabled:opacity-65"
        disabled={!session || loading}
        onClick={() => void session?.signIn(destination)}
      >
        {loading ? (
          <><LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /><span role="status">Signing in…</span></>
        ) : (
          <>Sign in <ArrowRight aria-hidden="true" className="size-[18px]" /></>
        )}
      </Button>
      <p className="mt-5 flex items-start gap-2 text-[13px] leading-5 text-muted-foreground">
        <Mail aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
        Access is by administrator invitation only.
      </p>
    </AuthLayout>
  );
}
