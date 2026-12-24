import { DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import type { EnabledAwsConfig } from "../aws.config.js";
import { maxDiscoveryPages, requiredDiscoveryTags, withDiscoveryDeadline } from "../aws.discovery.js";
import { AwsCheckError } from "../aws.errors.js";
import { verifyAwsIdentity } from "../aws.identity.js";
import { mapEligibleInstance } from "./ec2.mapper.js";
import type { Ec2DiscoveryClients, Ec2InstanceDto } from "./ec2.types.js";

export async function discoverEc2Instances(
  config: EnabledAwsConfig,
  clients: Ec2DiscoveryClients,
): Promise<Ec2InstanceDto[]> {
  return withDiscoveryDeadline((signal) => readInventory(config, clients, signal));
}

async function readInventory(
  config: EnabledAwsConfig,
  clients: Ec2DiscoveryClients,
  abortSignal: AbortSignal,
): Promise<Ec2InstanceDto[]> {
  await verifyAwsIdentity(clients.sts, config.expectedAccountId);

  const instances: Ec2InstanceDto[] = [];
  const seenTokens = new Set<string>();
  let nextToken: string | undefined;
  for (let page = 0; page < maxDiscoveryPages; page++) {
    abortSignal.throwIfAborted();
    const command = new DescribeInstancesCommand({
      Filters: Object.entries(requiredDiscoveryTags).map(([key, value]) => ({
        Name: `tag:${key}`, Values: [value],
      })),
      MaxResults: 100,
      NextToken: nextToken,
    });
    const result = await clients.ec2.send(command, { abortSignal });
    abortSignal.throwIfAborted();
    for (const reservation of result.Reservations ?? []) {
      for (const instance of reservation.Instances ?? []) {
        const mapped = mapEligibleInstance(instance, config.region);
        if (mapped) instances.push(mapped);
      }
    }

    nextToken = result.NextToken;
    if (!nextToken) return instances;
    if (seenTokens.has(nextToken)) break;
    seenTokens.add(nextToken);
  }
  throw new AwsCheckError("pagination");
}
