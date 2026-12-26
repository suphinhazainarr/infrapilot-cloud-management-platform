import { DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import type { EnabledAwsConfig } from "../aws.config.js";
import { maxDiscoveryPages, requiredDiscoveryTags, withDiscoveryDeadline } from "../aws.discovery.js";
import { AwsCheckError } from "../aws.errors.js";
import { verifyAwsIdentity } from "../aws.identity.js";
import { validResourceId, validScope } from "../../../modules/resources/identity.js";
import { mapEligibleInstance } from "./ec2.mapper.js";
import type { Ec2DiscoveryClients, Ec2InstanceDto } from "./ec2.types.js";

// Only complete, verified discovery results can serve as audit evidence.
const verified = new WeakSet<Ec2InstanceDto>();

export function isDiscoveredEc2(item: Ec2InstanceDto) {
  return verified.has(item);
}

function register(item: Ec2InstanceDto) {
  Object.freeze(item.tags);
  verified.add(Object.freeze(item));
}

// Keep lifecycle evidence inside the same trust boundary as inventory discovery.
export async function describeTarget(config: EnabledAwsConfig, clients: Ec2DiscoveryClients,
  instanceId: string, abortSignal: AbortSignal) {
  if (!validScope(config) || config.profile !== "infrapilot-dev" || !validResourceId("EC2", instanceId)) return;
  await verifyAwsIdentity(clients.sts, config.expectedAccountId, abortSignal);
  abortSignal.throwIfAborted();
  const result = await clients.ec2.send(new DescribeInstancesCommand({ InstanceIds: [instanceId] }), { abortSignal });
  abortSignal.throwIfAborted();
  if (result.NextToken !== undefined || result.Reservations?.length !== 1) return;
  const reservation = result.Reservations[0];
  if (reservation.OwnerId !== config.expectedAccountId || reservation.Instances?.length !== 1) return;
  const instance = reservation.Instances[0];
  if (instance.InstanceId !== instanceId || !/^us-west-2[a-z]$/.test(instance.Placement?.AvailabilityZone ?? "")) return;
  const resource = mapEligibleInstance(instance, config.region, reservation.OwnerId);
  if (!resource) return;
  register(resource);
  return { resource, instance };
}

export async function discoverEc2Instances(
  config: EnabledAwsConfig,
  clients: Ec2DiscoveryClients,
): Promise<Ec2InstanceDto[]> {
  const items = await withDiscoveryDeadline((signal) => readInventory(config, clients, signal));
  if (config.profile === "infrapilot-dev") {
    items.forEach(register);
  }
  return items;
}

async function readInventory(
  config: EnabledAwsConfig,
  clients: Ec2DiscoveryClients,
  abortSignal: AbortSignal,
): Promise<Ec2InstanceDto[]> {
  await verifyAwsIdentity(clients.sts, config.expectedAccountId, abortSignal);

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
      if (reservation.OwnerId !== undefined && reservation.OwnerId !== config.expectedAccountId) continue;
      for (const instance of reservation.Instances ?? []) {
        const mapped = mapEligibleInstance(instance, config.region, config.expectedAccountId);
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
