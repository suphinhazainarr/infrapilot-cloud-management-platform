import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DescribeInstancesCommand, type Instance } from "@aws-sdk/client-ec2";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { readEnv } from "../src/config/env.js";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import type { Ec2DiscoveryClients } from "../src/integrations/aws/ec2/ec2.types.js";
import {
  batchSize, createReconciliationRepository, type AcceptedEc2, type ReconciliationRepository,
} from "../src/modules/audit/audit.reconciliation.repository.js";
import type { Operation } from "../src/modules/audit/audit.types.js";
import { createEc2Reconciliation } from "../src/modules/resources/ec2.reconciliation.service.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";

const account = "1".repeat(12);
const env = {
  AWS_INTEGRATION_ENABLED: "true", AWS_PROFILE: "infrapilot-dev", AWS_EXPECTED_ACCOUNT_ID: account,
  AWS_EC2_RECONCILIATION_ENABLED: "true",
};
const enabled = readEnv(env);
const running = { Name: "running", Code: 16 } as const;
const stopped = { Name: "stopped", Code: 80 } as const;

function fixture(action: AcceptedEc2["action"] = "EC2_START") {
  const row: AcceptedEc2 = {
    requestId: randomUUID(), actorUserId: randomUUID(), managedResourceId: randomUUID(),
    instanceId: "i-01234567", action, ageMs: 0,
  };
  const instance: Instance = {
    InstanceId: row.instanceId, State: running, Placement: { AvailabilityZone: "us-west-2a" },
    Tags: [{ Key: "ManagedBy", Value: "InfraPilot" }, { Key: "Environment", Value: "Development" }],
  };
  const f = {
    row, instance, status: "ACCEPTED" as Operation["status"], observed: undefined as string | undefined,
    owner: account, identity: account, time: 0, lists: 0, attempts: 0, opens: 0, closes: 0,
    commands: [] as unknown[], reads: [] as string[][],
  };
  async function transition(ref: AcceptedEc2,
    status: Operation["status"], observed?: string): Promise<Operation> {
    f.attempts++;
    if (f.status !== "ACCEPTED" || ref !== row) throw new Error("conflict");
    f.status = status;
    f.observed = observed;
    return { requestId: row.requestId, action: row.action, status };
  }
  const repo: ReconciliationRepository = {
    async list() { f.lists++; return f.status === "ACCEPTED" ? [row] : []; },
    succeed: (ref, state) => transition(ref, "SUCCEEDED", state),
    expire: ref => transition(ref, "UNKNOWN"),
  };
  const clients: Ec2DiscoveryClients = {
    sts: { async send(command) {
      f.commands.push(command);
      return { Account: f.identity, Arn: "arn:aws:sts::" + f.identity + ":assumed-role/dev/test" };
    } },
    ec2: { async send(command) {
      f.commands.push(command);
      f.reads.push(command.input.InstanceIds ?? []);
      return { Reservations: [{ OwnerId: f.owner, Instances: [instance] }] };
    } },
  };
  async function open() {
    f.opens++;
    return { ...clients, destroy() { f.closes++; } };
  }
  const create = () => createEc2Reconciliation(enabled, repo, open, () => f.time)!;
  return { f, create, repo, clients, open };
}

test("reconciliation is independently opt-in with strict local scope", () => {
  const { f, open, repo } = fixture();
  assert.equal(enabled.lifecycleEnabled, false);
  const disabled = readEnv({ ...env, AWS_EC2_RECONCILIATION_ENABLED: undefined, AWS_LIFECYCLE_ENABLED: "true" });
  assert.equal(createEc2Reconciliation(disabled, repo, open), undefined);
  assert.equal(f.opens + f.lists, 0);
  for (const override of [
    { AWS_EC2_RECONCILIATION_ENABLED: "1" }, { AWS_EC2_RECONCILIATION_ENABLED: "TRUE" },
    { AWS_EC2_RECONCILIATION_ENABLED: "" }, { NODE_ENV: "test" }, { AWS_PROFILE: "other" },
    { AWS_INTEGRATION_ENABLED: "false" }, { AWS_REGION: "us-east-1" },
  ]) assert.throws(() => readEnv({ ...env, ...override }));
});

