import type { Action } from "./api/lifecycle";
import type { Resource, Service } from "./api/resources";

// EC2 inventory can advertise dispatch without a trusted boot verifier.
export function supportsReboot(service: Service) {
  return service === "rds";
}

// The inventory parser has already validated the complete action list.
export function verifiedActions(item: Resource): readonly Action[] {
  const decision = item.lifecycle;
  if (!item.resourceRef || !(item.expiresAt > Date.now()) || decision?.enabled !== true ||
      decision.busy !== false) return [];
  return decision.allowedActions;
}
