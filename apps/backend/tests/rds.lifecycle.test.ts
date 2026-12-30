import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import {
  DescribeDBInstancesCommand, RDSClient, RDSServiceException, RebootDBInstanceCommand,
  StartDBInstanceCommand, StopDBInstanceCommand,
} from "@aws-sdk/client-rds";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { readEnv } from "../src/config/env.js";
import { mutationTransport } from "../src/integrations/aws/aws.clients.js";
import type { RdsLifecycleClients } from "../src/integrations/aws/rds/rds.lifecycle.js";
import { createRdsLifecycleService } from "../src/modules/resources/rds.lifecycle.service.js";
import { env, first, keySet, token } from "./auth.fixture.js";
import { httpFixture, mockAudit } from "./lifecycle.fixture.js";
import { account, arn, aws, database, identifier, immutable, outpost, regionalGroup } from "./rds.fixture.js";

const path = "rds/" + identifier;
type Mutation = StartDBInstanceCommand | StopDBInstanceCommand | RebootDBInstanceCommand;

async function fixture(t: TestContext, active = true, reconcile = true, reboot = false) {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  t.mock.method(console, "info", () => {});
  const mock = mockAudit("RDS", immutable, account, ["rds:start", "rds:stop", "rds:reboot"]);
  const { state, repo, events } = mock;
  const db = database();
  const mutations: Mutation[] = [];
  const descriptions: DescribeDBInstancesCommand[] = [];
  const providerId = randomUUID();
  const $metadata = { httpStatusCode: 200, requestId: providerId, attempts: 1 };
  const options = readEnv({ ...env, ...aws, AWS_LIFECYCLE_ENABLED: String(active), AWS_RDS_REBOOT_ENABLED: String(reboot),
    AWS_RDS_RECONCILIATION_ENABLED: String(reconcile), AWS_EC2_RECONCILIATION_ENABLED: "true" });
  const service = createRdsLifecycleService(options, repo, async () => {
    state.factories++;
    return {
      destroy() { state.destroyed++; },
      sts: { async send() {
        events.push("sts");
        return { Account: state.stsAccount, Arn: "arn:aws:sts::" + state.stsAccount + ":assumed-role/test/session" };
      } },
      rds: { async send(command: DescribeDBInstancesCommand) {
        descriptions.push(command);
        events.push("describe");
        if (events.includes("IN_PROGRESS")) state.change();
        return { DBInstances: [db] };
      } },
      mutation: { async send(command: Mutation, options: { abortSignal: AbortSignal }) {
        mutations.push(command);
        events.push("dispatch");
        if (!options.abortSignal) throw new Error("missing deadline");
        if (state.response === "reject") throw new RDSServiceException({
          name: "InvalidDBInstanceStateFault", $fault: "client", $metadata: { ...$metadata, httpStatusCode: 400 },
          message: "private rejection",
        });
        if (state.response === "timeout") throw Object.assign(new Error("private timeout"), { name: "TimeoutError" });
        if (state.response === "network") throw new TypeError("private connection reset");
        if (state.response === "malformed") return { $metadata };
        if (state.response === "server") return { $metadata: { ...$metadata, httpStatusCode: 500 } };
        const DBInstanceStatus = command instanceof StartDBInstanceCommand ? "starting" :
          command instanceof StopDBInstanceCommand ? "stopping" : "rebooting";
        return { $metadata, DBInstance: {
          ...db, DBInstanceStatus: state.response === "state" ? "available" : DBInstanceStatus,
          DbiResourceId: state.response === "wrong" ? "db-" + "B".repeat(26) : immutable,
          DBInstanceArn: state.response === "arn" ? arn + "other" : db.DBInstanceArn,
        } };
      } },
    } as unknown as RdsLifecycleClients;
  });
  const http = await httpFixture(t, mock, options, path, undefined, service);
  return { ...http, state, events, db, descriptions, mutations, providerId };
}

