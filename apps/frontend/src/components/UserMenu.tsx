import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, LogOut, UserRound } from "lucide-react";
import { useAuthSession } from "@/auth/useAuthSession";
import { Button } from "@/components/ui/button";

export function UserMenu() {
  const session = useAuthSession();
  const email = session?.email;
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const initials = email?.split("@")[0].split(/[._-]+/).filter(Boolean)
    .slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  return (
    <div className="relative shrink-0 sm:order-2" ref={container}>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        className="px-1 xl:pr-2"
        aria-label={email ? `User menu for ${email}` : "User menu"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-blue-50 text-xs font-semibold text-blue-700">
          {initials || <UserRound />}
        </span>
        {email && <span className="hidden max-w-44 truncate text-[13px] xl:block">{email}</span>}
        <ChevronDown className="hidden text-muted-foreground xl:block" aria-hidden="true" />
      </Button>
      {open && (
        <div id={panelId} className="absolute right-0 top-full z-10 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-1.5 shadow-lg">
          {email && (
            <div className="mb-1.5 border-b px-3 py-2.5">
              <p className="text-xs text-muted-foreground">Signed in as</p>
              <p className="mt-1 text-sm font-medium wrap-anywhere">{email}</p>
            </div>
          )}
          <Button type="button" variant="ghost" className="w-full justify-start px-3" onClick={() => void session?.signOut()}>
            <LogOut aria-hidden="true" /> Sign out
          </Button>
        </div>
      )}
    </div>
  );
}
