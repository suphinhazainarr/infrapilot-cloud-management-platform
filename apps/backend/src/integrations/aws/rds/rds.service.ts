import { DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import type { EnabledAwsConfig } from "../aws.config.js";
import { maxDiscoveryPages, withDiscoveryDeadline } from "../aws.discovery.js";
import { AwsCheckError } from "../aws.errors.js";
import { verifyAwsIdentity } from "../aws.identity.js";
import { mapEligibleRdsInstance } from "./rds.mapper.js";
import type { RdsDiscoveryClients, RdsInstanceDto } from "./rds.types.js";

export async function discoverRdsInstances(
  config: EnabledAwsConfig,
  clients: RdsDiscoveryClients,
): Promise<RdsInstanceDto[]> {
  return withDiscoveryDeadline((signal) => readInventory(config, clients, signal));
}

async function readInventory(
  config: EnabledAwsConfig,
  clients: RdsDiscoveryClients,
  abortSignal: AbortSignal,
): Promise<RdsInstanceDto[]> {
  await verifyAwsIdentity(clients.sts, config.expectedAccountId);

  const instances: RdsInstanceDto[] = [];
  const seenMarkers = new Set<string>();
  let marker: string | undefined;
  for (let page = 0; page < maxDiscoveryPages; page++) {
    abortSignal.throwIfAborted();
    // RDS has no tag filter for this operation. The mapper checks each DBInstance.TagList.
    const command = new DescribeDBInstancesCommand({ MaxRecords: 100, Marker: marker });
    const result = await clients.rds.send(command, { abortSignal });
    abortSignal.throwIfAborted();
    for (const instance of result.DBInstances ?? []) {
      const mapped = mapEligibleRdsInstance(instance, config);
      if (mapped) instances.push(mapped);
    }

    marker = result.Marker;
    if (!marker) return instances;
    if (seenMarkers.has(marker)) break;
    seenMarkers.add(marker);
  }
  throw new AwsCheckError("rdsPagination");
}
