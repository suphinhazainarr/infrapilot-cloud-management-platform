import type { Action } from "./api/lifecycle";
import type { Resource } from "./api/resources";

// Static review lock, independent of inventory and runtime configuration.
export function ec2RebootApproved() {
  return false;
}

// The inventory parser has already validated the complete action list.
export function verifiedActions(item: Resource): readonly Action[] {
  const decision = item.lifecycle;
  if (!item.resourceRef || !(item.expiresAt > Date.now()) || decision?.enabled !== true ||
      decision.busy !== false) return [];
  return decision.allowedActions;
}
