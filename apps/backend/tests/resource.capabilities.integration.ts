import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Request, Response } from "express";
import { createDatabase } from "../src/database/database.client.js";
import { localDatabaseUrl } from "../src/database/database.config.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { discoverEc2Instances } from "../src/integrations/aws/ec2/ec2.service.js";
import { discoverRdsInstances } from "../src/integrations/aws/rds/rds.service.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";
import type { AuthorizedIntent } from "../src/modules/audit/audit.types.js";
import { createCapabilities } from "../src/modules/resources/resource.capabilities.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import { createUserLookup } from "../src/modules/users/user.repository.js";

// Explicit isolated run only. No application environment or provider clients.
const cluster = process.env.AUDIT_TEST_CLUSTER;
const url = localDatabaseUrl(process.env.TEST_DATABASE_URL, "test");
assert.ok(url && new URL(url).port === "55432" && process.env.DISPOSABLE_AUDIT_TEST === "true");
assert.ok(cluster && /^task014f1_[a-f0-9]{32}$/.test(cluster));
for (const flag of ["AWS_INTEGRATION_ENABLED", "AWS_LIFECYCLE_ENABLED",
  "AWS_EC2_RECONCILIATION_ENABLED", "AWS_RDS_RECONCILIATION_ENABLED"]) assert.equal(process.env[flag], "false");

const aws = { enabled: true, expectedAccountId: "111111111111", profile: "infrapilot-dev", region: "us-west-2" } as const;
const settings = { aws, nodeEnv: "development", lifecycleEnabled: false,
  reconciliationEnabled: false, rdsReconciliationEnabled: false };
const tags = [{ Key: "ManagedBy", Value: "InfraPilot" }, { Key: "Environment", Value: "Development" }];
const sts = { async send() { return { Account: aws.expectedAccountId,
  Arn: "arn:aws:sts::111111111111:assumed-role/test/session" }; } };
const idle = { enabled: false, allowedActions: [], busy: false };
const busy = { ...idle, busy: true };
const unknown = { ...idle, busy: null };

for (const type of ["EC2", "RDS"] as const) {
  test(type + " restricted PostgreSQL reservation snapshots across actors and transitions", async t => {
    const db = createDatabase({ url });
    t.after(db.disconnect);
    const client = db.getClient();
    const [guard] = await client.$queryRaw<{ ok: boolean }[]>`
      SELECT current_database() = 'infrapilot_test' AND current_user = 'infrapilot_test'
        AND current_setting('cluster_name') = ${cluster}
        AND current_setting('server_version_num')::int / 10000 = 17
        AND pg_has_role(current_user, 'infrapilot_app', 'USAGE')
        AND NOT pg_has_role(current_user, 'infrapilot_migrator', 'MEMBER')
        AND NOT has_table_privilege(current_user,'public.audit_operations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_column_privilege(current_user,'public.users','created_at','SELECT') AS ok`;
    assert.equal(guard.ok, true);
    const lookup = createUserLookup(db.getClient);
    async function profile(subject: string) {
      const req = { user: { id: subject } } as Request;
      await requireApplicationUser(lookup)(req, {} as Response, () => {});
      assert.ok(req.applicationUser);
      return req.applicationUser;
    }
    const actor = await profile("isolated-test");
    const peer = await profile("isolated-peer");
    const admin = await profile("isolated-unassigned");
    const ids = type === "EC2" ? ["i-01234567", "i-89abcdef"] : ["db-" + "A".repeat(26), "db-" + "B".repeat(26)];
    async function inventory(rename = false) {
      if (type === "EC2") return discoverEc2Instances(aws, { sts, ec2: { async send() {
        return { Reservations: [{ OwnerId: aws.expectedAccountId,
          Instances: ids.map(InstanceId => ({ InstanceId, Tags: tags })) }] };
      } } });
      return discoverRdsInstances(aws, { sts, rds: { async send() {
        return { DBInstances: ids.map((DbiResourceId, i) => ({ DbiResourceId, Engine: "postgres",
          DBInstanceIdentifier: (rename ? "renamed-" : "demo-") + i, TagList: tags })) };
      } } });
    }
    const items = await inventory();
    assert.equal(items.length, 2);
    let queries = 0;
    const check = createCapabilities(settings, () => ({
      $queryRaw: ((sql: Parameters<PrismaClient["$queryRaw"]>[0]) => {
        queries++;
        return client.$queryRaw(sql);
      }) as PrismaClient["$queryRaw"],
    }));
    assert.deepEqual(await check(actor, type, items), [idle, idle]);
    assert.equal(queries, 1);
    assert.deepEqual(await check(admin, type, items), [unknown, unknown]);
    assert.deepEqual(await check({ ...actor, permissions: [] }, type, items), [unknown, unknown]);
    for (const override of [{ expectedAccountId: "222222222222" }, { region: "us-east-1" }]) {
      const scoped = createCapabilities({ ...settings, aws: { ...aws, ...override } as typeof aws }, db.getClient);
      assert.deepEqual(await scoped(actor, type, items), [unknown, unknown]);
    }
    // PostgreSQL rejects the query in an aborted transaction. Never substitute idle.
    await client.$transaction(async tx => {
      await assert.rejects(tx.$queryRaw`SELECT 1 / 0`);
      assert.deepEqual(await createCapabilities(settings, () => tx)(actor, type, items), [unknown, unknown]);
    });
    const audit = createAuditRepository(db.getClient);
    const target: AuthorizedIntent = {
      actorUserId: peer.id, roles: ["OPERATOR"], resourceType: type, awsResourceId: ids[0],
      action: type === "EC2" ? "EC2_START" : "RDS_START", awsAccountId: aws.expectedAccountId, region: aws.region,
      managedResourceId: type === "EC2" ? "22222222-2222-4222-8222-222222222222" : "33333333-3333-4333-8333-333333333333",
    };
    for (const outcome of ["FAILED", "SUCCEEDED", "UNKNOWN"]) {
      const row = await audit.insert(target, randomUUID());
      assert.ok(row);
      const ref = { ...target, requestId: row.requestId };
      assert.deepEqual(await check(actor, type, items), [busy, idle]);
      await audit.claim(ref, "stopped");
      assert.deepEqual(await check(actor, type, items), [busy, idle]);
      if (outcome === "FAILED") {
        await audit.fail(ref, "IN_PROGRESS", "PREFLIGHT_FAILED");
      } else {
        await audit.accept(ref);
        assert.deepEqual(await check(actor, type, await inventory(true)), [busy, idle]);
        if (outcome === "UNKNOWN") await audit.unknown(ref, "ACCEPTED");
        else await audit.succeed(ref, type === "EC2" ? "running" : "available");
      }
      assert.deepEqual(await check(actor, type, items), [outcome === "UNKNOWN" ? busy : idle, idle]);
    }
  });
}
