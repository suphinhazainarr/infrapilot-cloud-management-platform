import { useState } from "react";
import { ChevronDown, Layers } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { RecentActivity } from "@/components/RecentActivity";
import { ResourceOverview } from "@/components/ResourceOverview";
import { StatCard } from "@/components/StatCard";
import { demoResources, environments } from "@/lib/demo";

export function OverviewPage() {
  const [environment, setEnvironment] = useState("");
  const resources = demoResources.filter((resource) => !environment || resource.environment === environment);

  return (
    <>
      <PageHeader
        title="Infrastructure overview"
        description="Demo data only. No AWS account is connected."
      >
        <label className="relative flex items-center">
          <Layers className="pointer-events-none absolute left-3 text-muted-foreground" size={17} aria-hidden="true" />
          <select
            aria-label="Filter demo data by environment"
            className="h-10 cursor-pointer appearance-none rounded-lg border bg-card pr-9 pl-10 text-sm font-medium shadow-xs hover:border-slate-400"
            value={environment}
            onChange={(event) => setEnvironment(event.target.value)}
          >
            <option value="">All environments</option>
            {environments.map((name) => <option key={name}>{name}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3" size={15} aria-hidden="true" />
        </label>
      </PageHeader>
      <section aria-label="Demo resource totals" className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4 xl:gap-5">
        <StatCard label="EC2 instances" illustration="ec2" count={resources.filter((r) => r.type === "EC2").length} />
        <StatCard label="RDS databases" illustration="rds" count={resources.filter((r) => r.type === "RDS").length} />
        <StatCard label="Running" illustration="running" count={resources.filter((r) => r.status === "running").length} />
        <StatCard label="Stopped" illustration="stopped" count={resources.filter((r) => r.status === "stopped").length} />
      </section>
      <div className="grid items-start gap-6 min-[1160px]:grid-cols-[minmax(0,1.8fr)_minmax(320px,1fr)]">
        <ResourceOverview key={environment} resources={resources} />
        <RecentActivity resources={resources} />
      </div>
    </>
  );
}
