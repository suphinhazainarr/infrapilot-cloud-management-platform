import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Request, Response } from "express";
import { createDatabase } from "../src/database/database.client.js";
import { localDatabaseUrl } from "../src/database/database.config.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { createAuditRepository, type AuditRepository } from "../src/modules/audit/audit.repository.js";
import { createReconciliationRepository, createRdsReconciliationRepository } from "../src/modules/audit/audit.reconciliation.repository.js";
import { createAuditService } from "../src/modules/audit/audit.service.js";
import type { AuthorizedIntent, Operation, Reference } from "../src/modules/audit/audit.types.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import { createUserLookup } from "../src/modules/users/user.repository.js";

// Run after ec2.reconciliation.integration.ts on the isolated 014E fixtures only.
const url = localDatabaseUrl(process.env.TEST_DATABASE_URL, "test");
const cluster = process.env.AUDIT_TEST_CLUSTER;
assert.ok(url && new URL(url).port === "55432" && process.env.DISPOSABLE_AUDIT_TEST === "true");
assert.ok(cluster && /^task014e_[a-f0-9]{32}$/.test(cluster));
for (const flag of ["AWS_INTEGRATION_ENABLED", "AWS_LIFECYCLE_ENABLED",
  "AWS_EC2_RECONCILIATION_ENABLED", "AWS_RDS_RECONCILIATION_ENABLED"]) {
  assert.equal(process.env[flag], "false");
}
const primary = createDatabase({ url });
const contender = createDatabase({ url });
const audit = createAuditRepository(primary.getClient);
const lookup = createUserLookup(primary.getClient);
// Synthetic identity filter only. No provider clients or observer loops.
const scope = { enabled: true, expectedAccountId: "111111111111", profile: "infrapilot-dev", region: "us-west-2" } as const;
const service = createAuditService(scope, audit);
const ec2: AuthorizedIntent = {
  actorUserId: "11111111-1111-4111-8111-111111111111", roles: ["OPERATOR"],
  awsAccountId: scope.expectedAccountId, region: scope.region,
  resourceType: "EC2", action: "EC2_STOP", awsResourceId: "i-89abcdef",
  managedResourceId: "88888888-8888-4888-8888-888888888888",
};
const peer = { ...ec2, actorUserId: "44444444-4444-4444-8444-444444444444" };
const rds: AuthorizedIntent = {
  ...ec2, resourceType: "RDS", action: "RDS_STOP", awsResourceId: "db-" + "B".repeat(26),
  managedResourceId: "99999999-9999-4999-8999-999999999999",
};

async function verifiedPid(client: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const [row] = await client.$queryRaw<{ pid: number; ok: boolean }[]>`
    SELECT pg_backend_pid() AS pid, current_database() = 'infrapilot_test'
      AND current_user = 'infrapilot_test' AND current_setting('cluster_name') = ${cluster}
      AND current_setting('server_version_num')::int / 10000 = 17
      AND pg_has_role(current_user, 'infrapilot_app', 'USAGE')
      AND NOT pg_has_role(current_user, 'infrapilot_migrator', 'MEMBER')
      AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
      AND NOT has_table_privilege(current_user, 'public.audit_operations',
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      AND NOT has_column_privilege(current_user,'public.users','created_at','SELECT') AS ok`;
  assert.equal(row?.ok, true, "Unexpected cluster, role or privileges");
  return row.pid;
}

before(async () => {
  await verifiedPid(primary.getClient());
  await verifiedPid(contender.getClient());
});
after(async () => { await Promise.all([primary.disconnect(), contender.disconnect()]); });

async function actor(subject: string) {
  const req = { user: { id: subject } } as Request;
  await requireApplicationUser(lookup)(req, {} as Response, () => {});
  assert.ok(req.applicationUser);
  return req.applicationUser;
}

test("runtime has exactly the allowed audit columns", async () => {
  const columns = await primary.getClient().$queryRaw<{ privilege: string; name: string }[]>`
    SELECT privilege, attname::text AS name FROM pg_attribute
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS checks(privilege)
    WHERE attrelid = 'public.audit_operations'::regclass AND attnum > 0 AND NOT attisdropped
      AND has_column_privilege(current_user, attrelid, attnum, privilege) ORDER BY attnum`;
  const allowed = (verb: string) => columns.filter(c => c.privilege === verb).map(c => c.name);
  assert.deepEqual(allowed("SELECT"), ["request_id", "idempotency_key", "actor_user_id", "managed_resource_id",
    "action", "status", "updated_at"]);
  assert.deepEqual(allowed("INSERT"), ["idempotency_key", "actor_user_id", "actor_role_snapshot", "managed_resource_id",
    "aws_account_id", "region", "resource_type", "aws_resource_id", "environment_snapshot", "action"]);
  assert.deepEqual(allowed("UPDATE"), ["status", "previous_state", "observed_state", "aws_request_id", "error_code",
    "error_message", "processing_started_at", "accepted_at", "completed_at", "updated_at"]);
  assert.deepEqual(allowed("REFERENCES"), []);
});

