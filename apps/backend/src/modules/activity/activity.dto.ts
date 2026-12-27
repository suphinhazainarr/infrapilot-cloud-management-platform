import { AuditAction, AuditOperationStatus, type ResourceType } from "../../generated/prisma/enums.js";
import { safeState, uuid } from "../audit/audit.validation.js";
import { roleNames, type Role } from "../users/permissions.js";
import type { Cursor } from "./activity.validation.js";

export type ActivityRow = Cursor & {
  resourceType: ResourceType; resourceName: string; action: AuditAction; status: AuditOperationStatus;
  own: boolean; roles: Role[]; environment: string; region: string;
  previousState: string | null; observedState: string | null;
  acceptedAt: Date | null; completedAt: Date | null;
};

export function activityDto(row: ActivityRow) {
  const { requestId, resourceType, resourceName, action, status, environment, region } = row;
  if (!uuid.test(requestId) || !Object.values(AuditAction).includes(action) ||
      !action.startsWith(resourceType + "_") || !Object.values(AuditOperationStatus).includes(status) ||
      !row.roles.length || !row.roles.every(role => roleNames.includes(role)) ||
      region !== "us-west-2" || environment !== "Development" ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(resourceName)) throw Error("Invalid activity");
  return {
    requestId, resourceType, resourceName, action, status, environment, region,
    actor: row.own ? "You" : "Another user", actorRoles: row.roles,
    previousState: safeState(row.previousState), observedState: safeState(row.observedState),
    requestedAt: row.requestedAt.toISOString(), acceptedAt: row.acceptedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    errorCategory: status === "FAILED" ? "OPERATION_FAILED" : status === "UNKNOWN" ? "OUTCOME_UNCERTAIN" : null,
  };
}