test("the mutation SDK configuration makes one attempt even on a retryable transport error", async () => {
  let attempts = 0;
  const client = new RDSClient({
    ...mutationTransport, region: "us-west-2",
    credentials: { accessKeyId: "offline", secretAccessKey: "offline" },
    requestHandler: {
      async handle() {
        attempts++;
        throw Object.assign(new Error("offline"), { name: "TimeoutError" });
      },
    },
  });
  try {
    assert.equal(await client.config.maxAttempts(), 1);
    await assert.rejects(client.send(new RebootDBInstanceCommand({ DBInstanceIdentifier: identifier })), { name: "TimeoutError" });
    assert.equal(attempts, 1);
  } finally {
    client.destroy();
  }
});

test("disabled routes require authentication without initializing AWS or creating records", async t => {
  const { post, state } = await fixture(t, false);
  await post(401, { jwt: "" });
  await post(401, { jwt: "invalid" });
  await post(401, { jwt: token({ token_use: "id" }) });
  await post(503);

  await post(404, { path: path + "/delete" });
  assert.equal(state.factories, 0);
  assert.equal(state.keys.size, 0);
});

test("strict JSON, UUIDv4, duplicate header, path and query validation", async t => {
  const { post, state } = await fixture(t);
  for (const key of [null, "bad", "00000000-0000-1000-8000-000000000001", [randomUUID(), randomUUID()]]) {
    await post(400, { key });
  }
  for (const body of ["", "{}", "null", "{", '{"confirmed":false}', '{"confirmed":"true"}',
    '{"confirmed":false,"confirmed":true}', ...["actor", "role", "environment", "region", "account", "Force",
      "ForceFailover", "DBSnapshotIdentifier", "DbiResourceId", "DBInstanceArn", "DBInstanceIdentifier"].map(key => JSON.stringify({ confirmed: true, [key]: true }))]) {
    await post(400, { body });
  }
  for (const id of ["a--b", "-db", "DB", "db-", "123", "a".repeat(64), immutable]) {
    await post(400, { path: "rds/" + id + "/start" });
  }
  await post(400, { path: path + "/start?force=true" });
  await post(400, { type: "text/plain" });
  await post(413, { body: " ".repeat(102401) });
  assert.equal(state.factories, 0);
});

test("disabled, viewer, missing permission and unassigned ADMIN denied before mutation", async t => {
  const { post, state } = await fixture(t);
  state.status = "DISABLED";
  await post(403);
  state.status = "ACTIVE";
  state.roles = ["VIEWER"];
  await post(403);
  state.roles = ["ADMIN"];
  state.permissions = ["rds:stop"];
  await post(403);
  state.permissions = ["rds:start"];
  assert.equal(state.factories, 0);
  state.assigned = false;
  await post(404);
  assert.equal(state.factories, 1);
  assert.equal(state.keys.size, 0);
});


for (const action of ["start", "stop", "reboot"]) {
  test(action + " sends only the verified name once and reauthorizes the replay", async t => {
    const { post, db, state, descriptions, events, mutations, providerId } = await fixture(t, true, true, action === "reboot");
    db.DBInstanceStatus = action === "start" ? "stopped" : "available";
    const input = { path: path + "/" + action, key: randomUUID() };
    const result = await post(202, input);
    assert.deepEqual(result, { requestId: state.keys.get(input.key)?.requestId, dbInstanceIdentifier: identifier,
      action: "RDS_" + action.toUpperCase(), status: "ACCEPTED" });
    assert.equal(state.provider, providerId);
    assert.equal(state.evidence, action === "reboot" ? "rebooting" : undefined);
    assert.deepEqual(events, ["sts", "describe", "authorize", "authorize", "REQUESTED", "authorize",
      "IN_PROGRESS", "sts", "describe", "authorize", "dispatch", "ACCEPTED"]);
    assert.equal(descriptions.length, 2);
    for (const command of descriptions) {
      assert.ok(command instanceof DescribeDBInstancesCommand);
      assert.deepEqual(command.input, { DBInstanceIdentifier: identifier });
    }
    const Command = action === "start" ? StartDBInstanceCommand : action === "stop" ? StopDBInstanceCommand : RebootDBInstanceCommand;
    assert.ok(mutations[0] instanceof Command);
    assert.deepEqual(mutations[0].input, { DBInstanceIdentifier: identifier });
    db.DBInstanceStatus = "modifying";
    assert.deepEqual(await post(200, input), result);
    await post(409, { key: input.key, path: path + "/" + (action === "start" ? "stop" : "start") });
    state.assigned = false;
    assert.deepEqual(await post(404, input), { error: "Resource unavailable" });
    assert.equal(mutations.length, 1);
  });
}

