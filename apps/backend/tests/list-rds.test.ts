import assert from "node:assert/strict";
import { test } from "node:test";
import type { DBInstance } from "@aws-sdk/client-rds";
import { AwsCheckError } from "../src/integrations/aws/aws.errors.js";
import type { RdsDiscoveryClients } from "../src/integrations/aws/rds/rds.types.js";
import { runRdsList } from "../src/scripts/list-rds.js";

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
  DBInstanceIdentifier: "demo-db",
  DbiResourceId: "db-" + "A".repeat(26),
  DBInstanceArn: `arn:aws:rds:us-west-2:${account}:db:demo-db`,
  Engine: "postgres",
  DBInstanceClass: "db.t3.micro",
  DBInstanceStatus: "available",
  AvailabilityZone: "us-west-2a",
  MasterUsername: "PRIVATE_USER",
  Endpoint: { Address: "private.example.invalid", Port: 5432 },
  TagList: [
    { Key: "ManagedBy", Value: "InfraPilot" },
    { Key: "Environment", Value: "Development" },
    { Key: "Owner", Value: "PRIVATE_TAG" },
  ],
} satisfies DBInstance;

function captureOutput() {
  const lines: string[] = [];
  const tables: unknown[] = [];
  return {
    lines, tables,
    log: (...args: string[]) => lines.push(...args),
    table: (rows: unknown) => tables.push(rows),
  };
}

test("disabled or invalid RDS settings never initialize AWS clients", async () => {
  for (const [source, expected] of [
    [{}, 2],
    [{ ...enabled, AWS_INTEGRATION_ENABLED: "false" }, 2],
    [{ ...enabled, NODE_ENV: "production" }, 1],
    [{ ...enabled, AWS_REGION: "us-east-1" }, 1],
    [{ ...enabled, AWS_PROFILE: "default" }, 1],
    [{ ...enabled, AWS_EXPECTED_ACCOUNT_ID: "" }, 1],
  ] as const) {
    const output = captureOutput();
    let created = false;
    const exit = await runRdsList(source, () => {
      created = true;
      throw new Error("unexpected client initialization");
    }, output);
    assert.equal(created, false);
    assert.equal(exit, expected);
    assert.match(output.lines[0], expected === 2 ? /disabled.*No AWS request/ : /RDS discovery failed/);
    assert.deepEqual(output.tables, []);
  }
});

// Both SDK boundaries are injected, including for tests of enabled discovery.
async function diagnose(
  send: RdsDiscoveryClients["rds"]["send"],
  verify: RdsDiscoveryClients["sts"]["send"] = async () => identity,
) {
  const output = captureOutput();
  let stsReturned = false;
  let rdsUsed = false;
  let destroys = 0;
  const exit = await runRdsList(enabled, () => ({
    sts: {
      async send(command, options) {
        const response = await verify(command, options);
        stsReturned = true;
        return response;
      },
    },
    get rds() {
      rdsUsed = true;
      assert.ok(stsReturned, "RDS initialized before STS returned");
      return { send };
    },
    destroy() { destroys++; },
  }), output);
  assert.equal(destroys, 1);
  assert.doesNotMatch(JSON.stringify(output), /private|arn:|test-profile|\d{12}|5432/i);
  return { exit, rdsUsed, lines: output.lines, tables: output.tables };
}

test("prints only the five approved columns for eligible RDS instances", async () => {
  const result = await diagnose(async ({ input }) => input.Marker ? {} : {
    DBInstances: [instance, { DBInstanceIdentifier: "untagged-db", Engine: "postgres", TagList: [] }],
    Marker: "PRIVATE_MARKER",
  });
  assert.equal(result.exit, 0);
  assert.deepEqual(result.tables, [[{
    dbInstanceIdentifier: "demo-db", engine: "postgres", dbInstanceClass: "db.t3.micro",
    status: "available", availabilityZone: "us-west-2a",
  }]]);
});

test("empty RDS inventory succeeds without printing a table", async () => {
  const result = await diagnose(async () => ({}));
  assert.equal(result.exit, 0);
  assert.deepEqual(result.lines, ["No eligible RDS DB instances found in us-west-2."]);
  assert.deepEqual(result.tables, []);
});

test("a repeated RDS marker stays private and prevents a partial table", async () => {
  const result = await diagnose(async () => ({ DBInstances: [instance], Marker: "PRIVATE_MARKER" }));
  assert.equal(result.exit, 1);
  assert.deepEqual(result.lines, [`RDS discovery failed: ${new AwsCheckError("rdsPagination").message}`]);
  assert.deepEqual(result.tables, []);
});

test("an account mismatch fails before accessing the lazy RDS client", async () => {
  const result = await diagnose(
    async () => assert.fail("unexpected RDS request"),
    async () => ({ ...identity, Account: "2".repeat(12) }),
  );
  assert.equal(result.exit, 1);
  assert.equal(result.rdsUsed, false);
  assert.match(result.lines[0], /account verification failed/i);
  assert.deepEqual(result.tables, []);
});

for (const [reason, fields] of [
  ["denied", { name: "AccessDeniedException" }],
  ["network", { code: "ECONNRESET" }],
  ["timeout", { name: "AbortError" }],
] as const) {
  test(`sanitizes a second-page RDS ${reason} error and withholds partial inventory`, async () => {
    const result = await diagnose(async ({ input }) => {
      if (!input.Marker) return { DBInstances: [instance], Marker: "PRIVATE_MARKER" };
      throw Object.assign(new Error(`${identity.Arn} ${input.Marker} PRIVATE_TOKEN`), fields);
    });
    assert.equal(result.exit, 1);
    assert.deepEqual(result.lines, [`RDS discovery failed: ${new AwsCheckError(reason).message}`]);
    assert.deepEqual(result.tables, []);
  });
}

test("the shared deadline covers STS and aborts a stalled RDS request", async (t) => {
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

test("late STS verification cannot start an RDS request after timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = await diagnose(
    async () => assert.fail("unexpected RDS request"),
    async () => {
      t.mock.timers.tick(30_000);
      return identity;
    },
  );
  assert.equal(result.exit, 1);
  assert.equal(result.rdsUsed, false);
  assert.match(result.lines[0], /timed out/);
  assert.deepEqual(result.tables, []);
});
