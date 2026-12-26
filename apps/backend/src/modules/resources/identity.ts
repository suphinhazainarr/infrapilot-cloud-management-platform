import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import type { ResourceType } from "../../generated/prisma/client.js";

export type ResourceIdentity = {
  readonly awsAccountId: string;
  readonly region: EnabledAwsConfig["region"];
  readonly resourceType: ResourceType;
  readonly awsResourceId: string;
};

export function validResourceId(type: ResourceType, id: unknown): id is string {
  if (typeof id !== "string") return false;
  if (type === "EC2") return /^i-([0-9a-f]{8}|[0-9a-f]{17})$/.test(id);
  return type === "RDS" && /^db-[A-Z0-9]{26}$/.test(id);
}

export function validScope(config: EnabledAwsConfig) {
  return config.enabled === true && config.region === "us-west-2" &&
    typeof config.expectedAccountId === "string" && /^[0-9]{12}$/.test(config.expectedAccountId);
}
