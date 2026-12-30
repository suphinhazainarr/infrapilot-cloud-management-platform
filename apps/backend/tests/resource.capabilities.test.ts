import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { DescribeInstanceAttributeCommand, DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import { DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import { createCapabilities } from "../src/modules/resources/resource.capabilities.js";
import { createResourceService } from "../src/modules/resources/resource.service.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import type { Role } from "../src/modules/users/permissions.js";
import { outpost, regionalGroup } from "./rds.fixture.js";

const account = "111111111111";
const aws = { enabled: true, expectedAccountId: account, region: "us-west-2", profile: "infrapilot-dev" } as const;
const actor = "11111111-1111-4111-8111-111111111111";
const unknown = { enabled: false, allowedActions: [], busy: null };
const idle = { ...unknown, busy: false };

async function evaluate(type: "EC2" | "RDS", state: string, options: {
  role?: Role; missing?: boolean; disabled?: boolean; noObserver?: boolean; unassigned?: boolean;
  environment?: string; protected?: boolean; unsupported?: boolean; replaced?: boolean; wrongAccount?: boolean;
  wrongRegion?: boolean; status?: string; failure?: boolean; revoked?: boolean; noGrant?: boolean;
  subnetGroup?: unknown;
  rebootApproved?: boolean;
  rdsRebootApproved?: boolean;
} = {}) {
  const id = type === "EC2" ? "i-12345678" : "db-" + "B".repeat(26);
  const req = { user: { id: "test" } } as Request;
  await requireApplicationUser(async () => ({
    id: actor, status: "ACTIVE", roles: [options.role ?? "OPERATOR"],
    permissions: options.missing ? ["ec2:read", "rds:read", "ec2:reboot", "rds:reboot"] :
      ["ec2:read", "rds:read", "ec2:start", "ec2:stop", "rds:start", "rds:stop", "ec2:reboot", "rds:reboot"],
  }))(req, {} as Response, () => {});
  const tags = [{ Key: "ManagedBy", Value: "InfraPilot" },
    { Key: "Environment", Value: options.environment ?? "Development" }];
  const zone = options.wrongRegion ? "us-east-1a" : "us-west-2a";
  const calls: string[] = [];
  const queries: Prisma.Sql[] = [];
  function clients(target: boolean) {
    return {
      destroy() {},
      sts: { async send() {
        const owner = target && options.wrongAccount ? "222222222222" : account;
        return { Account: owner, Arn: "arn:aws:sts::" + owner + ":assumed-role/test/session" };
      } },
      ec2: { async send(command: object) {
        calls.push(command.constructor.name);
        if (command instanceof DescribeInstanceAttributeCommand) {
          return { InstanceId: id, DisableApiStop: { Value: !!options.protected } };
        }
        return { Reservations: [{ OwnerId: account, Instances: [{ Tags: tags, InstanceId: id,
          Placement: { AvailabilityZone: zone }, RootDeviceType: options.unsupported ? "instance-store" : "ebs",
          State: { Name: state, Code: state === "running" ? 16 : 80 } }] }] };
      } },
      rds: { async send(command: object) {
        calls.push(command.constructor.name);
        return { DBInstances: [{ DBInstanceIdentifier: "demo", DBInstanceStatus: state,
          DbiResourceId: target && options.replaced ? "db-" + "C".repeat(26) : id,
          TagList: tags, AvailabilityZone: zone, Engine: "postgres", MultiAZ: false,
          DBSubnetGroup: options.subnetGroup,
          PendingModifiedValues: options.unsupported ? { MultiAZ: true } : undefined,
          DBInstanceArn: "arn:aws:rds:us-west-2:" + account + ":db:demo" }] };
      } },
    };
  }
  const query = async (sql: Prisma.Sql) => {
    queries.push(sql);
    if (options.failure) throw new Error("private SQL failure");
    return options.revoked ? [] : [{ id, start: !options.noGrant, stop: !options.noGrant, reboot: !options.noGrant,
      busy: !!options.status && sql.text.includes("'" + options.status + "'"), actor: "private", requestId: "private" }];
  };
  const open = async () => clients(true);
  const check = createCapabilities({ aws, nodeEnv: "development", lifecycleEnabled: !options.disabled,
    ec2RebootApproved: options.rebootApproved,
    rdsRebootApproved: options.rdsRebootApproved,
    reconciliationEnabled: type !== "EC2" || !options.noObserver,
    rdsReconciliationEnabled: type !== "RDS" || !options.noObserver },
    () => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }),
    { EC2: open, RDS: open } as unknown as Parameters<typeof createCapabilities>[2]);
  const service = createResourceService(aws, async () => options.unassigned ? [] : [{
    resourceType: type, awsAccountId: account, region: aws.region, awsResourceId: id,
  }], (() => clients(false)) as unknown as Parameters<typeof createResourceService>[2], check);
  const result = await service.list(req.applicationUser!, type);
  service.destroy();
  assert.ok(result);
  assert.doesNotMatch(JSON.stringify(result), /"private"|private SQL|requestId|actor|dbiResourceId|awsAccountId/);
  assert.ok(calls.every(name => [DescribeInstancesCommand.name, DescribeInstanceAttributeCommand.name,
    DescribeDBInstancesCommand.name].includes(name)));
  assert.equal(queries.length, result.count ? 1 : 0);
  if (queries.length) {
    const [sql] = queries;
    assert.match(sql.text, /o.managed_resource_id = m.id/);
    assert.match(sql.text, /user_resource_assignments/);
    assert.ok(sql.values.includes(id) && sql.values.includes(actor) && sql.values.includes(account));
    assert.ok(!sql.text.includes(id) && !sql.text.includes(actor));
  }
  return result.resources[0]?.lifecycle;
}

