import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { AuditOperationStatus } from "../../generated/prisma/enums.js";
import type { AccessRow } from "../users/permissions.js";
import { AuditError } from "./audit.errors.js";
import {
  failureMessages, type AuthorizedIntent, type FailureCode, type Intent, type Operation, type Reference,
} from "./audit.types.js";
import { safeRequestId, safeState } from "./audit.validation.js";

type GrantRow = AccessRow & { managedResourceId: string };
type Existing = Operation & { managedResourceId: string };

export function createAuditRepository(getClient: () => Pick<PrismaClient, "$queryRaw">) {
  async function query<T>(statement: Prisma.Sql): Promise<T[]> {
    try {
      return await getClient().$queryRaw<T[]>(statement);
    } catch {
      throw new AuditError("AUDIT_UNAVAILABLE");
    }
  }

  // One snapshot of current assignment, profile and explicit grants for this exact target.
  function authorization(intent: Intent) {
    return query<GrantRow>(Prisma.sql`
      SELECT u.id, u.status::text AS status, r.name, p.code, m.id AS "managedResourceId"
      FROM public.users u
      JOIN public.user_resource_assignments a ON a.user_id = u.id
      JOIN public.managed_resources m ON m.id = a.resource_id
      LEFT JOIN public.user_roles ur ON ur.user_id = u.id
      LEFT JOIN public.roles r ON r.id = ur.role_id
      LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
      LEFT JOIN public.permissions p ON p.id = rp.permission_id
      WHERE u.id = ${intent.actorUserId}::uuid AND u.status = 'ACTIVE'
        AND m.aws_account_id = ${intent.awsAccountId} AND m.region = ${intent.region}
        AND m.resource_type = ${intent.resourceType}::public.resource_type
        AND m.aws_resource_id = ${intent.awsResourceId}
    `);
  }

  async function insert(intent: AuthorizedIntent, key: string): Promise<Operation | undefined> {
    const [created] = await query<Operation>(Prisma.sql`
      INSERT INTO public.audit_operations (
        idempotency_key, actor_user_id, actor_role_snapshot, managed_resource_id,
        aws_account_id, region, resource_type, aws_resource_id, environment_snapshot, action
      ) VALUES (
        ${key}::uuid, ${intent.actorUserId}::uuid, string_to_array(${intent.roles.join(",")}, ','),
        ${intent.managedResourceId}::uuid, ${intent.awsAccountId}, ${intent.region},
        ${intent.resourceType}::public.resource_type, ${intent.awsResourceId}, 'Development',
        ${intent.action}::public.audit_action
      )
      ON CONFLICT DO NOTHING
      RETURNING request_id AS "requestId", action::text AS action, status::text AS status
    `);
    return created;
  }

  // Separate statement after ON CONFLICT so a concurrent winner is visible.
  async function findByKey(actorUserId: string, key: string): Promise<Existing | undefined> {
    const [existing] = await query<Existing>(Prisma.sql`
      SELECT request_id AS "requestId", managed_resource_id AS "managedResourceId",
             action::text AS action, status::text AS status
      FROM public.audit_operations
      WHERE actor_user_id = ${actorUserId}::uuid AND idempotency_key = ${key}::uuid
    `);
    return existing;
  }

  const now = Prisma.sql`GREATEST(CURRENT_TIMESTAMP, updated_at)`;

  // Only the fixed methods below can supply update fragments. The status predicate
  // and write are atomic. A miss never retries against a newly observed status.
  async function transition(ref: Reference, expected: AuditOperationStatus, fields: Prisma.Sql, guard = Prisma.empty) {
    const scope = Prisma.sql`request_id = ${ref.requestId}::uuid AND actor_user_id = ${ref.actorUserId}::uuid
      AND managed_resource_id = ${ref.managedResourceId}::uuid AND action = ${ref.action}::public.audit_action`;
    const [updated] = await query<Operation>(Prisma.sql`
      UPDATE public.audit_operations SET ${fields}, updated_at = ${now}
      WHERE ${scope} AND status = ${expected}::public.audit_operation_status ${guard}
      RETURNING request_id AS "requestId", action::text AS action, status::text AS status
    `);
    if (updated) return updated;
    const matches = await query(Prisma.sql`SELECT 1 FROM public.audit_operations WHERE ${scope}`);
    throw new AuditError(matches.length ? "TRANSITION_CONFLICT" : "OPERATION_NOT_FOUND");
  }

  type Processing = "IN_PROGRESS" | "ACCEPTED";
  function checkProcessing(status: Processing) {
    if (status !== "IN_PROGRESS" && status !== "ACCEPTED") throw new AuditError("TRANSITION_CONFLICT");
  }

  return {
    authorization, insert, findByKey,
    claim(ref: Reference, previous?: string | null) {
      return transition(ref, "REQUESTED", Prisma.sql`
        status = 'IN_PROGRESS', processing_started_at = ${now}, previous_state = ${safeState(previous)}`);
    },
    accept(ref: Reference, awsRequestId?: string, evidence?: "rebooting") {
      if ((ref.action === "RDS_REBOOT") !== (evidence === "rebooting")) throw new AuditError("TRANSITION_CONFLICT");
      const marker = evidence === "rebooting" ? Prisma.sql`, observed_state = 'rebooting'` : Prisma.empty;
      return transition(ref, "IN_PROGRESS", Prisma.sql`
        status = 'ACCEPTED', accepted_at = ${now}, aws_request_id = ${safeRequestId(awsRequestId)}${marker}`);
    },
    succeed(ref: Reference, observed?: string) {
      if (ref.action === "EC2_REBOOT" || (ref.action === "RDS_REBOOT" && observed !== "available")) {
        throw new AuditError("TRANSITION_CONFLICT");
      }
      const proof = ref.action === "RDS_REBOOT"
        ? Prisma.sql`AND previous_state = 'available' AND observed_state = 'rebooting' AND accepted_at IS NOT NULL`
        : Prisma.empty;
      return transition(ref, "ACCEPTED", Prisma.sql`
        status = 'SUCCEEDED', completed_at = ${now}, observed_state = ${safeState(observed)}`, proof);
    },
    fail(ref: Reference, expected: Processing, code: FailureCode, observed?: string) {
      checkProcessing(expected);
      if (typeof code !== "string" || !Object.hasOwn(failureMessages, code)) throw new AuditError("INVALID_CONTEXT");
      return transition(ref, expected, Prisma.sql`
        status = 'FAILED', completed_at = ${now}, observed_state = ${safeState(observed)},
        error_code = ${code}, error_message = ${failureMessages[code]}`);
    },
    unknown(ref: Reference, expected: Processing) {
      checkProcessing(expected);
      return transition(ref, expected, Prisma.sql`
        status = 'UNKNOWN', error_code = 'OUTCOME_UNCERTAIN', error_message = 'The outcome could not be verified.'`);
    },
  };
}

export type AuditRepository = ReturnType<typeof createAuditRepository>;
