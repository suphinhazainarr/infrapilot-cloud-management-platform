import type { DescribeDBInstancesCommand, DescribeDBInstancesCommandOutput } from "@aws-sdk/client-rds";
import type { IdentityClient } from "../aws.identity.js";

export interface RdsDiscoveryClients {
  readonly sts: IdentityClient;
  readonly rds: {
    send(
      command: DescribeDBInstancesCommand,
      options: { abortSignal: AbortSignal },
    ): Promise<Pick<DescribeDBInstancesCommandOutput, "DBInstances" | "Marker">>;
  };
}

export interface RdsInstanceDto {
  awsAccountId: string;
  dbiResourceId: string;
  dbInstanceIdentifier: string;
  dbInstanceArn: string | null;
  engine: string;
  engineVersion: string | null;
  dbInstanceClass: string | null;
  status: string | null;
  region: string;
  availabilityZone: string | null;
  allocatedStorageGiB: number | null;
  multiAz: boolean | null;
  publiclyAccessible: boolean | null;
  instanceCreateTime: string | null;
  tags: Record<string, string | null>;
}
