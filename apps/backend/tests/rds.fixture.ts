import type { DBInstance } from "@aws-sdk/client-rds";

export const account = "1".repeat(12);
export const identifier = "demo-pg";
export const immutable = "db-" + "A".repeat(26);
export const arn = "arn:aws:rds:us-west-2:" + account + ":db:";
// Synthetic version of the four empty SDK objects seen during Gate A.
export function regionalGroup() {
  return { Subnets: Array.from({ length: 4 }, () => ({ SubnetOutpost: {} })) };
}

export const outpost = { Arn: "arn:aws:outposts:us-west-2:" + account + ":outpost/op-0123456789abcdef0" };

export const aws = {
  AWS_INTEGRATION_ENABLED: "true", AWS_PROFILE: "infrapilot-dev", AWS_EXPECTED_ACCOUNT_ID: account,
};

export function database(): DBInstance {
  return {
    DBInstanceIdentifier: identifier, DbiResourceId: immutable, DBInstanceArn: arn + identifier,
    MultiAZ: false, AvailabilityZone: "us-west-2a", Engine: "postgres", DBInstanceStatus: "stopped",
    TagList: [{ Key: "ManagedBy", Value: "InfraPilot" }, { Key: "Environment", Value: "Development" }],
  };
}
