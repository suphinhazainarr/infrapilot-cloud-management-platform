import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createDatabase } from "../src/database/database.client.js";
import { localDatabaseUrl } from "../src/database/database.config.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";
import { createReconciliationRepository, createRdsReconciliationRepository } from "../src/modules/audit/audit.reconciliation.repository.js";
import type { AuthorizedIntent } from "../src/modules/audit/audit.types.js";

// Explicit opt-in only. Uses pre-seeded synthetic fixtures in a disposable cluster.
test("PostgreSQL enforces the unresolved slot, accepted transitions and runtime grants", async () => {
  const url = localDatabaseUrl(process.env.TEST_DATABASE_URL, "test");
  assert.ok(url && process.env.DISPOSABLE_AUDIT_TEST === "true", "Requires a disposable audit test cluster");
  const database = createDatabase({ url });
  const audit = createAuditRepository(database.getClient);
  const observer = createReconciliationRepository(database.getClient);
  const scope = { enabled: true, region: "us-west-2", expectedAccountId: "1".repeat(12), profile: "infrapilot-dev" } as const;
  const intent: AuthorizedIntent = {
    action: "EC2_START", actorUserId: "11111111-1111-4111-8111-111111111111", roles: ["OPERATOR"],
    managedResourceId: "22222222-2222-4222-8222-222222222222", resourceType: "EC2",
    awsResourceId: "i-01234567", awsAccountId: scope.expectedAccountId, region: scope.region,
  };
  try {
    const client = database.getClient();
    const [check] = await client.$queryRaw<{ isolated: boolean }[]>`
      SELECT current_database() = 'infrapilot_test' AND current_user = 'infrapilot_test'
        AND pg_has_role(current_user, 'infrapilot_app', 'USAGE')
        AND NOT has_table_privilege(current_user, 'public.audit_operations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_column_privilege(current_user, 'public.audit_operations', 'actor_user_id', 'UPDATE')
        AND NOT has_column_privilege(current_user, 'public.audit_operations', 'accepted_at', 'SELECT')
        AND NOT EXISTS (SELECT 1 FROM public.audit_operations) AS isolated
    `;
    assert.equal(check.isolated, true);
    const inserts = await Promise.all([audit.insert(intent, randomUUID()), audit.insert(intent, randomUUID())]);
    assert.equal(inserts.filter(Boolean).length, 1);
    const created = inserts.find(Boolean);
    assert.ok(created);
    const ref = { ...intent, requestId: created.requestId };
    const claims = await Promise.allSettled([audit.claim(ref, "stopped"), audit.claim(ref, "stopped")]);
    assert.equal(claims.filter(result => result.status === "fulfilled").length, 1);
    assert.deepEqual(await observer.list(scope), []);
    await audit.accept(ref, randomUUID());
    await database.disconnect();
    const [row] = await observer.list(scope);
    assert.equal(row.requestId, ref.requestId);
    assert.ok(row.ageMs >= 0);
    assert.equal(row.instanceId, intent.awsResourceId);
    assert.deepEqual(await observer.list({ ...scope, expectedAccountId: "2".repeat(12) }), []);
    assert.deepEqual(await observer.list(scope, ref.requestId), []);
    assert.equal(await audit.insert(intent, randomUUID()), undefined);
    const writes = await Promise.allSettled([observer.succeed(row, "running"), observer.succeed(row, "running")]);
    assert.equal(writes.filter(result => result.status === "fulfilled").length, 1);
    await assert.rejects(observer.expire(row), { code: "TRANSITION_CONFLICT" });
    const next = await audit.insert(intent, randomUUID());
    assert.ok(next);
    const second = { ...intent, requestId: next.requestId };
    await audit.claim(second, "stopped");
    await audit.accept(second);
    const [pending] = await observer.list(scope);
    assert.equal((await observer.expire(pending)).status, "UNKNOWN");
    await assert.rejects(observer.succeed(pending, "running"), { code: "TRANSITION_CONFLICT" });
    assert.equal(await audit.insert(intent, randomUUID()), undefined);
    assert.deepEqual(await observer.list(scope), []);

    // The EC2 UNKNOWN slot must not block a distinct registered RDS identity.
    const rds = createRdsReconciliationRepository(database.getClient);
    const db: AuthorizedIntent = {
      ...intent, resourceType: "RDS", action: "RDS_START", awsResourceId: "db-" + "A".repeat(26),
      managedResourceId: "33333333-3333-4333-8333-333333333333",
    };
    const key = randomUUID();
    const race = await Promise.all([audit.insert(db, key), audit.insert(db, key)]);
    assert.equal(race.filter(Boolean).length, 1);
    const winner = race.find(Boolean);
    assert.ok(winner);
    assert.equal((await audit.findByKey(db.actorUserId, key))?.requestId, winner.requestId);
    const dbRef = { ...db, requestId: winner.requestId };
    await audit.claim(dbRef, "stopped");
    await audit.accept(dbRef, randomUUID());
    await database.disconnect();
    assert.deepEqual(await observer.list(scope), []);
    assert.deepEqual(await rds.list({ ...scope, expectedAccountId: "2".repeat(12) }), []);
    const [accepted] = await rds.list(scope);
    assert.equal(accepted.dbiResourceId, db.awsResourceId);
    assert.equal(await audit.insert(db, randomUUID()), undefined);
    const completed = await Promise.allSettled([rds.succeed(accepted, "available"), rds.succeed(accepted, "available")]);
    assert.equal(completed.filter(result => result.status === "fulfilled").length, 1);
    await assert.rejects(rds.expire(accepted), { code: "TRANSITION_CONFLICT" });
    const stop = { ...db, action: "RDS_STOP" } as const;
    const request = await audit.insert(stop, randomUUID());
    assert.ok(request);
    const stopRef = { ...stop, requestId: request.requestId };
    await audit.claim(stopRef, "available");
    await audit.accept(stopRef);
    const [stopping] = await rds.list(scope);
    assert.equal(stopping.action, "RDS_STOP");
    assert.equal((await rds.expire(stopping)).status, "UNKNOWN");
    assert.equal(await audit.insert(db, randomUUID()), undefined);
    assert.deepEqual(await rds.list(scope), []);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    assert.fail("Isolated PostgreSQL audit check failed.");
  } finally {
    await database.disconnect();
  }
});