for (const action of ["EC2_START", "EC2_STOP"] as const) {
  test(action + " completes only on exact desired state and sends only identity and targeted reads", async () => {
    const { f, create } = fixture(action);
    const service = create();
    f.instance.State = action === "EC2_START" ? { Name: "pending", Code: 0 } : { Name: "stopping", Code: 64 };
    await service.run();
    assert.equal(f.status, "ACCEPTED");
    f.instance.State = action === "EC2_START" ? running : stopped;
    await service.run();
    assert.equal(f.status, "SUCCEEDED");
    assert.equal(f.observed, f.instance.State.Name);
    await service.run();
    assert.equal(f.attempts, 1);
    assert.deepEqual(f.commands.map(c => (c as object).constructor), [
      GetCallerIdentityCommand, DescribeInstancesCommand, GetCallerIdentityCommand, DescribeInstancesCommand,
    ]);
    assert.deepEqual(f.reads, [[f.row.instanceId], [f.row.instanceId]]);
    assert.equal(f.closes, 2);
  });
}

test("wrong identity, registration, region, tags and inconsistent state never establish success", async () => {
  for (const change of [
    { identity: "2".repeat(12) }, { owner: "2".repeat(12) }, { InstanceId: "i-12345678" },
    { Placement: { AvailabilityZone: "us-east-1a" } }, { Tags: [] },
    { Tags: [{ Key: "Environment", Value: "Production" }, { Key: "ManagedBy", Value: "InfraPilot" }] },
    { State: { Name: "running", Code: 80 } }, { State: { Name: "running" } },
  ]) {
    const { f, create } = fixture();
    Object.assign("identity" in change || "owner" in change ? f : f.instance, change);
    await create().run();
    assert.equal(f.attempts, 0);
  }
});

test("the current review lock leaves historical reboots untouched", async () => {
  const { f, create } = fixture();
  Object.assign(f.row, { action: "EC2_REBOOT" });
  await create().run();
  f.row.ageMs = 601_000;
  await create().run();
  assert.equal(f.opens + f.attempts, 0);
});

test("reviewed reboot recovery expires to UNKNOWN across restart without inferring success from running", async () => {
  const { f, repo, open } = fixture("EC2_REBOOT");
  const observer = () => createEc2Reconciliation({ ...enabled, ec2RebootApproved: true }, repo, open)!;
  f.row.ageMs = 599_999;
  await observer().run();
  assert.equal(f.status, "ACCEPTED");
  f.row.ageMs++;
  await observer().run();
  await observer().run();
  assert.equal(f.status, "UNKNOWN");
  assert.equal(f.attempts, 1);
  assert.equal(f.opens, 0);
  assert.equal(f.observed, undefined);
});

test("no reboot success can be persisted from a running observation", () => {
  const { f } = fixture("EC2_REBOOT");
  const audit = createAuditRepository(() => assert.fail("no SQL expected"));
  assert.throws(() => audit.succeed(f.row, "running"), /TRANSITION_CONFLICT/);
});

test("restart re-reads persisted work, never dispatches or reopens other statuses", async () => {
  const { f, create } = fixture();
  f.instance.State = stopped;
  await create().run();
  assert.equal(f.status, "ACCEPTED");
  f.instance.State = running;
  await create().run();
  assert.equal(f.status, "SUCCEEDED");
  for (const status of ["IN_PROGRESS", "REQUESTED", "UNKNOWN", "FAILED", "SUCCEEDED"] as const) {
    f.status = status;
    await create().run();
    assert.equal(f.status, status);
  }
  assert.equal(f.opens, 2);
});

test("temporary read failure waits, expiration preserves UNKNOWN and its reservation", async () => {
  const { f, create, clients } = fixture();
  clients.ec2.send = async () => { throw new Error("private response"); };
  f.row.ageMs = 599_000;
  await create().run();
  assert.equal(f.status, "ACCEPTED");
  f.row.ageMs = 600_000;
  await create().run();
  await create().run();
  assert.equal(f.status, "UNKNOWN");
  assert.equal(f.attempts, 1);
  assert.equal(f.opens, 1);
});

