import { ChevronLeft, ChevronRight, Cpu, Database } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { ResourceStatusBadge } from "@/components/ResourceStatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import type { Resource } from "@/lib/api/resources";
import { cn } from "@/lib/utils";

const pageSize = 6;

export function ResourceOverview({ resources }: { resources: Resource[] }) {
  const [offset, setStart] = useState(0);
  const start = offset < resources.length ? offset : 0;
  if (offset !== start) setStart(start);
  const end = Math.min(start + pageSize, resources.length);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Authorized resources</CardTitle>
        <span className="text-xs font-medium text-muted-foreground">{resources.length} total</span>
      </CardHeader>
      <table className="w-full table-fixed [overflow-wrap:anywhere] text-left text-sm">
        <caption className="sr-only">Authorized resources by service, environment and status</caption>
        <thead className="border-b bg-slate-50 text-xs text-muted-foreground">
          <tr className="[&>th]:py-3 [&>th]:font-medium">
            <th className="pl-4 w-[57%] sm:w-[37%] sm:pl-5">Resource name</th>
            <th className="hidden w-[15%] sm:table-cell">Type</th>
            <th className="hidden w-[26%] sm:table-cell">Environment</th>
            <th className="pr-4 text-right sm:pr-5 sm:text-left">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {resources.slice(start, end).map(item => {
            const ec2 = "instanceId" in item;
            const type = ec2 ? "EC2" : "RDS";
            const name = ec2 ? item.name ?? item.instanceId : item.dbInstanceIdentifier;
            const { environment, region } = item;
            const Icon = type === "EC2" ? Cpu : Database;
            return (
              <tr key={type + (ec2 ? item.instanceId : item.dbInstanceIdentifier)} className="h-15">
                <th scope="row" className="pl-4 font-medium sm:pl-5">
                  <div className="flex items-center gap-2.5">
                    <span className={cn(
                      "hidden size-8 shrink-0 place-items-center rounded-lg min-[370px]:grid",
                      type === "EC2" ? "bg-blue-50 text-primary" : "bg-violet-50 text-violet-600",
                    )}>
                      <Icon size={17} aria-hidden="true" />
                    </span>
                    <div className="text-[13px] sm:text-sm">
                      <Link to={ec2 ? "/ec2" : "/rds"} className="text-primary hover:underline">{name}</Link>
                      <div className="text-xs font-normal text-muted-foreground">{region}</div>
                      <div className="text-xs font-normal text-muted-foreground sm:hidden">{type} · {environment}</div>
                    </div>
                  </div>
                </th>
                <td className="hidden text-muted-foreground sm:table-cell">{type}</td>
                <td className="hidden text-muted-foreground sm:table-cell">{environment}</td>
                <td className="pr-4 text-right sm:pr-5 sm:text-left">
                  <ResourceStatusBadge item={item} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex min-h-15 items-center justify-between border-t px-4 text-xs text-muted-foreground sm:px-5">
        <span aria-live="polite">{start + 1}–{end} of {resources.length} resources</span>
        <div className="flex gap-2">
          <Button
            variant="outline" size="icon" className="size-8" aria-label="Previous resources"
            disabled={start === 0} onClick={() => setStart(start - pageSize)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            variant="outline" size="icon" className="size-8" aria-label="Next resources"
            disabled={end === resources.length} onClick={() => setStart(end)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </Card>
  );
}
