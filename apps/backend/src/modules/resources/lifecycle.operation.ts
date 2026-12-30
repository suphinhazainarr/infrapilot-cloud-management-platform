import { IneligibleState, type DispatchOutcome } from "../../integrations/aws/lifecycle.js";
import { AuditError } from "../audit/audit.errors.js";
import type { createAuditService } from "../audit/audit.service.js";
import type { Operation, OperationContext } from "../audit/audit.types.js";

export type Result =
  | { kind: "accepted" | "replay" | "rejected" | "unknown"; operation: Operation }
  | { kind: "uncertain"; requestId: string };

export class LifecycleFailure extends Error {
  constructor(readonly failure: unknown, readonly requestId: string) {
    super("Operation could not be dispatched");
  }
}

// Only the original creation receipt can claim. Both providers repeat their
// identity checks and the exact database grant check before the single send.
export async function executeOperation<T extends OperationContext>(
  audit: ReturnType<typeof createAuditService>, context: T, key: string,
  recheck: () => Promise<T>, send: (current: T) => Promise<DispatchOutcome>,
): Promise<Result> {
  const result = await audit.createOperation(context, key);
  if (!result.created) return { kind: "replay", operation: result.operation };

  let claim: Operation;
  try {
    claim = await audit.claimOperation(result.operation, context);
  } catch (error) {
    throw new LifecycleFailure(error, result.operation.requestId);
  }

  let current: T;
  try {
    current = await recheck();
    await audit.revalidateClaim(claim, current);
  } catch (error) {
    const revoked = error instanceof AuditError && ["RESOURCE_DENIED", "MISSING_PERMISSION"].includes(error.code);
    try {
      await audit.markFailed(claim, revoked ? "AUTHORIZATION_REVOKED"
        : error instanceof IneligibleState ? "STATE_CONFLICT" : "PREFLIGHT_FAILED");
    } catch {
      throw new LifecycleFailure(new AuditError("AUDIT_UNAVAILABLE"), claim.requestId);
    }
    throw new LifecycleFailure(error, claim.requestId);
  }

  // From here even a local error may follow a successful provider write.
  try {
    const outcome = await send(current);
    if (outcome.kind === "accepted") {
      return { kind: "accepted", operation: await audit.markAccepted(claim, outcome.requestId, outcome.transition) };
    }
    if (outcome.kind === "rejected") {
      return { kind: "rejected", operation: await audit.markFailed(claim, "AWS_REJECTED") };
    }
    return { kind: "unknown", operation: await audit.markUnknown(claim) };
  } catch {
    return { kind: "uncertain", requestId: claim.requestId };
  }
}
