import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { createDatabase } from "../src/database/database.client.js";
import { localDatabaseUrl } from "../src/database/database.config.js";
import { createOperationLookup } from "../src/modules/audit/operation.lookup.js";
import { resourceRef } from "../src/modules/resources/identity.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import { createUserLookup } from "../src/modules/users/user.repository.js";

test("restricted actor-only status, current grants, immutable correlation and recovery", async t => {
  const url = localDatabaseUrl(process.env.TEST_DATABASE_URL, "test");
  const cluster = process.env.AUDIT_TEST_CLUSTER;
  assert.ok(url && new URL(url).port === "55432" && process.env.DISPOSABLE_AUDIT_TEST === "true");
  assert.ok(cluster && /^task014g_[a-f0-9]{32}$/.test(cluster));
  const db = createDatabase({ url });
  t.after(db.disconnect);
  const [row] = await db.getClient().$queryRaw<{ ok: boolean }[]>`
    SELECT current_database() = 'infrapilot_test' AND current_user = 'infrapilot_test'
      AND current_setting('cluster_name') = ${cluster}
      AND current_setting('server_version_num')::int / 10000 = 17
      AND pg_has_role(current_user, 'infrapilot_app', 'USAGE')
      AND NOT has_table_privilege(current_user,'public.audit_operations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS ok`;
  assert.equal(row.ok, true);
  async function actor(subject: string) {
    const req = { user: { id: subject } } as Request;
    await requireApplicationUser(createUserLookup(db.getClient))(req, {} as Response, () => {});
    assert.ok(req.applicationUser);
    return req.applicationUser;
  }
  const owner = await actor("isolated-test");
  const peer = await actor("isolated-peer");
  const admin = await actor("isolated-unassigned");
  const account = "111111111111";
  const lookup = createOperationLookup(db.getClient, { AWS_EXPECTED_ACCOUNT_ID: account });
  const request = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa" + n;
  const result = await lookup(owner);
  assert.deepEqual(result.operations.map(r => r.requestId), [request(2), request(1)]);
  assert.equal(result.truncated, false);
  assert.equal(result.operations[0].status, "UNKNOWN");
  assert.equal(result.operations[0].resourceRef,
    resourceRef(owner.id, account, "us-west-2", "RDS", "db-" + "A".repeat(26)));
  assert.deepEqual((await lookup(owner, request(1))).operations, [result.operations[1]]);
  assert.equal((await lookup(owner, request(3))).operations[0].status, "SUCCEEDED");
  assert.deepEqual((await lookup(peer, request(1))).operations, []);
  assert.deepEqual((await lookup(admin, request(4))).operations, []);
  assert.deepEqual((await lookup(admin, request(1))).operations, []);
  assert.deepEqual((await lookup(await actor("isolated-no-grant"), request(5))).operations, []);
  const foreign = createOperationLookup(db.getClient, { AWS_EXPECTED_ACCOUNT_ID: "222222222222" });
  assert.deepEqual((await foreign(owner)).operations, []);
});
