import { AuditAction } from "../../generated/prisma/enums.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { isDiscoveredEc2 } from "../../integrations/aws/ec2/ec2.service.js";
import { isDiscoveredRds } from "../../integrations/aws/rds/rds.service.js";
import { validResourceId, validScope } from "../resources/identity.js";
import { eligibleInScope } from "../resources/resource.filter.js";
import { isVerifiedProfile } from "../users/user.middleware.js";
import { roleNames, type Permission } from "../users/permissions.js";
import { AuditError } from "./audit.errors.js";
import type { Intent, OperationContext } from "./audit.types.js";

export const requiredPermission = {
  EC2_START: "ec2:start", EC2_STOP: "ec2:stop", EC2_REBOOT: "ec2:reboot",
  RDS_START: "rds:start", RDS_STOP: "rds:stop", RDS_REBOOT: "rds:reboot",
} as const satisfies Record<AuditAction, Permission>;

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateKey(key: string) {
  if (typeof key !== "string" || !v4.test(key)) throw new AuditError("INVALID_IDEMPOTENCY_KEY");
}

export function validateActor(actor: OperationContext["actor"], action: AuditAction) {
  if (!isVerifiedProfile(actor) || actor.status !== "ACTIVE" || !uuid.test(actor.id) ||
      !Array.isArray(actor.roles) || !actor.roles.every(role => roleNames.includes(role)) ||
      !Array.isArray(actor.permissions) || !Object.values(AuditAction).includes(action)) {
    throw new AuditError("INVALID_CONTEXT");
  }
  if (!actor.permissions.includes(requiredPermission[action]) ||
      !actor.roles.some(role => role === "ADMIN" || role === "OPERATOR")) {
    throw new AuditError("MISSING_PERMISSION");
  }
}

export function validateContext(config: EnabledAwsConfig, context: OperationContext): Intent {
  const { actor, resource, action } = context ?? {};
  validateActor(actor, action);
  if (!validScope(config) || config.profile !== "infrapilot-dev" || !resource || typeof resource !== "object") {
    throw new AuditError("UNSUPPORTED_RESOURCE");
  }
  const ec2 = "instanceId" in resource;
  if (!(ec2 ? isDiscoveredEc2(resource) : isDiscoveredRds(resource))) throw new AuditError("RESOURCE_DENIED");
  const resourceType = ec2 ? "EC2" : "RDS";
  const awsResourceId = ec2 ? resource.instanceId : resource.dbiResourceId;
  const intent: Intent = {
    actorUserId: actor.id, action, resourceType, awsResourceId,
    awsAccountId: config.expectedAccountId, region: config.region,
  };
  // Reuse the discovery eligibility checks. The actual assignment is checked separately in SQL.
  if (!action.startsWith(resourceType + "_") || !validResourceId(resourceType, awsResourceId) ||
      !eligibleInScope(config, resource)) throw new AuditError("UNSUPPORTED_RESOURCE");
  return intent;
}

// Unknown provider strings are omitted instead of persisting arbitrary text.
const states = new Set([
  "pending", "running", "stopping", "stopped", "shutting-down", "terminated",
  "available", "starting", "rebooting", "modifying", "backing-up", "failed", "creating", "maintenance",
]);

export function safeState(value?: string | null) {
  return value && states.has(value) ? value : null;
}

export function safeRequestId(value?: string) {
  return typeof value === "string" && uuid.test(value) ? value : null;
}
