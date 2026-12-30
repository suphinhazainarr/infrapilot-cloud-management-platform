import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { AuditError } from "./audit.errors.js";
import { createAuditRepository } from "./audit.repository.js";
import type { Reference } from "./audit.types.js";

export type AcceptedEc2 = Reference & {
  action: "EC2_START" | "EC2_STOP" | "EC2_REBOOT";
  instanceId: string;
  ageMs: number;
};

export type AcceptedRds = Reference & {
  action: "RDS_START" | "RDS_STOP" | "RDS_REBOOT";
  rebootObserved: boolean;
  dbiResourceId: string;
  ageMs: number;
};

export const batchSize = 4;

type Client = () => Pick<PrismaClient, "$queryRaw">;

function repository<Row extends AcceptedEc2 | AcceptedRds, State extends string>(getClient: Client,
  projection: Prisma.Sql, eligible: Prisma.Sql) {
  const audit = createAuditRepository(getClient);
  return {
    async list(config: EnabledAwsConfig, after?: string) {
      // The composite FK pins all four AWS identity fields to this registration.
      // accept() sets updated_at = accepted_at. No in-place progress writes are allowed.
      try {
        return await getClient().$queryRaw<Row[]>(Prisma.sql`
          SELECT a.request_id AS "requestId", a.actor_user_id AS "actorUserId",
                 a.managed_resource_id AS "managedResourceId", a.action::text AS action,
                 ${projection},
                 (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - a.updated_at)) * 1000)::float8 AS "ageMs"
          FROM public.audit_operations a
          JOIN public.managed_resources m ON m.id = a.managed_resource_id
          WHERE a.status = 'ACCEPTED' AND ${eligible} AND m.aws_account_id = ${config.expectedAccountId}
            AND m.region = ${config.region}
            ${after ? Prisma.sql`AND a.request_id > ${after}::uuid` : Prisma.empty}
          ORDER BY a.request_id LIMIT ${batchSize}
        `);
      } catch {
        throw new AuditError("AUDIT_UNAVAILABLE");
      }
    },
    succeed: (row: Row, observed: State) => audit.succeed(row, observed),
    expire: (row: Row) => audit.unknown(row, "ACCEPTED"),
  };
}

// Execution flags only gate new requests. Accepted work must survive a restart with the flags off.
export function createReconciliationRepository(getClient: Client) {
  return repository<AcceptedEc2, "running" | "stopped">(getClient, Prisma.sql`m.aws_resource_id AS "instanceId"`,
    Prisma.sql`a.action IN ('EC2_START', 'EC2_STOP', 'EC2_REBOOT') AND m.resource_type = 'EC2'`);
}

export function createRdsReconciliationRepository(getClient: Client) {
  return repository<AcceptedRds, "available" | "stopped">(getClient, Prisma.sql`
    m.aws_resource_id AS "dbiResourceId",
    (a.previous_state = 'available' AND a.observed_state = 'rebooting') IS TRUE AS "rebootObserved"`,
    Prisma.sql`a.action IN ('RDS_START', 'RDS_STOP', 'RDS_REBOOT') AND m.resource_type = 'RDS'`);
}

export type RdsReconciliationRepository = ReturnType<typeof createRdsReconciliationRepository>;
export type ReconciliationRepository = ReturnType<typeof createReconciliationRepository>;
