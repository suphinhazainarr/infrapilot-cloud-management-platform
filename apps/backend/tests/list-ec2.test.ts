import assert from "node:assert/strict";
import { test } from "node:test";
import type { Instance } from "@aws-sdk/client-ec2";
import { AwsCheckError } from "../src/integrations/aws/aws.errors.js";
import type { Ec2DiscoveryClients } from "../src/integrations/aws/ec2/ec2.types.js";
import { runEc2List } from "../src/scripts/list-ec2.js";

const account = "1".repeat(12);
const enabled = {
  NODE_ENV: "development",
  AWS_INTEGRATION_ENABLED: "true",
  AWS_PROFILE: "test-profile",
  AWS_REGION: "us-west-2",
  AWS_EXPECTED_ACCOUNT_ID: account,
};
const identity = { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/TestRole/test-session` };
const instance = {
  InstanceId: "i-abcdef12",
  InstanceType: "t3.micro",
  State: { Name: "running" },
  Placement: { AvailabilityZone: "us-west-2b" },
  PrivateIpAddress: "10.0.0.5",
  ClientToken: "PRIVATE",
  Tags: [
    { Key: "ManagedBy", Value: "InfraPilot" },
    { Key: "Environment", Value: "Development" },
    { Key: "Name", Value: identity.Arn },
  ],
} satisfies Instance;

function captureOutput() {
  const lines: string[] = [];
  const tables: unknown[] = [];
  return {
    lines, tables,
    log: (line: string) => lines.push(line),
    table: (rows: unknown) => tables.push(rows),
  };
}

test("disabled and invalid configurations never create clients", async () => {
  for (const [source, expected] of [
    [{}, 2],
    [{ ...enabled, AWS_INTEGRATION_ENABLED: "false" }, 2],
    [{ ...enabled, NODE_ENV: "production" }, 1],
    [{ ...enabled, AWS_REGION: "us-east-1" }, 1],
    [{ ...enabled, AWS_PROFILE: "default" }, 1],
  ] as const) {
    const output = captureOutput();
    let created = false;
    const exit = await runEc2List(source, () => {
      created = true;
      throw new Error("unexpected client initialization");
    }, output);
    assert.equal(created, false);
    assert.equal(exit, expected);
    assert.match(output.lines[0], expected === 2 ? /disabled.*No AWS request/ : /EC2 discovery failed/);
    assert.deepEqual(output.tables, []);
  }
});

async function diagnose(
  send: Ec2DiscoveryClients["ec2"]["send"],
  verify: Ec2DiscoveryClients["sts"]["send"] = async () => identity,
) {
  const output = captureOutput();
  let ec2Used = false;
  let destroys = 0;
  const exit = await runEc2List(enabled, () => ({
    sts: { send: verify },
    get ec2() {
      ec2Used = true;
      return { send };
    },
    destroy() { destroys++; },
  }), output);
  assert.equal(destroys, 1);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE|arn:|test-profile|111111111111|10\.0\.0\.5/);
  return { exit, ec2Used, lines: output.lines, tables: output.tables };
}

test("prints only eligible instances and a limited set of columns", async () => {
  const result = await diagnose(async () => ({
    Reservations: [{ Instances: [instance, { ...instance, InstanceId: "i-12345678", Tags: [] }] }],
  }));
  assert.equal(result.exit, 0);
  assert.deepEqual(result.tables, [[{
    instanceId: instance.InstanceId, instanceType: "t3.micro", state: "running", availabilityZone: "us-west-2b",
  }]]);
});

test("empty discovery succeeds without a table", async () => {
  const result = await diagnose(async () => ({}));
  assert.equal(result.exit, 0);
  assert.deepEqual(result.lines, ["No eligible EC2 instances found in us-west-2."]);
  assert.deepEqual(result.tables, []);
});

test("an unverified account fails before accessing the lazy EC2 client", async () => {
  const result = await diagnose(
    async () => assert.fail("unexpected EC2 request"),
    async () => ({ ...identity, Account: "2".repeat(12) }),
  );
  assert.equal(result.exit, 1);
  assert.equal(result.ec2Used, false);
  assert.match(result.lines[0], /account verification failed/i);
  assert.deepEqual(result.tables, []);
});

for (const [reason, fields] of [
  ["denied", { name: "UnauthorizedOperation" }],
  ["network", { code: "ECONNRESET" }],
  ["timeout", { name: "AbortError" }],
] as const) {
  test(`sanitizes a second-page ${reason} error and withholds partial results`, async () => {
    const result = await diagnose(async ({ input }) => {
      if (!input.NextToken) return { Reservations: [{ Instances: [instance] }], NextToken: "PRIVATE" };
      throw Object.assign(new Error(`PRIVATE ${identity.Arn}`), fields);
    });
    assert.equal(result.exit, 1);
    assert.deepEqual(result.lines, [`EC2 discovery failed: ${new AwsCheckError(reason).message}`]);
    assert.deepEqual(result.tables, []);
  });
}

test("the overall deadline covers STS and aborts even an unresponsive EC2 request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  const result = await diagnose(async (_, { abortSignal }) => {
    signal = abortSignal;
    t.mock.timers.tick(12_000);
    return new Promise<never>(() => {});
  }, async () => {
    t.mock.timers.tick(18_000);
    return identity;
  });
  assert.equal(signal?.aborted, true);
  assert.equal(result.exit, 1);
  assert.match(result.lines[0], /timed out/);
  assert.deepEqual(result.tables, []);
});

test("a late STS response cannot start an EC2 request after the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = await diagnose(
    async () => assert.fail("unexpected EC2 request"),
    async () => {
      t.mock.timers.tick(30_000);
      return identity;
    },
  );
  assert.equal(result.exit, 1);
  assert.equal(result.ec2Used, false);
  assert.match(result.lines[0], /timed out/);
  assert.deepEqual(result.tables, []);
});
