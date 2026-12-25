import type { ReactNode } from "react";
import { LoaderCircle, ShieldCheck } from "lucide-react";

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh bg-card lg:grid-cols-2">
      <div className="mx-auto flex w-full max-w-[34rem] flex-col justify-center px-6 py-12 sm:px-14">
        <div className="mb-12 flex items-center gap-3 text-[26px] font-bold tracking-tight">
          <img src="/mark.svg" width="38" height="38" alt="" />
          InfraPilot
        </div>
        {children}
        <div className="mt-10 flex items-center gap-2 border-t pt-6 text-[13px] text-muted-foreground">
          <ShieldCheck aria-hidden="true" size={18} className="shrink-0 text-emerald-700" />
          Secure sign-in with Amazon Cognito
        </div>
      </div>
      <div
        aria-hidden="true"
        className="hidden items-center justify-center overflow-hidden bg-sidebar bg-[radial-gradient(ellipse_at_center,#153774_0%,#0d1a33_72%)] lg:flex"
      >
        <img src="/cloud-stack.svg" alt="" width="720" height="720" className="max-h-dvh w-full max-w-[860px] object-contain" />
      </div>
    </main>
  );
}

export function SessionLoading({ message = "Checking your session…" }: { message?: string }) {
  return (
    <AuthLayout>
      <p role="status" className="flex items-center gap-3 font-medium">
        <LoaderCircle aria-hidden="true" className="text-primary motion-safe:animate-spin" />
        {message}
      </p>
    </AuthLayout>
  );
}
