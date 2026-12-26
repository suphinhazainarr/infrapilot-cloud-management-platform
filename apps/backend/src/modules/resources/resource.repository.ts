import { createHash } from "node:crypto";
import type { PrismaClient, ResourceType } from "../../generated/prisma/client.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { isVerifiedProfile, type ApplicationUser } from "../users/user.middleware.js";
import { type ResourceIdentity, validResourceId, validScope } from "./identity.js";

export class AssignmentLookupUnavailable extends Error {}

type Row = { awsAccountId: string; region: string; resourceType: ResourceType; awsResourceId: string } | {
  awsAccountId: null; region: null; resourceType: null; awsResourceId: null;
};

// Pass only req.applicationUser from requireApplicationUser. Null means denied, [] means no grants.
export function createAssignmentLookup(getClient: () => Pick<PrismaClient, "$queryRaw">, config: EnabledAwsConfig | { enabled: false }) {
  return async (user: ApplicationUser | undefined, type: ResourceType): Promise<ResourceIdentity[] | null> => {
    const action = type === "EC2" ? "ec2:read" : type === "RDS" ? "rds:read" : null;
    if (!isVerifiedProfile(user)) return null;
    const actor = createHash("sha256").update(user.id).digest("hex");
    function audit(outcome: string) {
      console.info(JSON.stringify({
        time: new Date().toISOString(), actor, action: action ?? "unknown", resource: "assignments", outcome,
      }));
    }
    if (!action || user.status !== "ACTIVE" || !user.permissions.includes(action)) {
      audit("denied");
      return null;
    }
    try {
      if (!config.enabled) {
        // No configured account scope. Never return identities or enable discovery in this mode.
        const [profile] = await getClient().$queryRaw<{ assigned: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM public.user_resource_assignments a
            JOIN public.managed_resources r ON r.id = a.resource_id
            WHERE a.user_id = u.id AND r.resource_type = ${type}::public.resource_type
          ) AS assigned
          FROM public.users u WHERE u.id = ${user.id}::uuid AND u.status = 'ACTIVE'
        `;
        if (!profile) {
          audit("denied");
          return null;
        }
        if (profile.assigned !== false) throw new AssignmentLookupUnavailable();
        audit("allowed");
        return [];
      }
      if (!validScope(config)) throw new AssignmentLookupUnavailable();
      const { expectedAccountId: awsAccountId, region } = config;
      // Keep an active user with no in-scope grants as one all-null row.
      const rows = await getClient().$queryRaw<Row[]>`
        SELECT r.aws_account_id AS "awsAccountId", r.region,
               r.resource_type::text AS "resourceType", r.aws_resource_id AS "awsResourceId"
        FROM public.users u
        LEFT JOIN (public.user_resource_assignments a
          JOIN public.managed_resources r ON r.id = a.resource_id)
          ON a.user_id = u.id AND r.aws_account_id = ${awsAccountId}
          AND r.region = ${region} AND r.resource_type = ${type}::public.resource_type
        WHERE u.id = ${user.id}::uuid AND u.status = 'ACTIVE'
      `;
      if (!rows.length) {
        audit("denied");
        return null;
      }
      const identities = new Map<string, ResourceIdentity>();
      for (const resource of rows) {
        if (rows.length === 1 && resource.awsAccountId === null && resource.region === null &&
            resource.resourceType === null && resource.awsResourceId === null) continue;
        const { awsResourceId } = resource;
        if (resource.awsAccountId !== awsAccountId || resource.region !== region ||
            resource.resourceType !== type || !validResourceId(type, awsResourceId)) {
          throw new AssignmentLookupUnavailable();
        }
        identities.set(awsResourceId, { awsAccountId, region, resourceType: type, awsResourceId });
      }
      audit("allowed");
      return [...identities.values()];
    } catch {
      audit("unavailable");
      throw new AssignmentLookupUnavailable();
    }
  };
}
