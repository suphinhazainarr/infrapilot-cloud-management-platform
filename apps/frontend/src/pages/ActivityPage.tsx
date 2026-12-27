import { useOutletContext } from "react-router";
import { ChevronLeft, ChevronRight, CircleAlert, History, LoaderCircle, RefreshCw, Search, ShieldX, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { ActivityTable, statusLabels, zone } from "@/components/ActivityTable";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { emptyFilters, useActivity, type Filters } from "@/hooks/useActivity";
import { actions, statuses } from "@/lib/api/lifecycle";

const errors = {
  network: "Check your connection and try again.",
  unavailable: "Activity history is temporarily unavailable. Try again shortly.",
  timeout: "The request timed out. Try again.",
  invalid: "The activity response could not be verified.",
  filters: "Check the filters and date range, then try again.",
  expired: "Your session has expired.",
  denied: "You do not have permission to view activity.",
};
const input = "mt-1.5 h-10 w-full min-w-0 rounded-lg border bg-card px-3 text-sm font-normal text-foreground focus-visible:ring-2 focus-visible:ring-primary";
const label = "min-w-0 text-xs font-medium text-muted-foreground";

function FilterPanel({ history }: { history: ReturnType<typeof useActivity> }) {
  const { filters, change, validation } = history;
  function select(key: "resourceType" | "action" | "status", title: string, options: readonly string[]) {
    return (
      <label className={label}>
        {title}
        <select className={input} value={filters[key]} onChange={e => change({ ...filters, [key]: e.target.value })}>
          <option value="">All {key === "status" ? "statuses" : title.toLowerCase() + "s"}</option>
          {options.map(value => <option key={value} value={value}>
            {key === "status" ? statusLabels[value as keyof typeof statusLabels] :
              value.charAt(0).toUpperCase() + value.slice(1)}
          </option>)}
        </select>
      </label>
    );
  }
  return (
    <section aria-label="Activity filters" className="border-b p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-64">
          <Search size={17} className="absolute left-3 top-3 text-muted-foreground" aria-hidden />
          <input type="search" aria-label="Search activity" placeholder="Search resource or request ID"
            className={input + " mt-0! pl-10!"} maxLength={64} value={filters.search}
            onChange={e => change({ ...filters, search: e.target.value }, 350)} />
        </label>
        <Button variant="ghost" disabled={!filtered(filters)} onClick={() => change(emptyFilters)}>
          <X aria-hidden /> Clear filters
        </Button>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {select("resourceType", "Resource type", ["EC2", "RDS"])}
        {select("action", "Action", actions)}
        {select("status", "Status", statuses)}
        {(["from", "to"] as const).map(key => (
          <label key={key} className={label}>
            {key === "from" ? "From" : "Through"}
            <input type="date" className={input} value={filters[key]} min="1000-01-01" max="9999-12-30"
              onChange={e => change({ ...filters, [key]: e.target.value })} />
          </label>
        ))}
      </div>
      {validation && <p role="alert" className="mt-3 text-sm text-red-700">{validation}</p>}
    </section>
  );
}

function filtered(filters: Filters) {
  return Object.values(filters).some(Boolean);
}

function HistoryView({ permissions }: { permissions: string[] }) {
  const history = useActivity(permissions);
  const { result, denied, refreshed, refresh, previous, next, pageNumber, filters, validation } = history;
  const loading = !result && !validation;
  const active = filtered(filters);
  if (denied) return (
    <EmptyState heading="h1" icon={ShieldX} title="Access denied" description={errors.denied} />
  );
  return (
    <>
      <PageHeader title="Activity Logs" description={permissions.includes("activity:readall")
        ? "Review operations on resources assigned to you." : "Review your operations on resources assigned to you."}>
        <div className="flex flex-wrap items-center gap-3">
          {refreshed && <span className="text-xs text-muted-foreground">Last refreshed {refreshed.toLocaleTimeString()}</span>}
          <Button variant="outline" disabled={loading || !!validation} onClick={refresh}>
            <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} aria-hidden /> Refresh
          </Button>
        </div>
      </PageHeader>
      <Card className="overflow-hidden">
        <CardHeader className="flex-wrap py-4">
          <CardTitle className="flex items-center gap-2"><History size={18} className="text-primary" aria-hidden />Operation history</CardTitle>
          <span className="text-xs text-muted-foreground">Local time · {zone}</span>
        </CardHeader>
        <FilterPanel history={history} />
        {!validation && <div aria-busy={loading}>
          {loading ? (
            <div role="status" className="flex min-h-52 items-center justify-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden />Loading activity…
            </div>
          ) : result?.kind === "ok" ? (
            result.items.length ? <ActivityTable items={result.items} /> :
              <div role="status" className="grid justify-items-center gap-2 px-4 py-14 text-center">
                <History className="mb-1 text-muted-foreground" aria-hidden />
                <h3 className="font-semibold">{active || previous ? "No matching operations" : "No activity yet"}</h3>
                <p className="text-sm text-muted-foreground">{active ? "Try another search or clear the filters." :
                  previous ? "Refresh to see the latest history." : "Recorded operations will appear here."}</p>
              </div>
          ) : result && (
            <div role="alert" className="grid justify-items-center gap-3 p-10 text-center text-sm">
              <CircleAlert className="text-amber-700" aria-hidden />{errors[result.kind]}
              <Button variant="outline" onClick={refresh}>Try again</Button>
            </div>
          )}
        </div>}
        {result?.kind === "ok" && (result.items.length > 0 || previous) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t p-4">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Rows per page
              <select className="h-8 rounded-lg border bg-card px-2 text-foreground" value={history.limit}
                onChange={event => history.resize(Number(event.target.value))}>
                {[2, 10, 20, 50, 100].map(size => <option key={size}>{size}</option>)}
              </select>
            </label>
            <div className="flex gap-2">
              <span className="self-center text-xs text-muted-foreground" aria-live="polite">Page {pageNumber}</span>
              <Button size="sm" variant="outline" disabled={!previous} onClick={previous}><ChevronLeft />Previous</Button>
              <Button size="sm" variant="outline" disabled={!next} onClick={next}>Next<ChevronRight /></Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

export function ActivityPage() {
  const permissions = useOutletContext<string[]>();
  return <HistoryView key={permissions.join("|")} permissions={permissions} />;
}
