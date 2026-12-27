import { Cpu, Database, LockKeyhole, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { ResourceStatusBadge } from "@/components/ResourceStatusBadge";
import { RefreshControls, failureMessage } from "@/components/RefreshControls";
import { LifecycleControls } from "@/components/LifecycleControls";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { summarize } from "@/lib/resourceStatus";
import { useResources } from "@/hooks/useResources";
import type { Resource } from "@/lib/api/resources";
import type { inventories } from "@/lib/navigation";

type Page = (typeof inventories)[number];

function date(value: string | null) {
  return value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : null;
}

function yesNo(value: boolean | null) {
  return value === null ? null : value ? "Yes" : "No";
}

function ResourceCard({ item, fresh }: { item: Resource; fresh: boolean }) {
  const ec2 = "instanceId" in item;
  const Icon = ec2 ? Cpu : Database;
  const details = {
    ...(ec2 ? {
      "Instance ID": item.instanceId,
      "Instance type": item.instanceType,
      "Private IP": item.privateIpAddress,
      "Launch time": date(item.launchTime),
    } : {
      Engine: item.engine,
      Version: item.engineVersion,
      "DB instance class": item.dbInstanceClass,
      Storage: item.allocatedStorageGiB === null ? null : item.allocatedStorageGiB + " GiB",
      "Multi-AZ": yesNo(item.multiAz),
      "Publicly accessible": yesNo(item.publiclyAccessible),
      "Created": date(item.instanceCreateTime),
    }),
    Region: item.region,
    "Availability zone": item.availabilityZone,
    Environment: item.environment,
  };
  return (
    <Card>
      <CardHeader className="flex-wrap py-4">
        <div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
          <span className={`grid size-10 shrink-0 place-items-center rounded-lg ${ec2 ? "bg-blue-50 text-primary" : "bg-violet-50 text-violet-700"}`}>
            <Icon size={20} aria-hidden="true" />
          </span>
          <CardTitle className="min-w-0 [overflow-wrap:anywhere]">
            {ec2 ? item.name ?? item.instanceId : item.dbInstanceIdentifier}
          </CardTitle>
        </div>
        <ResourceStatusBadge item={item} />
      </CardHeader>
      <dl className="grid grid-cols-2 gap-5 p-5 sm:grid-cols-3 xl:grid-cols-4">
        {Object.entries(details).map(([field, value]) => (
          <div key={field} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{field}</dt>
            <dd className="mt-1 text-sm font-medium [overflow-wrap:anywhere]">{value ?? "Not reported"}</dd>
          </div>
        ))}
      </dl>
      <LifecycleControls item={item} fresh={fresh} key={JSON.stringify([fresh, item])} />
    </Card>
  );
}

function Summary({ page, resources }: { page: Page; resources: Resource[] }) {
  const ec2 = page.service === "ec2";
  const { active, stopped, other } = summarize(resources);
  return (
    <section aria-label="Resource totals" className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4 xl:gap-5">
      <StatCard label={ec2 ? "Total instances" : "Total databases"} illustration={page.service} count={resources.length} />
      <StatCard label={ec2 ? "Running" : "Available"} illustration="running" count={active} />
      <StatCard label="Stopped" illustration="stopped" count={stopped} />
      <StatCard label="Other states" illustration="other" count={other} />
    </section>
  );
}

export function ResourcePage({ page }: { page: Page }) {
  const inventory = useResources(page.service);
  const { result } = inventory;
  const denied = result?.status === "denied";
  const success = result?.status === "success";
  return (
    <>
      <PageHeader title={page.title} description={page.description}>
        {!denied && <RefreshControls inventories={[inventory]} />}
      </PageHeader>
      {!result ? (
        <Card role="status" className="items-center p-12 text-sm text-muted-foreground">
          Loading {page.title}...
        </Card>
      ) : denied ? (
        <EmptyState icon={LockKeyhole} title="Access denied" description="You do not have permission to view these resources." />
      ) : !success ? (
        <div role="alert">
          <EmptyState icon={TriangleAlert}
            title={result.status === "unavailable" ? "Service unavailable" : "Could not load resources"}
            description={failureMessage(result.status)} />
        </div>
      ) : (
        <>
          <Summary page={page} resources={result.resources} />
          {result.resources.length === 0 && (
            <EmptyState icon={page.icon} title="No resources to display"
              description="No authorized resources are currently available to you." />
          )}
          {result.resources.map(item => <ResourceCard key={"instanceId" in item ? item.instanceId : item.dbInstanceIdentifier}
            item={item} fresh={inventory.fresh} />)}
        </>
      )}
    </>
  );
}