test("exact AWS scope, current name, ARN, immutable assignment and development tags required", async t => {
  const { post, state, db, mutations } = await fixture(t);
  state.stsAccount = "2".repeat(12);
  await post(503);
  state.stsAccount = account;
  const [managed, dev] = db.TagList!;
  for (const change of [
    { AvailabilityZone: "us-east-1a" }, { DBInstanceIdentifier: "replacement", DBInstanceArn: arn + "replacement" },
    { DBInstanceArn: undefined }, { DBInstanceArn: arn + "other" }, { DbiResourceId: undefined },
    { DbiResourceId: "db-" + "B".repeat(26) }, { TagList: [] }, { TagList: [managed] },
    { TagList: [managed, dev, { Key: "environment", Value: "Production" }] },
    { TagList: [managed, dev, dev] }, { TagList: [managed, dev, { ...dev, Value: "Production" }] },
    { TagList: [managed, { ...dev, Value: "Production" }] },
  ]) {
    Object.assign(db, database(), change);
    await post(404);
  }
  assert.equal(state.keys.size + mutations.length, 0);
});

test("only standalone Single-AZ PostgreSQL in the exact source state qualifies", async t => {
  const { post, state, db, mutations } = await fixture(t);
  for (const change of [
    { Engine: "aurora-postgresql" }, { Engine: "custom-oracle-ee" }, { Engine: "mysql" },
    { MultiAZ: true }, { MultiAZ: undefined }, { DBClusterIdentifier: "cluster" },
    { AutomationMode: "full" }, { ReadReplicaSourceDBInstanceIdentifier: "primary" },
    { ReadReplicaSourceDBClusterIdentifier: "cluster" }, { ReadReplicaDBInstanceIdentifiers: ["replica"] },
    { ReadReplicaDBClusterIdentifiers: ["replica"] }, { StatusInfos: [{}] },
    { PendingModifiedValues: { DBInstanceIdentifier: "renamed" } },
  ]) {
    Object.assign(db, change);
    await post(404);
    for (const field of Object.keys(change)) Reflect.deleteProperty(db, field);
    Object.assign(db, database());
  }
  for (const status of ["starting", "stopping", "rebooting", "creating", "modifying", "backing-up", undefined]) {
    db.DBInstanceStatus = status;
    for (const action of ["start", "stop"]) await post(409, { path: path + "/" + action });
  }
  assert.equal(state.keys.size + mutations.length, 0);
});

for (const revoked of ["assignment", "replacement", "rename", "role", "profile", "state", "tags", "dependency"]) {
  test("post-claim " + revoked + " change records a pre-dispatch failure", async t => {
    const { state, post, db, mutations } = await fixture(t);
    state.change = () => {
      if (revoked === "assignment") state.assigned = false;
      if (revoked === "role") {
        state.roles = ["VIEWER"];
        state.permissions = ["rds:read"];
      }
      if (revoked === "profile") state.status = "DISABLED";
      if (revoked === "state") db.DBInstanceStatus = "available";
      if (revoked === "tags") db.TagList = [];
      if (revoked === "replacement") db.DbiResourceId = "db-" + "B".repeat(26);
      if (revoked === "rename") {
        db.DBInstanceIdentifier = "renamed";
        db.DBInstanceArn = arn + "renamed";
      }
      if (revoked === "dependency") throw new Error("private AWS failure");
    };
    const key = randomUUID();
    const result = await post(revoked === "role" ? 403 : revoked === "state" ? 409 : revoked === "dependency" ? 503 : 404, { key });
    assert.equal(result.requestId, state.keys.get(key)?.requestId);
    assert.equal(state.keys.get(key)?.status, "FAILED");
    assert.equal(mutations.length, 0);
  });
}

