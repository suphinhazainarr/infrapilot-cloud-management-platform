import type { AuditAction, AuditOperationStatus } from "../../generated/prisma/enums.js";
import type { Ec2InstanceDto } from "../../integrations/aws/ec2/ec2.types.js";
import type { RdsInstanceDto } from "../../integrations/aws/rds/rds.types.js";
import type { ApplicationUser } from "../users/user.middleware.js";
import type { Role } from "../users/permissions.js";
import type { ResourceIdentity } from "../resources/identity.js";

export type OperationContext = {
  actor: ApplicationUser;
  resource: Ec2InstanceDto | RdsInstanceDto;
  action: AuditAction;
};

export type Operation = Readonly<{
  requestId: string;
  action: AuditAction;
  status: AuditOperationStatus;
}>;

export type Creation = { created: boolean; operation: Operation };

export type Intent = ResourceIdentity & {
  actorUserId: string;
  action: AuditAction;
};

export type AuthorizedIntent = Intent & { managedResourceId: string; roles: Role[] };
export type Reference = Pick<AuthorizedIntent, "actorUserId" | "managedResourceId" | "action"> & { requestId: string };

export const failureMessages = {
  PREFLIGHT_FAILED: "Final checks failed before dispatch.",
  AUTHORIZATION_REVOKED: "Authorization was revoked before dispatch.",
  STATE_CONFLICT: "The resource state no longer allows this action.",
  AWS_REJECTED: "The provider rejected the operation.",
  VERIFIED_FAILURE: "The operation failed verification with a definitive failure.",
} as const;

export type FailureCode = keyof typeof failureMessages;
