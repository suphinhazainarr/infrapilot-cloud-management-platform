import express, { Router, type RequestHandler } from "express";
import { IneligibleState, TargetUnavailable } from "../integrations/aws/lifecycle.js";
import type { AuditAction } from "../generated/prisma/enums.js";
import { AuditError } from "../modules/audit/audit.errors.js";
import { requiredPermission, validateKey } from "../modules/audit/audit.validation.js";
import { LifecycleFailure, type Result } from "../modules/resources/lifecycle.operation.js";
import type { ApplicationUser } from "../modules/users/user.middleware.js";
import { requireApplicationUser, requirePermission } from "../modules/users/user.middleware.js";
import type { UserLookup } from "../modules/users/user.repository.js";

function publicError(error: unknown): [number, string] {
  if (error instanceof TargetUnavailable) return [404, "Resource unavailable"];
  if (error instanceof IneligibleState) return [409, "Instance ineligible"];
  if (error instanceof AuditError) {
    switch (error.code) {
      case "INVALID_IDEMPOTENCY_KEY": return [400, "Invalid request"];
      case "INVALID_CONTEXT":
      case "MISSING_PERMISSION": return [403, "Forbidden"];
      case "RESOURCE_DENIED":
      case "UNSUPPORTED_RESOURCE":
      case "OPERATION_NOT_FOUND": return [404, "Resource unavailable"];
      case "IDEMPOTENCY_CONFLICT": return [409, "Idempotency conflict"];
      case "RESOURCE_BUSY":
      case "TRANSITION_CONFLICT": return [409, "Operation conflict"];
    }
  }
  return [503, "Operation unavailable"];
}

export function lifecycleRouter<A extends AuditAction>(
  authenticate: RequestHandler, lookup: UserLookup, field: "instanceId" | "dbInstanceIdentifier",
  valid: (id: string) => boolean,
  execute: ((actor: ApplicationUser, id: string, key: string, action: A) => Promise<Result>) | undefined,
) {
  const router = Router();
  const profile = requireApplicationUser(lookup);
  // Parse this single literal contract before the general JSON parser so duplicate
  // confirmation properties cannot collapse into a single true value.
  const body = express.text({ type: "application/json", limit: "100kb" });
  function register(path: string, action: A, rebootApproved = false) {
    router.post(path, authenticate, profile, requirePermission(requiredPermission[action]), body, async (req, res) => {
      const id = req.params[field];
      const keys = req.headersDistinct["idempotency-key"];
      const actor = req.applicationUser;
      if (!actor || !actor.roles.some(role => role === "ADMIN" || role === "OPERATOR")) {
        return res.status(403).json({ error: "Forbidden" });
      }
      if (typeof id !== "string" || !valid(id) || keys?.length !== 1 || req.originalUrl.includes("?") ||
          typeof req.body !== "string" || !/^[ \t\r\n]*\{[ \t\r\n]*"confirmed"[ \t\r\n]*:[ \t\r\n]*true[ \t\r\n]*\}[ \t\r\n]*$/.test(req.body)) {
        return res.status(400).json({ error: "Invalid request" });
      }
      try {
        validateKey(keys[0]);
        if (!execute || (action === "EC2_REBOOT" && !rebootApproved) || action === "RDS_REBOOT") {
          return res.status(503).json({ error: "Lifecycle disabled" });
        }
        const result = await execute(actor, id, keys[0], action);
        if (result.kind === "uncertain") {
          return res.status(503).json({ error: "Outcome uncertain. Do not retry.", requestId: result.requestId });
        }
        const { requestId, status } = result.operation;
        const receipt = { requestId, [field]: id, action, status };
        if (result.kind === "unknown") {
          return res.status(503).json({ ...receipt, error: "Outcome uncertain. Do not retry." });
        }
        if (result.kind === "rejected") return res.status(409).json({ ...receipt, error: "Operation rejected" });
        return res.status(result.kind === "accepted" ? 202 : 200).json(receipt);
      } catch (error) {
        const failure = error instanceof LifecycleFailure ? error : undefined;
        const [status, message] = publicError(failure ? failure.failure : error);
        return res.status(status).json({ error: message, requestId: failure?.requestId });
      }
    });
  }
  return { router, register };
}