for (const type of ["EC2", "RDS"] as const) {
  const active = type === "EC2" ? "running" : "available";
  test(type + " advertises only supported actions after terminal release", async () => {
    assert.deepEqual(await evaluate(type, active, { role: "ADMIN", status: "SUCCEEDED" }),
      { enabled: true, allowedActions: ["stop"], busy: false });
    assert.deepEqual(await evaluate(type, "stopped", { status: "FAILED" }),
      { enabled: true, allowedActions: ["start"], busy: false });
  });
  test(type + " suppresses actions for either disabled switch, insufficient grants or VIEWER", async () => {
    for (const option of [{ disabled: true }, { noObserver: true }, { missing: true },
      { noGrant: true }, { role: "VIEWER" as const }]) {
      assert.deepEqual(await evaluate(type, active, option), idle);
    }
  });
  test(type + " excludes unassigned ADMIN, production and unknown environments", async () => {
    assert.equal(await evaluate(type, active, { role: "ADMIN", unassigned: true }), undefined);
    for (const environment of ["Production", "Unknown"]) {
      assert.equal(await evaluate(type, active, { environment }), undefined);
    }
  });
  test(type + " preserves reads on audit failure or assignment loss", async () => {
    assert.deepEqual(await evaluate(type, active, { failure: true }), unknown);
    assert.deepEqual(await evaluate(type, active, { revoked: true }), unknown);
  });
  test(type + " withholds actions during every unresolved status", async () => {
    for (const status of ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "UNKNOWN"]) {
      assert.deepEqual(await evaluate(type, active, { status }), { ...idle, busy: true });
    }
  });
  test(type + " rejects uncertain states, unsupported configuration or wrong identity", async () => {
    for (const state of ["stopping", "unknown"]) assert.deepEqual(await evaluate(type, state), idle);
    for (const option of [{ unsupported: true }, { wrongAccount: true }, { wrongRegion: true }]) {
      assert.deepEqual(await evaluate(type, active, option), idle);
    }
  });
}
test("stop protection and RDS name reuse fail closed", async () => {
  assert.deepEqual(await evaluate("EC2", "running", { protected: true }), idle);
  assert.deepEqual(await evaluate("RDS", "available", { replaced: true }), idle);
});

test("even a forced EC2 approval cannot advertise reboot without trusted verification", async () => {
  const options = { rebootApproved: true };
  const both = await evaluate("EC2", "running", options);
  assert.deepEqual(both.allowedActions, ["stop"]);
  assert.deepEqual((await evaluate("EC2", "running", { ...options, protected: true })).allowedActions, []);
  assert.deepEqual((await evaluate("EC2", "stopped", options)).allowedActions, ["start"]);
  assert.deepEqual((await evaluate("RDS", "available", options)).allowedActions, ["stop"]);
  for (const change of [{ noObserver: true }, { noGrant: true }, { disabled: true }, { role: "VIEWER" as const }]) {
    assert.deepEqual(await evaluate("EC2", "running", { ...options, ...change }), idle);
  }
});

test("RDS reboot capability is independent, fresh and scoped to eligible idle databases", async () => {
  const options = { rdsRebootApproved: true };
  const check = (changes = {}) => evaluate("RDS", "available", { ...options, ...changes });
  assert.deepEqual((await check()).allowedActions.sort(), ["reboot","stop"]);
  assert.deepEqual((await check({ missing: true })).allowedActions, ["reboot"]);
  assert.deepEqual((await evaluate("EC2", "running", options)).allowedActions, ["stop"]);
  assert.deepEqual((await evaluate("RDS", "stopped", options)).allowedActions, ["start"]);
  for (const change of [{ disabled: true }, { noObserver: true }, { role: "VIEWER" }, { noGrant: true },
    { unsupported: true }, { replaced: true }, { status: "UNKNOWN" }, { revoked: true }]) {
    assert.deepEqual((await check(change)).allowedActions, []);
  }
});

test("RDS regional subnet placeholders permit only the current action", async () => {
  const subnetGroup = regionalGroup();
  for (const [state, action] of [["available", "stop"], ["stopped", "start"]]) {
    assert.deepEqual(await evaluate("RDS", state, { subnetGroup }),
      { enabled: true, busy: false, allowedActions: [action] });
    assert.deepEqual(await evaluate("RDS", state, { subnetGroup, unsupported: true }), idle);
  }
});

test("one genuine or malformed Outpost among regional subnets suppresses capabilities", async () => {
  for (const value of [outpost, { Arn: "" }, { Arn: null }, { Arn: undefined }, { Arn: 42 },
    { Unknown: true }, null, false, 0, "", "outpost", [], new Date(), Object.create(outpost)]) {
    const subnetGroup = regionalGroup();
    subnetGroup.Subnets[3].SubnetOutpost = value;
    assert.deepEqual(await evaluate("RDS", "available", { subnetGroup }), idle);
  }
});

test("RDS malformed subnet containers cannot authorize an action", async () => {
  for (const subnetGroup of [null, false, [], { Subnets: null }, { Subnets: [] }, { Subnets: {} },
    { Subnets: [null] }, { Subnets: [false] }, { Subnets: [[]] }, { Subnets: Array(1) }]) {
    assert.deepEqual(await evaluate("RDS", "stopped", { subnetGroup }), idle);
  }
});
