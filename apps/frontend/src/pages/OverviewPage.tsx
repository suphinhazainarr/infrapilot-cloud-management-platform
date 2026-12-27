import { useState } from "react";
import { ChevronDown, Layers, LockKeyhole, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { RecentActivity } from "@/components/RecentActivity";
import { ResourceOverview } from "@/components/ResourceOverview";
import { StatCard } from "@/components/StatCard";
import { EmptyState } from "@/components/EmptyState";
import { RefreshControls, failureMessage } from "@/components/RefreshControls";
import { Card } from "@/components/ui/card";
import { summarize } from "@/lib/resourceStatus";
import { useResources } from "@/hooks/useResources";
import { useActivityRevision } from "@/hooks/useLifecycle";

export function OverviewPage() {
  const ec2 = useResources("ec2");
  const rds = useResources("rds");
  const activityRevision = useActivityRevision();
  const inventories = [ec2, rds];
  const [filter, setFilter] = useState("");
  const rows = inventories.flatMap(({ result }) => result?.status === "success" ? result.resources : []);
  const environments = [...new Set(rows.map(item => item.environment))].sort();
  const environment = environments.includes(filter) ? filter : "";
  if (environment !== filter) setFilter(environment);
  const resources = rows.filter(item => !environment || item.environment === environment);
  const instances = resources.filter(item => "instanceId" in item).length;
  const totals = summarize(resources);
  const successful = inventories.filter(item => item.result?.status === "success").length;
  const loading = inventories.some(item => !item.result);
  const denied = inventories.every(item => item.result?.status === "denied");
  const errors = inventories.flatMap(({ service, result }) =>
    !result || result.status === "success" || result.status === "denied"
      ? [] : [service.toUpperCase() + " unavailable. " + failureMessage(result.status)]);

  return (
    <>
      <PageHeader title="Infrastructure overview" description="View your authorized EC2 instances and RDS databases.">
        <RefreshControls inventories={inventories} />
      </PageHeader>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative flex max-w-full items-center">
          <Layers className="pointer-events-none absolute left-3 text-muted-foreground" size={17} aria-hidden="true" />
          <select
            aria-label="Filter resources by environment"
            className="h-10 max-w-full cursor-pointer appearance-none rounded-lg border bg-card pr-9 pl-10 text-sm font-medium shadow-xs hover:border-slate-400"
            value={environment}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="">All environments</option>
            {environments.map((name) => <option key={name}>{name}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3" size={15} aria-hidden="true" />
        </label>
        {successful === 1 && (
          <p role="status" className="text-sm text-amber-800">
            Totals are incomplete. Showing {ec2.result?.status === "success" ? "EC2" : "RDS"} only.
          </p>
        )}
      </div>
      {errors.length > 0 && <div role="alert" className="text-sm text-red-800">{errors.join(" ")}</div>}
      {successful > 0 && (
        <section aria-label="Resource totals" className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-5 xl:gap-5">
          <StatCard label="EC2 instances" illustration="ec2" count={ec2.result?.status === "success" ? instances : undefined} />
          <StatCard label="RDS databases" illustration="rds" count={rds.result?.status === "success" ? resources.length - instances : undefined} />
          <StatCard label="Active" illustration="running" count={totals.active} />
          <StatCard label="Stopped" illustration="stopped" count={totals.stopped} />
          <StatCard label="Other states" illustration="other" count={totals.other} />
        </section>
      )}
      <div className="grid items-start gap-6 min-[1160px]:grid-cols-[minmax(0,1.8fr)_minmax(320px,1fr)]">
        {resources.length > 0 ? (
          <ResourceOverview key={environment} resources={resources} />
        ) : successful > 0 ? (
          <EmptyState icon={Layers} title="No resources to display"
            description="No authorized resources were returned by the available services." />
        ) : loading ? (
          <Card role="status" className="items-center p-12 text-sm text-muted-foreground">Loading resources...</Card>
        ) : denied ? (
          <EmptyState icon={LockKeyhole} title="Access denied" description="You need read permission to view resources." />
        ) : (
          <EmptyState icon={TriangleAlert} title="Inventory unavailable" description="No resource totals are available." />
        )}
        {activityRevision !== null && <RecentActivity key={`activity-${activityRevision}`} />}
      </div>
    </>
  );
}
