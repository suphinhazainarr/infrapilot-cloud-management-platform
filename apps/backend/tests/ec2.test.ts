import assert from "node:assert/strict";
import { test } from "node:test";
import { DescribeInstancesCommand, type Instance } from "@aws-sdk/client-ec2";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import type { EnabledAwsConfig } from "../src/integrations/aws/aws.config.js";
import { discoverEc2Instances } from "../src/integrations/aws/ec2/ec2.service.js";
import type { Ec2DiscoveryClients } from "../src/integrations/aws/ec2/ec2.types.js";

const account = "1".repeat(12);
const config: EnabledAwsConfig = {
  enabled: true, region: "us-west-2", profile: "test-profile", expectedAccountId: account,
};
const managed = { Key: "ManagedBy", Value: "InfraPilot" };
const development = { Key: "Environment", Value: "Development" };
const eligible = { InstanceId: "i-0123456789abcdef0", Tags: [managed, development] };

function discover(send: Ec2DiscoveryClients["ec2"]["send"]) {
  let verified = false;
  return discoverEc2Instances(config, {
    sts: {
      async send(command) {
        assert.ok(command instanceof GetCallerIdentityCommand);
        await Promise.resolve();
        verified = true;
        return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/TestRole/test-session` };
      },
    },
    ec2: {
      send(command, options) {
        assert.ok(verified, "EC2 was called before STS returned");
        assert.ok(command instanceof DescribeInstancesCommand);
        return send(command, options);
      },
    },
  });
}

function discoverRecords(...instances: Instance[]) {
  return discover(async () => ({ Reservations: [{ Instances: instances }] }));
}

test("maps eligible instances to the application DTO without raw SDK fields", async () => {
  const result = await discoverRecords({
    ...eligible,
    InstanceType: "t3.micro",
    State: { Name: "running", Code: 16 },
    Placement: { AvailabilityZone: "us-west-2a" },
    PrivateIpAddress: "10.0.0.7",
    LaunchTime: new Date("2026-06-01T01:00:00-07:00"),
    Tags: [...eligible.Tags, { Key: "Name", Value: "Demo" }, { Key: "Team", Value: "QA" }],
    ClientToken: "private",
  });
  assert.deepEqual(result, [{
    awsAccountId: account,
    instanceId: eligible.InstanceId,
    name: "Demo",
    instanceType: "t3.micro",
    state: "running",
    region: "us-west-2",
    availabilityZone: "us-west-2a",
    privateIpAddress: "10.0.0.7",
    launchTime: "2026-06-01T08:00:00.000Z",
    tags: { ManagedBy: "InfraPilot", Environment: "Development", Name: "Demo", Team: "QA" },
  }]);
});

test("uses explicit nulls for missing fields and handles incomplete tags and invalid dates", async () => {
  const result = await discoverRecords({
    InstanceId: "i-abcdef12",
    Tags: [...eligible.Tags, {}, { Key: "" }, { Key: "Team" }, { Key: "__proto__", Value: "data" }],
  }, { ...eligible, LaunchTime: new Date(NaN) });
  assert.deepEqual(result[0], {
    awsAccountId: account,
    instanceId: "i-abcdef12",
    name: null,
    instanceType: null,
    state: null,
    region: "us-west-2",
    availabilityZone: null,
    privateIpAddress: null,
    launchTime: null,
    tags: { ManagedBy: "InfraPilot", Environment: "Development", Team: null, ["__proto__"]: "data" },
  });
  assert.equal(result[1].launchTime, null);
});

test("skips missing and malformed instance IDs", async () => {
  const ids = [undefined, "", "  ", "bad-id", "i-0123456", "i-012345678", "i-0000000g", "i-01234567 "];
  assert.deepEqual(await discoverRecords(...ids.map((InstanceId) => ({ ...eligible, InstanceId }))), []);
});

test("independently requires both exact tags and rejects conflicting duplicates", async () => {
  const invalid = [
    undefined, [], [managed], [development], [{ Key: "ManagedBy" }, development],
    [{ Key: "managedby", Value: managed.Value }, development],
    [{ ...managed, Value: "infrapilot" }, development],
    [managed, { ...development, Value: "Development " }],
    [{ ...managed, Value: "Other" }, managed, development],
    [managed, development, { ...development, Value: "Production" }],
  ];
  assert.deepEqual(await discoverRecords(...invalid.map((Tags) => ({ ...eligible, Tags }))), []);
});

test("excludes terminated instances by name or low state byte and keeps stopped instances", async () => {
  const result = await discoverRecords(
    { ...eligible, State: { Name: "terminated" } },
    { ...eligible, InstanceId: "i-11111111", State: { Code: 0x100 + 48 } },
    { ...eligible, InstanceId: "i-22222222", State: { Name: "stopped" } },
  );
  assert.deepEqual(result.map((instance) => instance.instanceId), ["i-22222222"]);
});

test("follows tokens across empty pages and all reservations with the same filters and deadline", async () => {
  const instances = [eligible, { ...eligible, InstanceId: "i-12345678" }];
  const last = { ...eligible, InstanceId: "i-87654321" };
  const pages = [
    { Reservations: [{}, { Instances: instances }, { Instances: [last] }], NextToken: "a" },
    { NextToken: "b" },
    { Reservations: [{ Instances: [{ ...eligible, InstanceId: "i-abcdef12" }] }], NextToken: "c" },
    { Reservations: [] },
  ];
  const tokens: (string | undefined)[] = [];
  let deadline: AbortSignal | undefined;
  const result = await discover(async ({ input }, { abortSignal }) => {
    assert.equal(input.MaxResults, 100);
    assert.deepEqual(new Set(input.Filters), new Set([
      { Name: "tag:ManagedBy", Values: ["InfraPilot"] },
      { Name: "tag:Environment", Values: ["Development"] },
    ]));
    assert.ok(abortSignal instanceof AbortSignal);
    deadline ??= abortSignal;
    assert.equal(abortSignal, deadline);
    tokens.push(input.NextToken);
    return pages.shift() ?? assert.fail("unexpected extra page");
  });
  assert.deepEqual(tokens, [undefined, "a", "b", "c"]);
  assert.deepEqual(result.map((instance) => instance.instanceId), [
    eligible.InstanceId, "i-12345678", "i-87654321", "i-abcdef12",
  ]);
});

test("an empty response produces an empty inventory", async () => {
  assert.deepEqual(await discover(async () => ({})), []);
});

test("rejects a token cycle without returning a partial inventory", async () => {
  const tokens = ["a", "b", "a"];
  await assert.rejects(discover(async () => ({
    Reservations: [{ Instances: [eligible] }],
    NextToken: tokens.shift() ?? assert.fail("followed a repeated token"),
  })), { reason: "pagination" });
  assert.equal(tokens.length, 0);
});

test("stops after 100 pages even if every continuation token is unique", async () => {
  let count = 0;
  await assert.rejects(discover(async () => {
    assert.ok(++count <= 100, "exceeded page limit");
    return { NextToken: String(count) };
  }), { reason: "pagination" });
  assert.equal(count, 100);
});

test("excludes a conflicting EC2 reservation owner after STS verification", async () => {
  const result = await discover(async () => ({
    Reservations: [{ OwnerId: "2".repeat(12), Instances: [eligible] }],
  }));
  assert.deepEqual(result, []);
});
