import type { DBInstance } from "@aws-sdk/client-rds";

export const account = "1".repeat(12);
export const identifier = "demo-pg";
export const immutable = "db-" + "A".repeat(26);
export const arn = "arn:aws:rds:us-west-2:" + account + ":db:";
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
