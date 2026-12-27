import { DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import type { EnabledAwsConfig } from "../aws.config.js";
import { maxDiscoveryPages, withDiscoveryDeadline } from "../aws.discovery.js";
import { AwsCheckError } from "../aws.errors.js";
import { verifyAwsIdentity } from "../aws.identity.js";
import { validResourceId, validScope } from "../../../modules/resources/identity.js";
import { mapEligibleRdsInstance, validDbIdentifier } from "./rds.mapper.js";
import type { RdsDiscoveryClients, RdsInstanceDto } from "./rds.types.js";

// Only complete, verified discovery results can serve as audit evidence.
const verified = new WeakSet<RdsInstanceDto>();
const namedTargets = new WeakSet<RdsInstanceDto>();

export function isNamedRdsTarget(item: RdsInstanceDto) {
  return namedTargets.has(item);
}

export function isDiscoveredRds(item: RdsInstanceDto) {
  return verified.has(item);
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function validSubnetPlacement(group: unknown): boolean {
  if (group === undefined) return true;
  if (!plainRecord(group)) return false;
  const subnets = group.Subnets;
  if (subnets === undefined) return true;
  if (!Array.isArray(subnets) || !subnets.length) return false;
  for (const subnet of subnets) {
    if (!plainRecord(subnet)) return false;
    const outpost = subnet.SubnetOutpost;
    // Regional SDK responses can include an empty structure. Any field,
    // even an invalid ARN or an unknown future field, blocks eligibility.
    if (outpost !== undefined && (!plainRecord(outpost) || Reflect.ownKeys(outpost).length !== 0)) return false;
  }
  return true;
}

// Resolve names for dispatch and immutable IDs for observation. Never fall back to a full scan.
export async function describeRdsTarget(config: EnabledAwsConfig, clients: RdsDiscoveryClients,
  target: { identifier: string } | { dbiResourceId: string }, abortSignal: AbortSignal) {
  if (!validScope(config) || config.profile !== "infrapilot-dev") return;
  const byName = "identifier" in target;
  if (byName ? !validDbIdentifier(target.identifier) : !validResourceId("RDS", target.dbiResourceId)) return;
  await verifyAwsIdentity(clients.sts, config.expectedAccountId, abortSignal);
  abortSignal.throwIfAborted();
  const command = new DescribeDBInstancesCommand(byName ? { DBInstanceIdentifier: target.identifier } : {
    Filters: [{ Name: "dbi-resource-id", Values: [target.dbiResourceId] }],
  });
  const result = await clients.rds.send(command, { abortSignal });
  abortSignal.throwIfAborted();
  if (result.Marker !== undefined || result.DBInstances?.length !== 1) return;
  const db = result.DBInstances[0];
  const resource = mapEligibleRdsInstance(db, config);
  if (!resource || !resource.dbInstanceArn || resource.engine !== "postgres" || db.MultiAZ !== false ||
      db.PendingModifiedValues?.DBInstanceIdentifier !== undefined || db.PendingModifiedValues?.MultiAZ === true ||
      db.SecondaryAvailabilityZone !== undefined || db.AutomationMode !== undefined ||
      db.CustomIamInstanceProfile !== undefined || db.DBSystemId !== undefined || db.CustomerOwnedIpEnabled ||
      db.MultiTenant || !validSubnetPlacement(db.DBSubnetGroup) ||
      typeof db.AvailabilityZone !== "string" || !/^us-west-2[a-z]$/.test(db.AvailabilityZone) ||
      (byName ? resource.dbInstanceIdentifier !== target.identifier : resource.dbiResourceId !== target.dbiResourceId)) return;
  // Reject competing case variants of the development scope keys, even
  // though AWS itself treats tag keys as case-sensitive.
  if (Object.keys(resource.tags).some(key => {
    const lower = key.trim().toLowerCase();
    return (lower === "managedby" && key !== "ManagedBy") || (lower === "environment" && key !== "Environment");
  })) return;
  if (byName) namedTargets.add(resource);
  Object.freeze(resource.tags);
  verified.add(Object.freeze(resource));
  return resource;
}

export async function discoverRdsInstances(
  config: EnabledAwsConfig,
  clients: RdsDiscoveryClients,
): Promise<RdsInstanceDto[]> {
  const items = await withDiscoveryDeadline((signal) => readInventory(config, clients, signal));
  if (config.profile === "infrapilot-dev") {
    for (const item of items) {
      Object.freeze(item.tags);
      verified.add(Object.freeze(item));
    }
  }
  return items;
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
