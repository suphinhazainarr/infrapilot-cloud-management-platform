import * as Dialog from "@radix-ui/react-dialog";
import { ChevronRight, CircleCheck, CircleDashed, CircleHelp, CircleX, Clock3, Cpu, Database, Send, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Activity, ActivityStatus } from "@/lib/api/activity";

export const statusLabels = {
  REQUESTED: "Requested", IN_PROGRESS: "In progress", ACCEPTED: "AWS accepted",
  SUCCEEDED: "Succeeded", FAILED: "Failed", UNKNOWN: "Unknown",
};
const indicators = {
  REQUESTED: [Clock3, "bg-slate-100 text-slate-700", "The request was recorded."],
  IN_PROGRESS: [CircleDashed, "bg-blue-50 text-blue-800", "InfraPilot is processing the request."],
  ACCEPTED: [Send, "bg-indigo-50 text-indigo-800", "AWS accepted the request. Completion is still unverified."],
  SUCCEEDED: [CircleCheck, "bg-emerald-50 text-emerald-800", "InfraPilot verified completion."],
  FAILED: [CircleX, "bg-red-50 text-red-800", "The operation failed."],
  UNKNOWN: [CircleHelp, "bg-amber-50 text-amber-900", "The outcome is uncertain. Check the resource before taking further action."],
} as const;

export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

export function ActivityStatusBadge({ status }: { status: ActivityStatus }) {
  const [Icon, color, message] = indicators[status];
  return <Badge className={color} title={message}><Icon size={14} aria-hidden />{statusLabels[status]}</Badge>;
}

function Details({ item }: { item: Activity }) {
  const events = [
    ["Requested", item.requestedAt], ["AWS accepted", item.acceptedAt], ["Completed", item.completedAt],
  ] as const;
  const fields = {
    Resource: item.resourceName, "Resource type": item.resourceType, Action: item.action, Actor: item.actor,
    "Roles at request": item.actorRoles.join(", "), Environment: item.environment, Region: item.region,
    "Previous state": item.previousState, "Observed state": item.observedState,
    ...(item.errorCategory ? { "Error category": item.errorCategory } : {}),
  };
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button size="sm" variant="ghost" className="text-primary" aria-label={`Details for ${item.resourceName} ${item.action}`}>
          Details <ChevronRight aria-hidden />
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-950/45" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[min(94vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-card p-5 text-sm shadow-xl sm:p-6">
          <Dialog.Title className="mb-4 text-lg font-semibold">Operation details</Dialog.Title>
          <Dialog.Close asChild>
            <Button variant="ghost" size="icon" aria-label="Close details" className="absolute right-3 top-3"><X /></Button>
          </Dialog.Close>
          <ActivityStatusBadge status={item.status} />
          <Dialog.Description className="mt-2 text-muted-foreground">{indicators[item.status][2]}</Dialog.Description>
          <dl className="my-5 grid grid-cols-2 gap-4 border-y py-5">
            <div className="col-span-2">
              <dt className="text-xs text-muted-foreground">Request ID</dt>
              <dd className="mt-1 break-all font-mono text-xs">{item.requestId}</dd>
            </div>
            {Object.entries(fields).map(([key, value]) => (
              <div key={key} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{key}</dt>
                <dd className="mt-1 font-medium [overflow-wrap:anywhere]">{value ?? "Not recorded"}</dd>
              </div>
            ))}
          </dl>
          <h3 className="mb-3 font-semibold">Timeline <span className="font-normal text-muted-foreground">({zone})</span></h3>
          <dl className="space-y-3">
            {events.map(([label, value]) => (
              <div key={label} className="flex flex-wrap justify-between gap-1">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : "Not recorded"}</dd>
              </div>
            ))}
          </dl>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ActivityTable({ items }: { items: Activity[] }) {
  return (
    <table className="w-full text-left text-sm max-xl:block">
      <caption className="sr-only">Infrastructure operations, newest requests first</caption>
      <thead className="bg-slate-50 text-xs text-muted-foreground max-xl:sr-only">
        <tr>{["Resource", "Action", "Status", "Actor", "Requested", "Details"].map(label =>
          <th scope="col" key={label} className="px-5 py-3 font-medium last:text-right">{label}</th>)}</tr>
      </thead>
      <tbody className="divide-y max-xl:block">
        {items.map(item => {
          const ec2 = item.resourceType === "EC2";
          const Icon = ec2 ? Cpu : Database;
          return (
            <tr key={item.requestId} className="transition-colors hover:bg-slate-50/70 max-xl:grid max-xl:grid-cols-[1fr_auto] max-xl:items-center max-xl:gap-3 max-xl:p-4 xl:[&>td]:px-5 xl:[&>td]:py-4">
              <td className="min-w-0 max-xl:col-span-2 xl:max-w-72">
                <div className="flex items-center gap-3">
                  <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${ec2 ? "bg-blue-50 text-primary" : "bg-violet-50 text-violet-700"}`}>
                    <Icon size={18} aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold [overflow-wrap:anywhere]">{item.resourceName}</div>
                    <div className="text-xs text-muted-foreground">{item.resourceType}</div>
                  </div>
                </div>
              </td>
              <td className="font-medium capitalize">{item.action}</td>
              <td className="max-xl:text-right"><ActivityStatusBadge status={item.status} /></td>
              <td className="max-xl:col-span-2"><span className="text-muted-foreground xl:hidden">Actor · </span>{item.actor}</td>
              <td><time dateTime={item.requestedAt}>
                <span className="block">{date.format(new Date(item.requestedAt))}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{time.format(new Date(item.requestedAt))}</span>
              </time></td>
              <td className="text-right"><Details item={item} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
