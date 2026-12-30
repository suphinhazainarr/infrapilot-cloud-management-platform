import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { describeRdsTarget } from "../src/integrations/aws/rds/rds.service.js";
import { IneligibleState } from "../src/integrations/aws/lifecycle.js";
import { requireEligible } from "../src/integrations/aws/rds/rds.lifecycle.js";
import { readEnv } from "../src/config/env.js";
import type { Operation } from "../src/modules/audit/audit.types.js";
import type { AcceptedRds, RdsReconciliationRepository } from "../src/modules/audit/audit.reconciliation.repository.js";
import { createRdsReconciliation } from "../src/modules/resources/rds.reconciliation.service.js";
import type { RdsDiscoveryClients } from "../src/integrations/aws/rds/rds.types.js";
import { account, arn, aws, database, immutable, outpost, regionalGroup } from "./rds.fixture.js";

const env = { ...aws, AWS_RDS_RECONCILIATION_ENABLED: "true" };

function fixture(action: AcceptedRds["action"] = "RDS_START") {
  const row: AcceptedRds = {
    action, requestId: randomUUID(), managedResourceId: randomUUID(), actorUserId: randomUUID(),
    dbiResourceId: immutable, ageMs: 0, rebootObserved: false,
  };
  const f = {
    status: "ACCEPTED" as Operation["status"], opens: 0, closed: 0, lists: 0, time: 0, account,
    observed: undefined as string | undefined, commands: [] as unknown[], db: database(),
  };
  function write(ref: AcceptedRds, status: Operation["status"], state?: string): Operation {
    assert.equal(ref, row);
    assert.equal(f.status, "ACCEPTED");
    f.status = status;
    f.observed = state;
    return { requestId: ref.requestId, status, action: ref.action };
  }
  const repo: RdsReconciliationRepository = {
    async list() { f.lists++; return f.status === "ACCEPTED" ? [row] : []; },
    async expire(ref) { return write(ref, "UNKNOWN"); },
    async succeed(ref, state) { return write(ref, "SUCCEEDED", state); },
  };
  const readers: RdsDiscoveryClients = {
    sts: { async send(command) {
      f.commands.push(command);
      return { Account: f.account, Arn: "arn:aws:sts::" + f.account + ":assumed-role/dev/test" };
    } },
    rds: { async send(command) {
      f.commands.push(command);
      return { DBInstances: [f.db] };
    } },
  };
  async function open() {
    f.opens++;
    return { ...readers, destroy() { f.closed++; } };
  }
  const create = (options = readEnv(env)) => createRdsReconciliation(options, repo, open, () => f.time);
  return { row, f, create, readers };
}

test("RDS observation requires explicit configuration and a bounded RDS-specific window", () => {
  assert.equal(readEnv({}).rdsObservationMs, 90 * 60_000);
  const { f, create } = fixture();
  assert.equal(create(readEnv({ ...aws, AWS_LIFECYCLE_ENABLED: "true", AWS_EC2_RECONCILIATION_ENABLED: "true" })), undefined);
  assert.equal(f.opens + f.lists, 0);
  for (const value of ["0", "14", "361", "1.5", "", "90s", " 90", "090"]) {
    assert.throws(() => readEnv({ ...env, AWS_RDS_OBSERVATION_MINUTES: value }));
  }
  for (const change of [{ AWS_PROFILE: "other" }, { AWS_RDS_RECONCILIATION_ENABLED: "1" },
    { AWS_INTEGRATION_ENABLED: "false" }, { NODE_ENV: "production" }]) {
    assert.throws(() => readEnv({ ...env, ...change }));
  }
});

for (const action of ["RDS_START", "RDS_STOP"] as const) {
  test(action + " requires safe placement evidence before recording completion", async () => {
    const { f, create } = fixture(action);
    f.db.DBInstanceStatus = action === "RDS_START" ? "available" : "stopped";
    const observer = create()!;
    for (const value of [outpost, { Arn: " " }]) {
      f.db.DBSubnetGroup = { Subnets: [{ SubnetOutpost: {} }, { SubnetOutpost: value }] };
      await observer.run();
      assert.equal(f.status, "ACCEPTED");
      assert.equal(f.observed, undefined);
    }
    f.db.DBSubnetGroup = regionalGroup();
    await observer.run();
    assert.equal(f.status, "SUCCEEDED");
    assert.equal(f.observed, f.db.DBInstanceStatus);
  });

  test(action + " resumes after restart and follows the immutable ID across a rename", async () => {
    const { f, create, row } = fixture(action);
    row.ageMs = 20 * 60_000;
    f.db.DBInstanceStatus = action === "RDS_START" ? "starting" : "stopping";
    await create()!.run();
    assert.equal(f.status, "ACCEPTED");
    f.db.DBInstanceIdentifier = "renamed";
    f.db.DBInstanceArn = arn + "renamed";
    f.db.DBInstanceStatus = action === "RDS_START" ? "available" : "stopped";
    await create()!.run();
    assert.equal(f.status, "SUCCEEDED");
    assert.equal(f.observed, f.db.DBInstanceStatus);
    assert.equal(f.commands.length, 4);
    for (const [index, command] of f.commands.entries()) {
      if (index % 2 === 0) assert.ok(command instanceof GetCallerIdentityCommand);
      else {
        assert.ok(command instanceof DescribeDBInstancesCommand);
        assert.deepEqual(command.input, { Filters: [{ Name: "dbi-resource-id", Values: [immutable] }] });
      }
    }
    assert.equal(f.closed, 2);
  });
}

