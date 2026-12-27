import { ArrowRight, Cpu, Database, History, LoaderCircle, RefreshCw } from "lucide-react";
import { Link, useOutletContext } from "react-router";
import { ActivityStatusBadge } from "@/components/ActivityTable";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { useActivity } from "@/hooks/useActivity";
import { activity } from "@/lib/navigation";

const requested = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
});

export function RecentActivity() {
  const permissions = useOutletContext<string[]>();
  const { result, refresh, denied } = useActivity(permissions, 5);
  if (denied) return null;

  return (
    <Card role="region" aria-label="Recent activity">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <History aria-hidden size={18} className="text-primary" />Recent activity
        </CardTitle>
        <Button variant="ghost" size="icon" className="-mr-2 text-muted-foreground"
          aria-label="Refresh recent activity" disabled={!result} onClick={refresh}>
          <RefreshCw aria-hidden />
        </Button>
      </CardHeader>
      {!result ? (
        <div role="status" className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
          <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden />Loading activity…
        </div>
      ) : result.kind !== "ok" ? (
        <div role="alert" className="p-5 text-sm text-muted-foreground">
          <p>Recent activity is unavailable.</p>
          <Button className="mt-3" variant="outline" size="sm" onClick={refresh}>Try again</Button>
        </div>
      ) : !result.items.length ? (
        <p role="status" className="p-5 text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ol className="divide-y">
          {result.items.map(item => {
            const ec2 = item.resourceType === "EC2";
            const Icon = ec2 ? Cpu : Database;
            return (
              <li key={item.requestId} className="flex gap-3 px-4 py-4 sm:px-5">
                <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${ec2 ? "bg-blue-50 text-primary" : "bg-violet-50 text-violet-700"}`}>
                  <Icon size={17} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-sm font-semibold capitalize">{item.action} {item.resourceType}</span>
                    <ActivityStatusBadge status={item.status} />
                  </div>
                  <p className="mt-1 text-sm [overflow-wrap:anywhere]">{item.resourceName}</p>
                  <time dateTime={item.requestedAt} title={new Date(item.requestedAt).toLocaleString()}
                    className="text-xs text-muted-foreground">
                    <span className="sr-only">Requested </span>{requested.format(new Date(item.requestedAt))}
                  </time>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <Link to={activity.path} className="flex items-center justify-center gap-2 rounded-b-xl border-t px-4 py-3.5 text-sm font-medium text-primary hover:bg-accent">
        View all activity <ArrowRight size={16} aria-hidden />
      </Link>
    </Card>
  );
}
