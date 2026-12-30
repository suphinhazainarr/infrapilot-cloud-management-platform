import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Request, Response } from "express";
import { createDatabase } from "../src/database/database.client.js";
import { createActivityRepository } from "../src/modules/activity/activity.repository.js";
import { createActivityService } from "../src/modules/activity/activity.service.js";
import { parseActivity } from "../src/modules/activity/activity.validation.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";
import { createRdsReconciliationRepository } from "../src/modules/audit/audit.reconciliation.repository.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import { createUserLookup } from "../src/modules/users/user.repository.js";

// Explicit integration run only. Never consume a supplied database URL or reuse a container.
test("PostgreSQL 17 activity grants, scope and keyset pagination", async t => {
  const password = randomBytes(32).toString("hex");
  const label = "infrapilot-015a-" + randomUUID();
  function docker(args: string[], input?: string) {
    return execFileSync("docker", ["--context", "desktop-linux", ...args], {
      encoding: "utf8", input, timeout: 30000, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") },
    }).trim();
  }
  const id = docker(["run", "-d", "--rm", "--pull=never", "--name", label, "--label", "task=" + label,
    "--tmpfs", "/var/lib/postgresql/data", "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17"]);
  assert.match(id, /^[a-f0-9]{64}$/);
  t.after(() => {
    assert.equal(docker(["inspect", "-f", "{{.Config.Labels.task}}", id]), label);
    docker(["stop", "-t", "10", id]);
  });
  function sql(statement: string) {
    return docker(["exec", "-i", id, "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "postgres"], statement);
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      docker(["exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
      break;
    } catch { await wait(500); }
  }
  const port = docker(["port", id, "5432/tcp"]).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port && port !== "5433");
  sql(`CREATE ROLE infrapilot_app LOGIN PASSWORD '${password}';`);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  for (const folder of readdirSync(migrations).filter(name => /^\d{14}_/.test(name)).sort()) {
    sql(readFileSync(new URL(folder + "/migration.sql", migrations), "utf8"));
  }
  assert.equal(sql(`SELECT has_column_privilege('infrapilot_app','audit_operations','error_message','SELECT'),
    has_column_privilege('infrapilot_app','audit_operations','aws_request_id','SELECT'),
    has_table_privilege('infrapilot_app','audit_operations','DELETE');`), "f|f|f");
  sql(`
    INSERT INTO users(cognito_sub,status) SELECT name,'ACTIVE' FROM roles;
    INSERT INTO user_roles SELECT u.id,r.id FROM users u JOIN roles r ON r.name=u.cognito_sub;
    INSERT INTO managed_resources(aws_account_id,region,resource_type,aws_resource_id) VALUES
      ('111111111111','us-west-2','EC2','i-00000001'),
      ('111111111111','us-west-2','RDS','db-' || repeat('A',26)),
      ('111111111111','us-west-2','EC2','i-00000002'),
      ('222222222222','us-west-2','EC2','i-00000003');
    INSERT INTO user_resource_assignments(user_id,resource_id)
      SELECT u.id,m.id FROM users u CROSS JOIN managed_resources m WHERE m.aws_resource_id <> 'i-00000002';
    INSERT INTO audit_operations (request_id,idempotency_key,actor_user_id,actor_role_snapshot,managed_resource_id,
      aws_account_id,region,resource_type,aws_resource_id,resource_name_snapshot,environment_snapshot,action,status,
      requested_at,processing_started_at,accepted_at,completed_at,updated_at)
    SELECT ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa'||n)::uuid,gen_random_uuid(),u.id,ARRAY[u.cognito_sub],m.id,
      m.aws_account_id,m.region,m.resource_type,m.aws_resource_id,
      CASE WHEN n=1 THEN 'Demo_db' WHEN n>3 THEN 'Private' END,'Development',
      CASE WHEN n=1 THEN 'RDS_STOP' ELSE 'EC2_START' END::audit_action,'SUCCEEDED',
      now(),now(),now(),now(),now()
    FROM (VALUES (1,'VIEWER','db-'||repeat('A',26)),(2,'OPERATOR','i-00000001'),(3,'ADMIN','i-00000001'),
      (4,'OPERATOR','i-00000002'),(5,'VIEWER','i-00000003')) AS f(n,actor,target)
      JOIN users u ON u.cognito_sub=f.actor JOIN managed_resources m ON m.aws_resource_id=f.target;
  `);
  const db = createDatabase({ url: `postgresql://infrapilot_app:${password}@127.0.0.1:${port}/postgres` });
  t.after(async () => db.disconnect());
  const repo = createActivityRepository(db.getClient);
  const history = createActivityService(repo, { AWS_EXPECTED_ACCOUNT_ID: "111111111111" });
  async function actor(subject: string) {
    const req = { user: { id: subject } } as Request;
    await requireApplicationUser(createUserLookup(db.getClient))(req, {} as Response, () => {});
    assert.ok(req.applicationUser);
    return req.applicationUser;
  }
  const admin = await actor("ADMIN");
  const operator = await actor("OPERATOR");
  const viewer = await actor("VIEWER");
  async function page(user = admin, query = "") {
    const result = await history(user, parseActivity("?" + query));
    assert.ok(result);
    return result;
  }
  const empty = { items: [], nextCursor: null };
  await t.test("assigned ADMIN sees all actors without unassigned or foreign rows or cursors", async () => {
    const first = await page(admin, "limit=2");
    assert.deepEqual(first.items.map(item => item.requestId.slice(-1)), ["3","2"]);
    assert.ok(first.nextCursor);
    const last = await page(admin, "limit=2&cursor=" + first.nextCursor);
    assert.deepEqual(last.items.map(item => item.requestId.slice(-1)), ["1"]);
    assert.equal(last.nextCursor, null);
    assert.equal(last.items[0].actor, "Another user");
    assert.deepEqual(await page(admin, "search=Private"), empty);
  });
  await t.test("own grants exclude peers even on shared assignments", async () => {
    for (const [user, suffix] of [[viewer,"1"],[operator,"2"]] as const) {
      const result = await page(user, "limit=1");
      assert.deepEqual(result.items.map(item => item.requestId.slice(-1)), [suffix]);
      assert.equal(result.items[0].actor, "You");
      assert.equal(result.nextCursor, null);
    }
  });
  await t.test("literal search, reference, combined filters and exclusive end", async () => {
    const { items } = await page(admin, "resourceType=RDS&action=Stop&status=SUCCEEDED&search=demo_");
    assert.equal(items.length, 1);
    assert.equal(items[0].resourceName, "Demo_db");
    assert.deepEqual((await page(admin, "search=" + items[0].requestId)).items, items);
    assert.deepEqual(await page(admin, "to=" + items[0].requestedAt), empty);
    assert.equal((await page(admin, "from=" + items[0].requestedAt)).items.length, 3);
    assert.deepEqual(await page(admin, "status=UNKNOWN"), empty);
  });
  await t.test("RDS reboot evidence survives repository recreation and guards completion under runtime grants", async () => {
    const audit = createAuditRepository(db.getClient);
    const scope = { enabled: true, profile: "infrapilot-dev", expectedAccountId: "111111111111", region: "us-west-2" } as const;
    const target = { actorUserId: admin.id, awsAccountId: scope.expectedAccountId, region: scope.region,
      resourceType: "RDS", awsResourceId: "db-" + "A".repeat(26), action: "RDS_REBOOT" } as const;
    const [grant] = await audit.authorization(target);
    const intent = { ...target, managedResourceId: grant.managedResourceId, roles: [...admin.roles] };
    const attempts = await Promise.all([audit.insert(intent, randomUUID()), audit.insert(intent, randomUUID())]);
    assert.equal(attempts.filter(Boolean).length, 1);
    const op = attempts.find(Boolean);
    assert.ok(op);
    const ref = { ...intent, requestId: op.requestId };
    await audit.claim(ref, "available");
    assert.throws(() => audit.accept(ref, randomUUID()), /TRANSITION_CONFLICT/);
    await audit.accept(ref, randomUUID(), "rebooting");
    const resumed = createRdsReconciliationRepository(db.getClient);
    const [row] = await resumed.list(scope);
    assert.equal(row.rebootObserved, true);
    assert.equal(row.dbiResourceId, target.awsResourceId);
    assert.equal((await resumed.succeed(row, "available")).status, "SUCCEEDED");
    const legacy = await audit.insert(intent, randomUUID());
    assert.ok(legacy);
    await audit.claim({ ...intent, requestId: legacy.requestId }, "available");
    // Simulate a receipt without evidence only in this disposable fixture.
    await db.getClient().$executeRaw`UPDATE audit_operations SET status='ACCEPTED',
      accepted_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE request_id=${legacy.requestId}::uuid`;
    const [missing] = await resumed.list(scope);
    assert.equal(missing.rebootObserved, false);
    await assert.rejects(resumed.succeed(missing, "available"), /TRANSITION_CONFLICT/);
    assert.equal((await resumed.expire(missing)).status, "UNKNOWN");
    assert.equal(await audit.insert(intent, randomUUID()), undefined);
  });
  await t.test("stale profiles cannot bypass assignment, resource read, activity or status revocations", async () => {
    sql("DELETE FROM user_resource_assignments WHERE user_id=(SELECT id FROM users WHERE cognito_sub='ADMIN')");
    assert.deepEqual(await page(), empty);
    sql("DELETE FROM role_permissions WHERE permission_id=(SELECT id FROM permissions WHERE code='rds:read')");
    assert.deepEqual(await page(viewer), empty);
    sql("UPDATE users SET status='DISABLED' WHERE cognito_sub='OPERATOR'");
    assert.deepEqual(await page(operator), empty);
    sql("UPDATE users SET status='ACTIVE'; DELETE FROM role_permissions WHERE permission_id=(SELECT id FROM permissions WHERE code='activity:readown')");
    assert.deepEqual(await page(operator), empty);
  });
});