test("late observation cannot release a lock", async () => {
  const { f, create, clients } = fixture();
  const send = clients.ec2.send;
  clients.ec2.send = (...args) => { f.time = 600_000; return send(...args); };
  await create().run();
  assert.equal(f.attempts, 0);
});

test("competing processes use conditional transitions with no fallback write", async () => {
  const { f, create } = fixture();
  await Promise.all([create().run(), create().run()]);
  assert.equal(f.attempts, 2);
  assert.equal(f.status, "SUCCEEDED");
});

test("cycle errors are sanitized and the next interval can continue", async t => {
  const { f, create, repo } = fixture();
  const warn = t.mock.method(console, "warn", () => {});
  const list = repo.list;
  repo.list = async () => { throw new Error("private SQL"); };
  const service = create();
  await service.run();
  assert.deepEqual(warn.mock.calls[0].arguments, ["EC2 reconciliation cycle unavailable."]);
  repo.list = list;
  await service.run();
  assert.equal(f.status, "SUCCEEDED");
});

test("controlled timer skips overlapping cycles and stops permanently", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { f, create } = fixture();
  f.instance.State = stopped;
  const service = create();
  service.start();
  service.start();
  t.mock.timers.tick(30_000);
  await service.run();
  assert.equal(f.lists, 1);
  t.mock.timers.tick(15_000);
  await service.run();
  assert.equal(f.lists, 2);
  await service.stop();
  t.mock.timers.tick(60_000);
  await service.run();
  assert.equal(f.lists, 2);
});

for (const stage of ["sts", "ec2"] as const) {
  test("shutdown aborts pending " + stage + " and prevents updates", async () => {
    const { f, clients, create } = fixture();
    let signal!: AbortSignal;
    const pending = new Promise<void>(resolve => {
      clients[stage].send = async (_command: unknown, options: { abortSignal: AbortSignal }) => {
        signal = options.abortSignal;
        resolve();
        return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error())));
      };
    });
    const service = create();
    void service.run();
    await pending;
    await service.stop();
    assert.ok(signal.aborted);
    assert.equal(f.closes, 1);
    assert.equal(f.attempts, 0);
  });
}

test("query filters persisted status, action, registration and scope with bounded pagination", async () => {
  const statements: Prisma.Sql[] = [];
  const query = async (sql: Prisma.Sql) => { statements.push(sql); return []; };
  const repo = createReconciliationRepository(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }));
  assert.ok(enabled.aws.enabled);
  const cursor = randomUUID();
  await repo.list(enabled.aws, cursor);
  const [sql] = statements;
  assert.match(sql.text, /a.status = 'ACCEPTED' AND a.action IN \('EC2_START', 'EC2_STOP'\)/);
  assert.match(sql.text, /m.id = a.managed_resource_id/);
  assert.match(sql.text, /m.resource_type = 'EC2'/);
  assert.match(sql.text, /ORDER BY a.request_id LIMIT/);
  assert.doesNotMatch(sql.text, /SELECT \*|FOR UPDATE|idempotency_key|actor_role_snapshot/);
  assert.deepEqual(sql.values, [account, "us-west-2", cursor, batchSize]);
  await createReconciliationRepository(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }), true)
    .list(enabled.aws);
  assert.match(statements[1].text, /a.status = 'ACCEPTED' AND a.action IN \('EC2_START', 'EC2_STOP', 'EC2_REBOOT'\)/);
});

test("a full page of transitional instances cannot starve the next page", async () => {
  const { f, create, repo } = fixture();
  f.instance.State = stopped;
  const cursors: (string | undefined)[] = [];
  const page = Array.from({ length: batchSize }, () => ({ ...f.row, requestId: randomUUID() }));
  repo.list = async (_, cursor) => {
    cursors.push(cursor);
    return cursor ? [] : page;
  };
  const service = create();
  await service.run();
  await service.run();
  await service.run();
  assert.deepEqual(cursors, [undefined, page.at(-1)?.requestId, undefined]);
  assert.equal(f.opens, 2);
  assert.equal(f.reads.length, 2 * batchSize);
  assert.equal(f.attempts, 0);
});
