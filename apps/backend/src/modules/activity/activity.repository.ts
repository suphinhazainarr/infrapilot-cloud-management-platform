import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { ActivityRow } from "./activity.dto.js";
import type { ActivityFilters } from "./activity.validation.js";

type Scope = { userId: string; account: string; region: string; all: boolean; ec2: boolean; rds: boolean };

// Search exactly the display value. Do not match hidden IDs or rejected snapshots.
const display = Prisma.sql`CASE
  WHEN o.resource_name_snapshot ~ '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$' THEN o.resource_name_snapshot
  ELSE m.resource_type::text || ' ' || right(m.aws_resource_id, 6) END`;

export function createActivityRepository(getClient: () => Pick<PrismaClient, "$queryRaw">) {
  return (scope: Scope, f: ActivityFilters) => {
    const conditions: Prisma.Sql[] = [];
    if (f.resourceType) conditions.push(Prisma.sql`m.resource_type = ${f.resourceType}::public.resource_type`);
    if (f.action) conditions.push(Prisma.sql`split_part(o.action::text, '_', 2) = ${f.action}`);
    if (f.status) conditions.push(Prisma.sql`o.status = ${f.status}::public.audit_operation_status`);
    if (f.search) conditions.push(Prisma.sql`(strpos(lower(${display}), lower(${f.search})) > 0
      OR strpos(o.request_id::text, lower(${f.search})) > 0)`);
    if (f.from) conditions.push(Prisma.sql`o.requested_at >= ${f.from}`);
    if (f.to) conditions.push(Prisma.sql`o.requested_at < ${f.to}`);
    if (f.cursor) conditions.push(Prisma.sql`(o.requested_at, o.request_id) <
      (${f.cursor.requestedAt}, ${f.cursor.requestId}::uuid)`);

    // Recheck current grants and assignments in the same snapshot as the page.
    // The composite FK pins each operation to its registered account and resource.
    return getClient().$queryRaw<ActivityRow[]>(Prisma.sql`
      WITH grants AS (
        SELECT r.name, p.code FROM public.users u
        JOIN public.user_roles ur ON ur.user_id = u.id
        JOIN public.roles r ON r.id = ur.role_id
        JOIN public.role_permissions rp ON rp.role_id = r.id
        JOIN public.permissions p ON p.id = rp.permission_id
        WHERE u.id = ${scope.userId}::uuid AND u.status = 'ACTIVE'
      )
      SELECT o.request_id AS "requestId", ${display} AS "resourceName", m.resource_type::text AS "resourceType",
        o.action::text AS action, o.status::text AS status, o.environment_snapshot AS environment, m.region,
        o.actor_user_id = a.user_id AS own, o.actor_role_snapshot AS roles,
        o.previous_state AS "previousState", o.observed_state AS "observedState",
        o.requested_at AS "requestedAt", o.accepted_at AS "acceptedAt", o.completed_at AS "completedAt"
      FROM public.user_resource_assignments a
      JOIN public.managed_resources m ON m.id = a.resource_id
      JOIN public.audit_operations o ON o.managed_resource_id = m.id
      WHERE a.user_id = ${scope.userId}::uuid AND m.aws_account_id = ${scope.account} AND m.region = ${scope.region}
        AND ${scope.all
          ? Prisma.sql`EXISTS (SELECT 1 FROM grants WHERE name = 'ADMIN' AND code = 'activity:readall')`
          : Prisma.sql`o.actor_user_id = a.user_id AND EXISTS (
              SELECT 1 FROM grants WHERE name IN ('VIEWER','OPERATOR') AND code = 'activity:readown')`}
        AND ((${scope.ec2} AND m.resource_type = 'EC2' AND EXISTS (SELECT 1 FROM grants WHERE code = 'ec2:read'))
          OR (${scope.rds} AND m.resource_type = 'RDS' AND EXISTS (SELECT 1 FROM grants WHERE code = 'rds:read')))
        ${conditions.length ? Prisma.sql`AND ${Prisma.join(conditions, " AND ")}` : Prisma.empty}
      ORDER BY o.requested_at DESC, o.request_id DESC LIMIT ${f.limit + 1}`);
  };
}
