import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { requiredDiscoveryTags } from "../../integrations/aws/aws.discovery.js";
import type { Ec2InstanceDto } from "../../integrations/aws/ec2/ec2.types.js";
import type { RdsInstanceDto } from "../../integrations/aws/rds/rds.types.js";
import { type ResourceIdentity, validResourceId, validScope } from "./identity.js";

export function eligibleInScope(config: EnabledAwsConfig, item: Ec2InstanceDto | RdsInstanceDto) {
  return item.awsAccountId === config.expectedAccountId && item.region === config.region &&
    Object.entries(requiredDiscoveryTags).every(([key, value]) => item.tags?.[key] === value) &&
    ("instanceId" in item ? item.state !== "terminated" : item.status !== "deleted");
}

// Accept only DTOs from STS-verified discovery. The mappers enforce service-specific eligibility.
export function filterAssigned<T extends Ec2InstanceDto | RdsInstanceDto>(
  config: EnabledAwsConfig,
  assignments: readonly ResourceIdentity[],
  discovered: readonly T[],
): T[] {
  if (!validScope(config) || !assignments.length) return [];
  const ids = { EC2: new Set<string>(), RDS: new Set<string>() };
  for (const { awsAccountId, region, resourceType, awsResourceId } of assignments) {
    if (awsAccountId !== config.expectedAccountId || region !== config.region ||
        !validResourceId(resourceType, awsResourceId)) return [];
    ids[resourceType].add(awsResourceId);
  }
  return discovered.filter(item => eligibleInScope(config, item) &&
    ("instanceId" in item ? ids.EC2.has(item.instanceId) : ids.RDS.has(item.dbiResourceId)));
}