test("DELETE, TRUNCATE, identity changes and private reads each return SQLSTATE 42501", async () => {
  const rollback = new Error("rollback probes");
  await assert.rejects(primary.getClient().$transaction(async tx => {
    await verifiedPid(tx);
    // Each block catches only insufficient_privilege. Any unexpected success aborts the transaction.
    await tx.$executeRaw`
      DO $probe$
      BEGIN
        BEGIN DELETE FROM public.audit_operations WHERE false;
          RAISE EXCEPTION 'DELETE allowed'; EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
        BEGIN TRUNCATE public.audit_operations;
          RAISE EXCEPTION 'TRUNCATE allowed'; EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
        BEGIN UPDATE public.audit_operations SET actor_user_id = gen_random_uuid() WHERE false;
          RAISE EXCEPTION 'Actor update allowed'; EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
        BEGIN UPDATE public.audit_operations SET managed_resource_id = gen_random_uuid() WHERE false;
          RAISE EXCEPTION 'Resource update allowed'; EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
        BEGIN PERFORM accepted_at FROM public.audit_operations LIMIT 1;
          RAISE EXCEPTION 'Private read allowed'; EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
      END
      $probe$`;
    throw rollback;
  }), error => error === rollback);
});

test("real profile and grant queries deny disabled, viewer, unassigned ADMIN and wrong scope", async () => {
  assert.equal(await lookup("isolated-disabled"), null);
  assert.deepEqual(await audit.authorization({ ...ec2, actorUserId: "55555555-5555-4555-8555-555555555555" }), []);
  assert.deepEqual(await audit.authorization({ ...rds, awsAccountId: "222222222222" }), []);
  const admin = await actor("isolated-unassigned");
  assert.deepEqual(admin.roles, ["ADMIN"]);
  await assert.rejects(service.checkEc2Request(admin, ec2.action, ec2.awsResourceId, randomUUID()),
    { code: "RESOURCE_DENIED" });
  const viewer = await actor("isolated-viewer");
  await assert.rejects(service.checkEc2Request(viewer, ec2.action, ec2.awsResourceId, randomUUID()),
    { code: "MISSING_PERMISSION" });
  for (const target of [ec2, rds]) {
    const grants = await audit.authorization(target);
    assert.ok(grants.some(row => row.managedResourceId === target.managedResourceId &&
      row.name === "OPERATOR" && row.code === target.resourceType.toLowerCase() + ":stop"));
    assert.deepEqual(await audit.authorization({ ...target, actorUserId: admin.id }), []);
  }
});

test("actor-scoped replay, changed intent, FAILED finality and key reuse by another actor", async () => {
  const operator = await actor("isolated-test");
  const other = await actor("isolated-peer");
  const key = randomUUID();
  const created = await audit.insert(ec2, key);
  assert.ok(created);
  assert.equal(created.status, "REQUESTED");
  assert.equal(await audit.insert(ec2, key), undefined);
  assert.deepEqual(await service.checkEc2Request(operator, ec2.action, ec2.awsResourceId, key), created);
  assert.equal(await service.checkEc2Request(other, ec2.action, ec2.awsResourceId, key), undefined);
  await assert.rejects(service.checkEc2Request(operator, "EC2_START", ec2.awsResourceId, key),
    { code: "IDEMPOTENCY_CONFLICT" });
  await assert.rejects(service.checkEc2Request(operator, ec2.action, "i-01234567", key),
    { code: "IDEMPOTENCY_CONFLICT" });
  const ref = { ...ec2, requestId: created.requestId };
  await assert.rejects(audit.accept(ref), { code: "TRANSITION_CONFLICT" });
  await audit.claim(ref, "running");
  const failed = await audit.fail(ref, "IN_PROGRESS", "PREFLIGHT_FAILED");
  assert.equal(failed.status, "FAILED");
  await assert.rejects(audit.accept(ref), { code: "TRANSITION_CONFLICT" });
  const second = await audit.insert(peer, key);
  assert.ok(second);
  assert.notEqual(second.requestId, created.requestId);
  const next = { ...peer, requestId: second.requestId };
  await audit.claim(next, "running");
  await audit.fail(next, "IN_PROGRESS", "STATE_CONFLICT");
  await primary.disconnect();
  await verifiedPid(primary.getClient());
  assert.deepEqual(await service.checkEc2Request(operator, ec2.action, ec2.awsResourceId, key), failed);
  assert.equal((await audit.findByKey(other.id, key))?.requestId, second.requestId);
});

