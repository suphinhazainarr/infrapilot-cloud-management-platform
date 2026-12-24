import { DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import type { EnabledAwsConfig } from "../aws.config.js";
import { AwsCheckError } from "../aws.errors.js";
import { verifyAwsIdentity } from "../aws.identity.js";
import { mapEligibleInstance, requiredEc2Tags } from "./ec2.mapper.js";
import type { Ec2DiscoveryClients, Ec2InstanceDto } from "./ec2.types.js";

const maxPages = 100;
const discoveryTimeoutMs = 30_000;

export async function discoverEc2Instances(
  config: EnabledAwsConfig,
  clients: Ec2DiscoveryClients,
): Promise<Ec2InstanceDto[]> {
  // Also bound waits for credential providers that may outlast the SDK's transport timeout.
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new AwsCheckError("timeout");
      controller.abort(error);
      reject(error);
    }, discoveryTimeoutMs);
  });

  try {
    return await Promise.race([readInventory(config, clients, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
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
  for (let page = 0; page < maxPages; page++) {
    abortSignal.throwIfAborted();
    const command = new DescribeInstancesCommand({
      Filters: Object.entries(requiredEc2Tags).map(([key, value]) => ({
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
