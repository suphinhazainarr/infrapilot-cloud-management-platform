import { Prisma, type PrismaClient, type ResourceType } from "../../generated/prisma/client.js";
import { AuditAction, AuditOperationStatus } from "../../generated/prisma/enums.js";
import { resourceRef, validResourceId } from "../resources/identity.js";
import { isVerifiedProfile, type ApplicationUser } from "../users/user.middleware.js";
import type { Operation } from "./audit.types.js";
import { uuid } from "./audit.validation.js";

type Row = Operation & { resourceType: ResourceType; awsResourceId: string; updatedAt: Date };
const limit = 50;

// Database-only scope. Do not initialize an AWS client to read persisted receipts.
export function createOperationLookup(getClient: () => Pick<PrismaClient, "$queryRaw">, source: NodeJS.ProcessEnv) {
  const account = source.AWS_EXPECTED_ACCOUNT_ID;
  const region = source.AWS_REGION ?? "us-west-2";
  return async (actor: ApplicationUser, requestId?: string) => {
    if (!isVerifiedProfile(actor) || actor.status !== "ACTIVE" || !account || !/^\d{12}$/.test(account) ||
        region !== "us-west-2" || (requestId !== undefined && !uuid.test(requestId))) {
      throw new Error("Operation lookup unavailable");
    }
    const ec2 = actor.permissions.includes("ec2:read");
    const rds = actor.permissions.includes("rds:read");
    const filter = requestId === undefined
      ? Prisma.sql`o.status IN ('REQUESTED','IN_PROGRESS','ACCEPTED','UNKNOWN')`
      : Prisma.sql`o.request_id = ${requestId}::uuid`;
    // The composite audit FK pins the registration to its immutable provider identity.
    const rows = await getClient().$queryRaw<Row[]>(Prisma.sql`
      SELECT o.request_id AS "requestId", o.action::text AS action, o.status::text AS status,
             o.updated_at AS "updatedAt", m.resource_type::text AS "resourceType",
             m.aws_resource_id AS "awsResourceId"
      FROM public.audit_operations o
      JOIN public.users u ON u.id = o.actor_user_id AND u.status = 'ACTIVE'
      JOIN public.managed_resources m ON m.id = o.managed_resource_id
      JOIN public.user_resource_assignments a ON a.user_id = u.id AND a.resource_id = m.id
      WHERE o.actor_user_id = ${actor.id}::uuid AND ${filter}
        AND m.aws_account_id = ${account} AND m.region = ${region}
        AND EXISTS (
          SELECT 1 FROM public.user_roles ur
          JOIN public.role_permissions rp ON rp.role_id = ur.role_id
          JOIN public.permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = u.id AND (
            (${ec2} AND m.resource_type = 'EC2' AND p.code = 'ec2:read') OR
            (${rds} AND m.resource_type = 'RDS' AND p.code = 'rds:read')))
      ORDER BY o.updated_at DESC, o.request_id DESC LIMIT ${requestId ? 1 : limit + 1}`);
    const operations = rows.slice(0, limit).map(row => {
      const { resourceType, awsResourceId, action, status, updatedAt } = row;
      if (!uuid.test(row.requestId) || !validResourceId(resourceType, awsResourceId) ||
          !Object.values(AuditAction).includes(action) || !action.startsWith(resourceType + "_") ||
          !Object.values(AuditOperationStatus).includes(status) ||
          !(resourceType === "EC2" ? ec2 : rds) ||
          (requestId ? row.requestId !== requestId.toLowerCase() : status === "SUCCEEDED" || status === "FAILED")) {
        throw new Error("Invalid operation receipt");
      }
      return { requestId: row.requestId, resourceType, action, status, updatedAt: updatedAt.toISOString(),
        resourceRef: resourceRef(actor.id, account, region, resourceType, awsResourceId) };
    });
    return { operations, truncated: rows.length > limit };
  };
}

export type OperationLookup = ReturnType<typeof createOperationLookup>;