// Hold the first write uncommitted until PostgreSQL itself reports the second
// backend waiting on that writer. A sequential execution cannot pass this check.
async function contend<T>(label: string, first: (repo: AuditRepository) => Promise<T>,
  second: (repo: AuditRepository) => Promise<unknown>) {
  let waiting: Promise<unknown> | undefined;
  try {
    const winner = await primary.getClient().$transaction(async tx => {
      const holderPid = await verifiedPid(tx);
      const result = await first(createAuditRepository(() => tx));
      let waiterPid: number | undefined;
      waiting = contender.getClient().$transaction(async other => {
        waiterPid = await verifiedPid(other);
        return second(createAuditRepository(() => other));
      }, { timeout: 12_000 });
      // Observe a rejection immediately while retaining it for the caller's assertion.
      void waiting.catch(() => {});
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        if (waiterPid !== undefined) {
          assert.notEqual(holderPid, waiterPid);
          const [lock] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT ${holderPid}::int = ANY(pg_blocking_pids(${waiterPid}::int)) AS blocked`;
          if (lock.blocked) {
            console.info(label, "verified blocking PIDs", holderPid, waiterPid);
            return result;
          }
        }
        await delay(20);
      }
      assert.fail("No overlapping lock wait observed");
    }, { timeout: 12_000 });
    assert.ok(waiting);
    return { winner, waiting };
  } finally {
    await waiting?.catch(() => {});
  }
}

function verifyStop<Row extends Reference>(target: AuthorizedIntent, observer: {
  list(filter: typeof scope): Promise<Row[]>;
  succeed(row: Row, state: "stopped"): Promise<Operation>;
  expire(row: Row): Promise<Operation>;
}) {
  test(target.action + " serializes inserts and claims, reconciles Stop, releases success and reserves UNKNOWN", async () => {
    const other = { ...target, actorUserId: peer.actorUserId };
    const key = randomUUID();
    const inserted = await contend(target.action + " insert",
      repo => repo.insert(target, key), repo => repo.insert(other, randomUUID()));
    assert.ok(inserted.winner);
    assert.equal(await inserted.waiting, undefined);
    const ref = { ...target, requestId: inserted.winner.requestId };
    const previous = target.resourceType === "EC2" ? "running" : "available";
    const claim = (repo: AuditRepository) => repo.claim(ref, previous);
    const claimed = await contend(target.action + " claim", claim, claim);
    assert.equal(claimed.winner.status, "IN_PROGRESS");
    await assert.rejects(claimed.waiting, { code: "TRANSITION_CONFLICT" });
    assert.equal(await audit.insert(other, randomUUID()), undefined);
    await audit.accept(ref);
    const rows = await observer.list(scope);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.action, target.action);
    assert.equal(row.requestId, ref.requestId);
    assert.equal((await observer.succeed(row, "stopped")).status, "SUCCEEDED");
    await assert.rejects(observer.expire(row), { code: "TRANSITION_CONFLICT" });
    await assert.rejects(audit.fail(ref, "ACCEPTED", "VERIFIED_FAILURE"), { code: "TRANSITION_CONFLICT" });
    const next = await audit.insert(other, randomUUID());
    assert.ok(next);
    const pending = { ...other, requestId: next.requestId };
    await audit.claim(pending, previous);
    await audit.accept(pending);
    const [accepted] = await observer.list(scope);
    assert.equal(accepted.requestId, next.requestId);
    assert.equal((await observer.expire(accepted)).status, "UNKNOWN");
    await primary.disconnect();
    await verifiedPid(primary.getClient());
    assert.equal((await audit.findByKey(target.actorUserId, key))?.status, "SUCCEEDED");
    await assert.rejects(observer.succeed(accepted, "stopped"), { code: "TRANSITION_CONFLICT" });
    assert.equal(await audit.insert(target, randomUUID()), undefined);
    assert.deepEqual(await observer.list(scope), []);
  });
}

verifyStop(ec2, createReconciliationRepository(primary.getClient));
verifyStop(rds, createRdsReconciliationRepository(primary.getClient));
