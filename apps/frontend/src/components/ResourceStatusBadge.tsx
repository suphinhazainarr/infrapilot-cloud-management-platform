import { Badge } from "@/components/ui/badge";
import type { Resource } from "@/lib/api/resources";
import { resourceStatus } from "@/lib/resourceStatus";

export function ResourceStatusBadge({ item }: { item: Resource }) {
  const { value, active, stopped } = resourceStatus(item);
  const transitional = ["pending", "starting", "stopping", "shutting-down", "rebooting", "modifying", "creating", "backing-up"];
  const variant = active ? "running" : stopped ? "stopped" : undefined;
  const color = variant ? "" : value === "failed" ? "bg-red-50 text-red-800"
    : value && transitional.includes(value) ? "bg-blue-50 text-blue-800" : "bg-slate-100 text-slate-700";
  return (
    <Badge variant={variant} className={`max-w-full !whitespace-normal [overflow-wrap:anywhere] ${color}`}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {value ?? "Unknown"}
    </Badge>
  );
}
