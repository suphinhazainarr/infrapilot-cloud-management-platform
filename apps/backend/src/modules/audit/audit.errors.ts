export type AuditErrorCode =
  | "INVALID_CONTEXT" | "MISSING_PERMISSION" | "RESOURCE_DENIED" | "UNSUPPORTED_RESOURCE"
  | "INVALID_IDEMPOTENCY_KEY" | "IDEMPOTENCY_CONFLICT" | "RESOURCE_BUSY"
  | "OPERATION_NOT_FOUND" | "TRANSITION_CONFLICT" | "AUDIT_UNAVAILABLE";

export class AuditError extends Error {
  constructor(readonly code: AuditErrorCode) {
    super(code);
  }
}
