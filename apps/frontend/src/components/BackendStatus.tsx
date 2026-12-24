import { useEffect, useState } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getHealth } from "@/lib/health";
import { cn } from "@/lib/utils";

const states = {
  checking: { label: "Checking backend", dot: "bg-primary" },
  connected: { label: "Backend connected", dot: "bg-emerald-500" },
  disconnected: { label: "Backend disconnected", dot: "bg-red-500" },
};

export function BackendStatus() {
  const [status, setStatus] = useState<keyof typeof states>("checking");
  const [checkedAt, setCheckedAt] = useState("");
  const { label, dot } = states[status];
  const offline = status === "disconnected";

  useEffect(() => {
    if (status !== "checking") return;
    const controller = new AbortController();
    const { signal } = controller;

    async function check() {
      if (signal.aborted) return;
      try {
        await getHealth(signal);
        if (!signal.aborted) setStatus("connected");
      } catch {
        if (!signal.aborted) setStatus("disconnected");
      } finally {
        if (!signal.aborted) setCheckedAt(new Date().toLocaleTimeString());
      }
    }

    // Let Strict Mode clean up its first mount before sending a request.
    queueMicrotask(check);
    return () => controller.abort();
  }, [status]);

  return (
    <div className="flex w-full items-center justify-between gap-2 border-t py-1 sm:ml-auto sm:w-auto sm:border-t-0 sm:border-r sm:py-0 sm:pr-4">
      <span role="status" aria-atomic="true" className="flex items-center gap-2.5 text-[13px] font-medium text-slate-700">
        <span className={cn("size-2 rounded-full ring-4", dot, offline ? "ring-red-50" : "ring-slate-100")} />
        {label}
        {checkedAt && status !== "checking" && <span className="sr-only">Last checked at {checkedAt}</span>}
      </span>
      <Button
        type="button"
        variant={offline ? "outline" : "ghost"}
        size={offline ? "sm" : "icon"}
        className={cn(!offline && "size-8 text-muted-foreground")}
        disabled={status === "checking"}
        aria-label={offline ? "Retry" : "Check backend again"}
        title={checkedAt ? `Last checked at ${checkedAt}. Check again` : "Checking backend"}
        onClick={() => setStatus("checking")}
      >
        {status === "checking" ? (
          <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
        ) : (
          <RefreshCw aria-hidden="true" />
        )}
        {offline && "Retry"}
      </Button>
    </div>
  );
}