test("four empty Outpost objects pass both Stop preflights with one mocked dispatch", async t => {
  const { post, db, descriptions, mutations } = await fixture(t);
  db.DBInstanceStatus = "available";
  db.DBSubnetGroup = regionalGroup();
  await post(202, { path: path + "/stop" });
  assert.equal(descriptions.length, 2);
  assert.equal(mutations.length, 1);
  assert.ok(mutations[0] instanceof StopDBInstanceCommand);
});

test("Outpost placement discovered after claim blocks dispatch", async t => {
  const { post, db, state, mutations } = await fixture(t);
  const group = regionalGroup();
  db.DBSubnetGroup = group;
  state.change = () => { group.Subnets[2].SubnetOutpost = outpost; };
  const key = randomUUID();
  await post(404, { key });
  assert.equal(state.keys.get(key)?.status, "FAILED");
  assert.equal(mutations.length, 0);
});

test("regional placeholders cannot override malformed or nonregional placement", async t => {
  const { post, db, state, mutations } = await fixture(t);
  db.DBSubnetGroup = regionalGroup();
  for (const zone of [undefined, ["us-west-2a"], "us-west-2-lax-1a", "us-east-1a"]) {
    Object.assign(db, { AvailabilityZone: zone });
    await post(404);
  }
  assert.equal(state.keys.size, 0);
  assert.equal(mutations.length, 0);
});

test("malformed Outpost ARN prevents even the initial reservation", async t => {
  const { post, db, state, mutations } = await fixture(t);
  db.DBSubnetGroup = { Subnets: [{ SubnetOutpost: { Arn: "" } }] };
  await post(404);
  assert.equal(state.keys.size, 0);
  assert.equal(mutations.length, 0);
});

test("insert and claim failures prevent dispatch", async t => {
  const { post, state, mutations } = await fixture(t);
  state.failure = "insert";
  await post(503);
  assert.equal(state.keys.size, 0);
  state.failure = "IN_PROGRESS";
  const key = randomUUID();
  await post(503, { key });
  assert.equal(state.keys.get(key)?.status, "REQUESTED");
  await post(200, { key });
  assert.equal(mutations.length, 0);
});

for (const sameKey of [true, false]) {
  test("concurrent inserts for a single target dispatch once, same key = " + sameKey, async t => {
    const { post, state, mutations, statuses } = await fixture(t);
    // Both calls must reach INSERT before either mock transaction can win.
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const timeout = setTimeout(release, 5_000);
    t.after(() => clearTimeout(timeout));
    let count = 0;
    state.beforeInsert = async () => {
      if (++count === 2) release();
      await barrier;
    };
    const key = randomUUID();
    const expected = sameKey ? [200, 202] : [202, 409];
    await Promise.all([post(expected, { key }), post(expected, { key: sameKey ? key : randomUUID() })]);
    assert.equal(count, 2);
    assert.deepEqual(statuses.sort(), expected);
    assert.equal((await post(409)).error, "Operation conflict");
    assert.equal(mutations.length, 1);
    assert.equal(state.keys.size, 1);
  });
}

test("RDS reboot rejects revoked access, failover, production and unsupported databases", async t => {
  const { state, db, post, mutations } = await fixture(t, true, true, true);
  const input = { path: path + "/reboot" };
  await post(400, { ...input, body: '{"confirmed":true,"ForceFailover":true}' });
  await post(400, { ...input, key: null });
  state.status = "DISABLED";
  await post(403, input);
  state.status = "ACTIVE";
  state.permissions = ["rds:stop"];
  await post(403, input);
  state.permissions = ["rds:reboot"];
  state.assigned = false;
  await post(404, input);
  state.assigned = true;
  for (const status of ["stopped", "starting", "rebooting", "modifying"]) {
    db.DBInstanceStatus = status;
    await post(409, input);
  }
  for (const change of [{ MultiAZ: true }, { DBClusterIdentifier: "cluster" }, { Engine: "mysql" },
    { TagList: [database().TagList![0], { Key: "Environment", Value: "Production" }] }]) {
    Object.assign(db, database(), { DBInstanceStatus: "available" }, change);
    await post(404, input);
    delete db.DBClusterIdentifier;
  }
  Object.assign(db, database(), { DBInstanceStatus: "available" });
  state.change = () => { state.assigned = false; };
  await post(404, input);
  assert.equal(state.code, "AUTHORIZATION_REVOKED");
  assert.equal(mutations.length, 0);
});

