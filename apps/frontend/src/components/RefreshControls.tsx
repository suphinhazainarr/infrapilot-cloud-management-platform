import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RESOURCE_REFRESH_MS, type Inventory } from "@/hooks/useResources";

export function failureMessage(status: string) {
  if (status === "network") return "Network error or timeout. Check your connection.";
  if (status === "unavailable") return "The backend or AWS integration may be unavailable.";
  return "We could not retrieve your inventory. Please try again.";
}

function statusText({ result, busy, delay }: Inventory) {
  if (!result) return "Loading...";
  if (result.status === "denied") return "Access denied";
  if (busy) return "Refreshing...";
  if (result.status !== "success") {
    return delay ? "Auto retry after " + delay / 1000 + "s" : "Auto refresh paused";
  }
  return "Auto refresh every " + RESOURCE_REFRESH_MS / 1000 + "s";
}

export function RefreshControls({ inventories }: { inventories: Inventory[] }) {
  const available = inventories.filter(item => item.result?.status !== "denied");
  const busy = available.some(item => item.busy);
  const retry = available.every(item => item.result && item.result.status !== "success");
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="status" className="text-xs leading-5 text-muted-foreground tabular-nums">
        {inventories.map(item => (
          <p key={item.service}>
            {inventories.length > 1 && <strong>{item.service.toUpperCase()} &middot; </strong>}
            {statusText(item)}
            {item.lastRetrieved && <> &middot; Last retrieved <time dateTime={item.lastRetrieved}>
              {new Date(item.lastRetrieved).toLocaleString()}
            </time></>}
          </p>
        ))}
      </div>
      {available.length > 0 && (
        <Button disabled={busy} onClick={() => available.forEach(item => item.refresh())}>
          <RefreshCw aria-hidden="true" /> {retry ? "Try again" : "Refresh"}
        </Button>
      )}
    </div>
  );
}