test("without command evidence an unrelated reboot cannot complete the request and expiry retains UNKNOWN", async () => {
  const { row, f, create } = fixture();
  Object.assign(row, { action: "RDS_REBOOT" });
  f.db.DBInstanceStatus = "rebooting";
  await create()!.run();
  f.db.DBInstanceStatus = "available";
  await create()!.run();
  assert.equal(f.status, "ACCEPTED");
  row.ageMs = 8_000_000;
  await create()!.run();
  assert.equal(f.opens, 0);
  assert.equal(f.status, "UNKNOWN");
});

test("accepted RDS reboot needs persisted evidence and a later same-ID available read across restart", async () => {
  const { row, f, create } = fixture("RDS_REBOOT");
  row.rebootObserved = true;
  f.db.DBInstanceStatus = "rebooting";
  await create()!.run();
  f.db.DBInstanceStatus = "available";
  f.db.DbiResourceId = "db-" + "B".repeat(26);
  await create()!.run();
  assert.equal(f.status, "ACCEPTED");
  f.db.DbiResourceId = immutable;
  await create()!.run();
  assert.equal(f.status, "SUCCEEDED");
  assert.equal(f.observed, "available");
  assert.ok(f.commands.every(cmd => cmd instanceof GetCallerIdentityCommand || cmd instanceof DescribeDBInstancesCommand));
});

test("failed reboot verification never retries dispatch or reopens UNKNOWN after a deadline", async () => {
  const { row, f, create, readers } = fixture("RDS_REBOOT");
  row.rebootObserved = true;
  readers.rds.send = async () => { throw Error("offline"); };
  await create()!.run();
  assert.equal(f.status, "ACCEPTED");
  row.ageMs = 90 * 60_000;
  await create()!.run();
  await create()!.run();
  assert.equal(f.status, "UNKNOWN");
  assert.equal(f.opens, 1);
});

test("replacement, incorrect ARN, tags, scope and ambiguous pages cannot release the lock", async () => {
  for (const change of [{ DbiResourceId: "db-" + "B".repeat(26) }, { DBInstanceArn: arn + "other" },
    { DBInstanceIdentifier: "wrong" }, { AvailabilityZone: "us-west-1a" }, { TagList: [] }, { MultiAZ: true }]) {
    const { f, create } = fixture("RDS_STOP");
    Object.assign(f.db, change);
    await create()!.run();
    assert.equal(f.status, "ACCEPTED");
  }
  const { f, readers, create } = fixture("RDS_STOP");
  f.account = "2".repeat(12);
  await create()!.run();
  f.account = account;
  readers.rds.send = async () => ({ DBInstances: [f.db], Marker: "more" });
  await create()!.run();
  readers.rds.send = async () => ({ DBInstances: [f.db, f.db] });
  await create()!.run();
  assert.equal(f.status, "ACCEPTED");
});

test("temporary failure waits until the configured deadline then UNKNOWN is never reopened", async () => {
  const { f, row, create, readers } = fixture();
  readers.rds.send = async () => { throw new Error("private"); };
  const settings = readEnv({ ...env, AWS_RDS_OBSERVATION_MINUTES: "45" });
  row.ageMs = settings.rdsObservationMs - 5_000;
  await create(settings)!.run();
  assert.equal(f.status, "ACCEPTED");
  row.ageMs += 5_000;
  await create(settings)!.run();
  await create(settings)!.run();
  assert.equal(f.status, "UNKNOWN");
  assert.equal(f.opens, 1);
});

test("shutdown cancels a pending RDS read, suppresses late writes and prevents overlap", async () => {
  const { create, f, readers } = fixture();
  let signal!: AbortSignal;
  const pending = new Promise<void>(resolve => {
    readers.rds.send = async (_, options) => {
      signal = options.abortSignal;
      resolve();
      return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error())));
    };
  });
  const observer = create()!;
  void observer.run();
  await pending;
  void observer.run();
  await observer.stop();
  await observer.run();
  assert.ok(signal.aborted);
  assert.equal(f.lists, 1);
  assert.equal(f.closed, 1);
  assert.equal(f.status, "ACCEPTED");
});

test("read-only observation evidence cannot authorize dispatch", async () => {
  const { readers } = fixture();
  const config = readEnv(env).aws;
  assert.ok(config.enabled);
  const db = await describeRdsTarget(config, readers, { dbiResourceId: immutable }, new AbortController().signal);
  assert.ok(db);
  assert.throws(() => requireEligible(db, "RDS_START"), IneligibleState);
});
