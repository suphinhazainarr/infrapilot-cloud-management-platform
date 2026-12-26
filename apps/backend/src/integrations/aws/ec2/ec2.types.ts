import type { DescribeInstancesCommand, DescribeInstancesCommandOutput } from "@aws-sdk/client-ec2";
import type { IdentityClient } from "../aws.identity.js";

export interface Ec2DiscoveryClients {
  readonly sts: IdentityClient;
  readonly ec2: {
    send(
      command: DescribeInstancesCommand,
      options: { abortSignal: AbortSignal },
    ): Promise<Pick<DescribeInstancesCommandOutput, "Reservations" | "NextToken">>;
  };
}

export interface Ec2InstanceDto {
  awsAccountId: string;
  instanceId: string;
  name: string | null;
  instanceType: string | null;
  state: string | null;
  region: string;
  availabilityZone: string | null;
  privateIpAddress: string | null;
  launchTime: string | null;
  tags: Record<string, string | null>;
}
