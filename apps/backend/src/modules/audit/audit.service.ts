import { AuditOperationStatus } from "../../generated/prisma/enums.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { validResourceId, validScope } from "../resources/identity.js";
import { resolveAccess } from "../users/permissions.js";
import { AuditError } from "./audit.errors.js";
import type { AuditRepository } from "./audit.repository.js";
import type { AuthorizedIntent, Creation, FailureCode, Intent, Operation, OperationContext, Reference } from "./audit.types.js";
import { requiredPermission, uuid, validateActor, validateContext, validateKey } from "./audit.validation.js";

export function createAuditService(config: EnabledAwsConfig, repository: AuditRepository) {
  // Only original in-process receipts can advance an operation. A replay, JSON
  // copy or stale receipt cannot confer ownership of a new processing step.
  const receipts = new WeakMap<Operation, Reference>();

  async function authorize(intent: Intent): Promise<AuthorizedIntent> {
    const rows = await repository.authorization(intent);
    const target = rows[0]?.managedResourceId;
    if (!target || !uuid.test(target) || rows.some(row => row.id !== intent.actorUserId ||
        row.status !== "ACTIVE" || row.managedResourceId !== target)) throw new AuditError("RESOURCE_DENIED");
    const access = resolveAccess(rows);
    const permission = requiredPermission[intent.action];
    if (!access?.permissions.includes(permission) || !rows.some(row =>
      (row.name === "ADMIN" || row.name === "OPERATOR") && row.code === permission)) {
      throw new AuditError("MISSING_PERMISSION");
    }
    return { ...intent, roles: access.roles, managedResourceId: target };
  }

  function summary(row: Operation, intent: Reference | AuthorizedIntent, expected?: AuditOperationStatus) {
    if (!row || !uuid.test(row.requestId) || row.action !== intent.action ||
        !Object.values(AuditOperationStatus).includes(row.status) || (expected && row.status !== expected) ||
        ("requestId" in intent && intent.requestId !== row.requestId)) throw new AuditError("AUDIT_UNAVAILABLE");
    const operation = Object.freeze({ requestId: row.requestId, action: row.action, status: row.status });
    if (expected === "REQUESTED" || expected === "IN_PROGRESS" || expected === "ACCEPTED") {
      receipts.set(operation, {
        requestId: row.requestId, action: intent.action,
        actorUserId: intent.actorUserId, managedResourceId: intent.managedResourceId,
      });
    }
    return operation;
  }

  function reference(operation: Operation, expected?: AuditOperationStatus) {
    const ref = receipts.get(operation);
    if (!ref || (expected && operation.status !== expected)) throw new AuditError("TRANSITION_CONFLICT");
    return ref;
  }

  function processing(operation: Operation) {
    const ref = reference(operation);
    const status = operation.status;
    if (status !== "IN_PROGRESS" && status !== "ACCEPTED") throw new AuditError("TRANSITION_CONFLICT");
    return { ref, status } as const;
  }

  async function replay(intent: AuthorizedIntent, key: string) {
    const existing = await repository.findByKey(intent.actorUserId, key);
    if (!existing) return;
    if (existing.managedResourceId !== intent.managedResourceId || existing.action !== intent.action) {
      throw new AuditError("IDEMPOTENCY_CONFLICT");
    }
    return summary(existing, intent);
  }

  async function revalidate(operation: Operation, context: OperationContext, status: "REQUESTED" | "IN_PROGRESS") {
    const ref = reference(operation, status);
    const fresh = await authorize(validateContext(config, context));
    if (fresh.actorUserId !== ref.actorUserId || fresh.managedResourceId !== ref.managedResourceId ||
        fresh.action !== ref.action) throw new AuditError("RESOURCE_DENIED");
    return ref;
  }

  return {
    // Authorize before contacting AWS, even when the state has changed since the first submission.
    async checkEc2Request(actor: OperationContext["actor"], action: Operation["action"], instanceId: string, key: string) {
      validateKey(key);
      validateActor(actor, action);
      if (!validScope(config) || config.profile !== "infrapilot-dev" ||
          !action.startsWith("EC2_") || !validResourceId("EC2", instanceId)) throw new AuditError("UNSUPPORTED_RESOURCE");
      const intent = await authorize({
        actorUserId: actor.id, action, resourceType: "EC2", awsResourceId: instanceId,
        awsAccountId: config.expectedAccountId, region: config.region,
      });
      return replay(intent, key);
    },

    async checkRdsRequest(context: OperationContext, key: string) {
      validateKey(key);
      const intent = validateContext(config, context);
      if (intent.resourceType !== "RDS") throw new AuditError("UNSUPPORTED_RESOURCE");
      return replay(await authorize(intent), key);
    },

    async createOperation(context: OperationContext, key: string): Promise<Creation> {
      validateKey(key);
      const intent = await authorize(validateContext(config, context));
      const inserted = await repository.insert(intent, key);
      if (inserted) return { created: true, operation: summary(inserted, intent, "REQUESTED") };
      const operation = await replay(intent, key);
      if (!operation) throw new AuditError("RESOURCE_BUSY");
      return { created: false, operation };
    },

    async revalidateClaim(operation: Operation, context: OperationContext) {
      await revalidate(operation, context, "IN_PROGRESS");
    },

    async claimOperation(operation: Operation, context: OperationContext) {
      const resource = context?.resource;
      const ref = await revalidate(operation, context, "REQUESTED");
      const previous = "instanceId" in resource ? resource.state : resource.status;
      return summary(await repository.claim(ref, previous), ref, "IN_PROGRESS");
    },

    async markAccepted(operation: Operation, awsRequestId?: string, transition?: "rebooting") {
      const ref = reference(operation, "IN_PROGRESS");
      return summary(await repository.accept(ref, awsRequestId, transition), ref, "ACCEPTED");
    },

    async markSucceeded(operation: Operation, observed?: string) {
      const ref = reference(operation, "ACCEPTED");
      return summary(await repository.succeed(ref, observed), ref, "SUCCEEDED");
    },

    async markFailed(operation: Operation, code: FailureCode, observed?: string) {
      const { ref, status } = processing(operation);
      return summary(await repository.fail(ref, status, code, observed), ref, "FAILED");
    },

    async markUnknown(operation: Operation) {
      const { ref, status } = processing(operation);
      return summary(await repository.unknown(ref, status), ref, "UNKNOWN");
    },
  };
}
