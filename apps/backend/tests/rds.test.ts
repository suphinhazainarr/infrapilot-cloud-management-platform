import assert from "node:assert/strict";
import { test } from "node:test";
import { DescribeDBInstancesCommand, type DBInstance } from "@aws-sdk/client-rds";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import type { EnabledAwsConfig } from "../src/integrations/aws/aws.config.js";
import { discoverRdsInstances } from "../src/integrations/aws/rds/rds.service.js";
import type { RdsDiscoveryClients } from "../src/integrations/aws/rds/rds.types.js";

const account = "1".repeat(12);
const config: EnabledAwsConfig = {
  enabled: true, region: "us-west-2", profile: "test-profile", expectedAccountId: account,
};
const managed = { Key: "ManagedBy", Value: "InfraPilot" };
const development = { Key: "Environment", Value: "Development" };
const eligible = { DbiResourceId: "db-" + "A".repeat(26), DBInstanceIdentifier: "demo-db", Engine: "postgres", TagList: [managed, development] };
const arn = `arn:aws:rds:us-west-2:${account}:db:demo-db`;

function discover(send: RdsDiscoveryClients["rds"]["send"]) {
  let verified = false;
  return discoverRdsInstances(config, {
    sts: {
      async send(command) {
        assert.ok(command instanceof GetCallerIdentityCommand);
        await Promise.resolve();
        verified = true;
        return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/TestRole/test-session` };
      },
    },
    rds: {
      send(command, options) {
        assert.ok(verified, "RDS was called before STS returned");
        assert.ok(command instanceof DescribeDBInstancesCommand);
        return send(command, options);
      },
    },
  });
}

function discoverRecords(...instances: DBInstance[]) {
  return discover(async () => ({ DBInstances: instances }));
}

test("maps a standalone Multi-AZ RDS instance to the DTO and omits sensitive SDK fields", async () => {
  const result = await discoverRecords({
    ...eligible,
    DBInstanceArn: arn,
    EngineVersion: "16.4",
    DBInstanceClass: "db.t3.micro",
    DBInstanceStatus: "available",
    AvailabilityZone: "us-west-2a",
    AllocatedStorage: 20,
    MultiAZ: true,
    PubliclyAccessible: false,
    InstanceCreateTime: new Date("2026-06-01T01:00:00-07:00"),
    TagList: [...eligible.TagList, { Key: "Team", Value: "QA" }],
    Endpoint: { Address: "private.example.invalid" },
    MasterUsername: "private",
    MasterUserSecret: { SecretArn: "private" },
  });
  assert.deepEqual(result, [{
    awsAccountId: account, dbiResourceId: eligible.DbiResourceId,
    dbInstanceIdentifier: "demo-db",
    dbInstanceArn: arn,
    engine: "postgres",
    engineVersion: "16.4",
    dbInstanceClass: "db.t3.micro",
    status: "available",
    region: "us-west-2",
    availabilityZone: "us-west-2a",
    allocatedStorageGiB: 20,
    multiAz: true,
    publiclyAccessible: false,
    instanceCreateTime: "2026-06-01T08:00:00.000Z",
    tags: { ManagedBy: "InfraPilot", Environment: "Development", Team: "QA" },
  }]);
});

test("uses nulls for missing fields and invalid dates while preserving zero and false", async () => {
  const result = await discoverRecords(eligible, {
    ...eligible, DBInstanceIdentifier: "second", AllocatedStorage: 0, MultiAZ: false,
    InstanceCreateTime: new Date(NaN),
  });
  assert.deepEqual(result[0], {
    awsAccountId: account, dbiResourceId: eligible.DbiResourceId,
    dbInstanceIdentifier: "demo-db", dbInstanceArn: null, engine: "postgres", engineVersion: null,
    dbInstanceClass: null, status: null, region: "us-west-2", availabilityZone: null,
    allocatedStorageGiB: null, multiAz: null, publiclyAccessible: null, instanceCreateTime: null,
    tags: { ManagedBy: "InfraPilot", Environment: "Development" },
  });
  assert.equal(result[1].allocatedStorageGiB, 0);
  assert.equal(result[1].multiAz, false);
  assert.equal(result[1].instanceCreateTime, null);
});

test("accepts only valid RDS identifiers including both length boundaries", async () => {
  const valid = ["a", "b".repeat(63)];
  const invalid = [undefined, "", " ", "1db", "-db", "db-", "a--b", "a_b", "DB", "db ", "a".repeat(64)];
  const records = [...invalid, ...valid].map((DBInstanceIdentifier) => ({ ...eligible, DBInstanceIdentifier }));
  const result = await discoverRecords(...records);
  assert.deepEqual(result.map((db) => db.dbInstanceIdentifier), valid);
});

test("rejects a supplied ARN inconsistent with the verified account, region, type or identifier", async () => {
  const invalid = [
    arn.replace(account, "2".repeat(12)), arn.replace("us-west-2", "us-east-1"),
    arn.replace(":db:", ":cluster:"), arn.replace("demo-db", "other-db"),
  ];
  assert.deepEqual(await discoverRecords(...invalid.map((DBInstanceArn) => ({ ...eligible, DBInstanceArn }))), []);
});

test("requires both exact RDS tags and rejects duplicate keys even with matching values", async () => {
  const invalid = [
    undefined, [], [managed], [development], [{ Key: "ManagedBy" }, development],
    [{ ...managed, Key: "managedby" }, development], [{ ...managed, Value: "infrapilot" }, development],
    [managed, { ...development, Value: "Development " }], [managed, managed, development],
    [{ ...managed, Value: "Other" }, managed, development],
    [managed, development, { ...development, Value: "Production" }],
  ];
  assert.deepEqual(await discoverRecords(...invalid.map((TagList) => ({ ...eligible, TagList }))), []);
});

test("excludes missing or unsupported engines even without a cluster identifier", async () => {
  const engines = [undefined, "", "unknown", "custom-oracle-ee", "aurora-mysql", "aurora-postgresql", "neptune", "docdb"];
  assert.deepEqual(await discoverRecords(...engines.map((Engine) => ({ ...eligible, Engine }))), []);
});

test("excludes cluster members, read replicas and instances with replicas", async () => {
  const associations: DBInstance[] = [
    { DBClusterIdentifier: "cluster" },
    { ReadReplicaSourceDBInstanceIdentifier: "primary" },
    { ReadReplicaSourceDBClusterIdentifier: "cluster" },
    { ReplicaMode: "open-read-only" },
    { StatusInfos: [{ StatusType: "read replication" }] },
    { ReadReplicaDBInstanceIdentifiers: ["replica"] },
    { ReadReplicaDBClusterIdentifiers: ["cluster"] },
  ];
  assert.deepEqual(await discoverRecords(...associations.map((fields) => ({ ...eligible, ...fields }))), []);
});

test("follows RDS markers across empty pages with a shared deadline and no API tag filters", async () => {
  const pages = [
    { DBInstances: [eligible, { ...eligible, DBInstanceIdentifier: "other", TagList: [] }], Marker: "a" },
    { Marker: "b" },
    { DBInstances: [], Marker: "c" },
    { DBInstances: [{
      ...eligible, DBInstanceIdentifier: "last", Engine: "mysql", ReadReplicaDBInstanceIdentifiers: [], StatusInfos: [],
    }] },
  ];
  const markers: (string | undefined)[] = [];
  let deadline: AbortSignal | undefined;
  const result = await discover(async ({ input }, { abortSignal }) => {
    const { Marker, ...parameters } = input;
    assert.deepEqual(parameters, { MaxRecords: 100 });
    assert.ok(abortSignal instanceof AbortSignal);
    deadline ??= abortSignal;
    assert.equal(abortSignal, deadline);
    markers.push(Marker);
    return pages.shift() ?? assert.fail("unexpected extra page");
  });
  assert.deepEqual(markers, [undefined, "a", "b", "c"]);
  assert.deepEqual(result.map((db) => db.dbInstanceIdentifier), ["demo-db", "last"]);
});

test("an empty RDS response produces an empty inventory", async () => {
  assert.deepEqual(await discover(async () => ({})), []);
});

test("rejects a marker cycle without returning partial inventory", async () => {
  const markers = ["a", "b", "a"];
  await assert.rejects(discover(async () => ({
    DBInstances: [eligible],
    Marker: markers.shift() ?? assert.fail("followed a repeated marker"),
  })), { reason: "rdsPagination" });
  assert.equal(markers.length, 0);
});

test("stops at 100 RDS pages even when every marker is unique", async () => {
  let count = 0;
  await assert.rejects(discover(async () => {
    assert.ok(++count <= 100, "exceeded page limit");
    return { Marker: String(count) };
  }), { reason: "rdsPagination" });
  assert.equal(count, 100);
});

test("RDS discovery rejects missing, mutable, malformed and deleted identities", async () => {
  assert.deepEqual(await discoverRecords(
    ...[undefined, "demo-db", arn, "db-short"].map(DbiResourceId => ({ ...eligible, DbiResourceId })),
    { ...eligible, DBInstanceStatus: "deleted" },
  ), []);
});
