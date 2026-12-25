import { CircleAlert, LogOut, RefreshCw, ShieldX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AuthLayout } from "@/layouts/AuthLayout";

const notices = {
  denied: {
    title: "Access denied",
    message: "You’re signed in, but you don’t currently have access to InfraPilot. Please contact your administrator.",
  },
  unavailable: {
    title: "Service temporarily unavailable",
    message: "We couldn’t check your access. Check your connection and try again.",
  },
  invalid: {
    title: "Unable to verify access",
    message: "We couldn’t confirm your access to InfraPilot. Sign out and contact your administrator if this continues.",
  },
};

type Props = { result: keyof typeof notices; retry(): void; signOut(): Promise<void> };

export function AccessNotice({ result, retry, signOut }: Props) {
  const { title, message } = notices[result];
  const Icon = result === "denied" ? ShieldX : CircleAlert;
  const canRetry = result === "unavailable";
  return (
    <AuthLayout>
      <title>{title + " | InfraPilot"}</title>
      <div className="mb-5 grid size-12 place-items-center rounded-xl bg-amber-50 text-amber-800">
        <Icon aria-hidden="true" />
      </div>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p role="alert" className="mt-3 leading-7 text-muted-foreground">{message}</p>
      <div className="mt-7 flex flex-wrap gap-3">
        {canRetry && (
          <Button type="button" className="h-12 px-6" onClick={retry}>
            <RefreshCw aria-hidden="true" /> Try again
          </Button>
        )}
        <Button type="button" className="h-12 px-6" variant={canRetry ? "outline" : "default"}
          onClick={() => void signOut()}>
          <LogOut aria-hidden="true" /> Sign out
        </Button>
      </div>
    </AuthLayout>
  );
}
