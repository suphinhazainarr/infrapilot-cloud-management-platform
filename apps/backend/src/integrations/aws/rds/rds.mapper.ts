import { validResourceId } from "../../../modules/resources/identity.js";
import type { DBInstance } from "@aws-sdk/client-rds";
import type { EnabledAwsConfig } from "../aws.config.js";
import { getEligibleTags } from "../aws.discovery.js";
import type { RdsInstanceDto } from "./rds.types.js";

// DescribeDBInstances can also return Aurora, DocumentDB, Neptune and RDS Custom instances.
const standaloneEngines = new Set([
  "db2-ae", "db2-ce", "db2-se",
  "mariadb", "mysql", "postgres",
  "oracle-ee", "oracle-ee-cdb", "oracle-se2", "oracle-se2-cdb",
  "sqlserver-dev-ee", "sqlserver-ee", "sqlserver-ex", "sqlserver-se", "sqlserver-web",
]);

export function isStandalone(instance: DBInstance): boolean {
  // A Multi-AZ DB instance can have a standby without belonging to a DB cluster.
  // Nonempty StatusInfos indicates a read replica even if the source fields are absent.
  return instance.DBClusterIdentifier === undefined &&
    instance.ReadReplicaSourceDBInstanceIdentifier === undefined &&
    instance.ReadReplicaSourceDBClusterIdentifier === undefined &&
    instance.ReplicaMode === undefined &&
    !instance.StatusInfos?.length &&
    !instance.ReadReplicaDBInstanceIdentifiers?.length &&
    !instance.ReadReplicaDBClusterIdentifiers?.length;
}

export function validDbIdentifier(id: unknown): id is string {
  return typeof id === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(id) && !id.endsWith("-") && !id.includes("--");
}

export function mapEligibleRdsInstance(
  instance: DBInstance,
  config: Pick<EnabledAwsConfig, "region" | "expectedAccountId">,
): RdsInstanceDto | null {
  const { DBInstanceIdentifier: id, DBInstanceArn: arn, Engine: engine, InstanceCreateTime: created } = instance;
  if (!validResourceId("RDS", instance.DbiResourceId) || instance.DBInstanceStatus === "deleted") return null;
  if (!validDbIdentifier(id)) {
    return null;
  }
  if (!engine || !standaloneEngines.has(engine) || !isStandalone(instance)) return null;
  if (arn !== undefined && arn !== `arn:aws:rds:${config.region}:${config.expectedAccountId}:db:${id}`) {
    return null;
  }

  const tags = getEligibleTags(instance.TagList);
  if (!tags) return null;

  return {
    awsAccountId: config.expectedAccountId,
    dbiResourceId: instance.DbiResourceId,
    dbInstanceIdentifier: id,
    dbInstanceArn: arn ?? null,
    engine,
    engineVersion: instance.EngineVersion ?? null,
    dbInstanceClass: instance.DBInstanceClass ?? null,
    status: instance.DBInstanceStatus ?? null,
    region: config.region,
    availabilityZone: instance.AvailabilityZone ?? null,
    allocatedStorageGiB: instance.AllocatedStorage ?? null,
    multiAz: instance.MultiAZ ?? null,
    publiclyAccessible: instance.PubliclyAccessible ?? null,
    instanceCreateTime: created instanceof Date && Number.isFinite(created.getTime()) ? created.toISOString() : null,
    tags: Object.fromEntries(tags),
  };
}