for (const scenario of ["reject", "wrong", "arn", "state", "timeout", "malformed"]) {
  test("RDS reboot handles " + scenario + " without replaying the command", async t => {
    const { state, db, post, mutations } = await fixture(t, true, true, true);
    db.DBInstanceStatus = "available";
    state.response = scenario;
    const input = { path: path + "/reboot", key: randomUUID() };
    const denied = scenario === "reject";
    const receipt = await post(denied ? 409 : 503, input);
    assert.equal(receipt.status, denied ? "FAILED" : "UNKNOWN");
    assert.equal((await post(200, input)).status, receipt.status);
    if (!denied) await post(409, { path: path + "/stop" });
    assert.equal(mutations.length, 1);
    assert.equal(state.evidence, undefined);
  });
}

test("concurrent RDS reboot intents reserve one dispatch", async t => {
  const { state, db, post, mutations, statuses } = await fixture(t, true, true, true);
  db.DBInstanceStatus = "available";
  let release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  const timeout = setTimeout(release, 3000);
  t.after(() => clearTimeout(timeout));
  let arrivals = 0;
  state.beforeInsert = async () => { if (++arrivals === 2) release(); await both; };
  const submit = () => post([202,409], { path: path + "/reboot" });
  await Promise.all([submit(), submit()]);
  assert.deepEqual(statuses.sort(), [202,409]);
  assert.equal(mutations.length, 1);
});

test("Reboot remains disabled after authentication and permission checks", async t => {
  const { state, post, mutations } = await fixture(t);
  const input = { path: path + "/reboot" };
  await post(401, { ...input, jwt: "" });
  assert.deepEqual(await post(503, input), { error: "Lifecycle disabled" });
  state.permissions = [];
  await post(403, input);
  assert.equal(state.keys.size, 0);
  assert.equal(state.factories, 0);
  assert.equal(mutations.length, 0);
});

for (const action of ["start", "stop"]) {
  test(action + " requires this provider's observer even when the other is enabled", async t => {
    const { state, post, mutations } = await fixture(t, true, false);
    assert.deepEqual(await post(503, { path: path + "/" + action }), { error: "Lifecycle disabled" });
    assert.equal(state.keys.size, 0);
    assert.equal(state.factories, 0);
    assert.equal(mutations.length, 0);
  });
}

test("definitive provider rejection is FAILED and a terminal replay does not dispatch", async t => {
  const { post, state, mutations } = await fixture(t);
  state.response = "reject";
  const key = randomUUID();
  const rejected = await post(409, { key });
  assert.equal(rejected.status, "FAILED");
  assert.equal(state.code, "AWS_REJECTED");
  assert.equal((await post(200, { key })).status, "FAILED");
  assert.equal(mutations.length, 1);
});

for (const scenario of ["network", "timeout", "malformed", "wrong", "arn", "state", "server"]) {
  test(scenario + " after dispatch is UNKNOWN, retains the slot and never retries", async t => {
    const { post, state, mutations } = await fixture(t);
    state.response = scenario;
    const key = randomUUID();
    const result = await post(503, { key });
    assert.equal(result.status, "UNKNOWN");
    assert.match(String(result.error), /Do not retry/);
    assert.equal((await post(200, { key })).status, "UNKNOWN");
    await post(409);
    assert.equal(mutations.length, 1);
  });
}

test("a lost acceptance write reports uncertainty with correlation, never definitive failure", async t => {
  const { post, state, mutations } = await fixture(t);
  state.failure = "ACCEPTED";
  const key = randomUUID();
  const response = await post(503, { key });
  assert.deepEqual(response, { requestId: state.keys.get(key)?.requestId, error: "Outcome uncertain. Do not retry." });
  assert.equal((await post(200, { key })).status, "IN_PROGRESS");
  assert.equal(mutations.length, 1);
});
