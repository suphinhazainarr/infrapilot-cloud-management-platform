import type { Resource } from "@/lib/api/resources";

export function resourceStatus(item: Resource) {
  const ec2 = "instanceId" in item;
  const value = ec2 ? item.state : item.status;
  const active = value === (ec2 ? "running" : "available");
  return { value, active, stopped: value === "stopped" };
}

export function summarize(resources: Resource[]) {
  let active = 0;
  let stopped = 0;
  for (const item of resources) {
    const status = resourceStatus(item);
    if (status.active) active++;
    if (status.stopped) stopped++;
  }
  return { active, stopped, other: resources.length - active - stopped };
}
