import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { createApp } from "../src/app.js";
import { readEnv } from "../src/config/env.js";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import { createOperationLookup } from "../src/modules/audit/operation.lookup.js";
import type { UserLookup } from "../src/modules/users/user.repository.js";
import { env, first, keySet, token } from "./auth.fixture.js";

const account = "111111111111";
const id = randomUUID();
const row = { requestId: randomUUID(), action: "RDS_STOP", resourceType: "RDS", status: "UNKNOWN",
  awsResourceId: "db-" + "A".repeat(26), updatedAt: new Date(), private: "private" };

async function setup(t: TestContext, region = "us-west-2") {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  t.mock.method(console, "info", () => {});
  const state = {
    profile: { id, status: "ACTIVE", roles: ["ADMIN"], permissions: ["rds:read"] } as Awaited<ReturnType<UserLookup>>,
    owner: id as string, assigned: true, grant: true, failure: false, rows: [row], queries: [] as Prisma.Sql[],
  };
  const query = async (sql: Prisma.Sql) => {
    state.queries.push(sql);
    if (state.failure) throw Error("private SQL");
    const [actor, requested] = sql.values;
    return state.rows.filter(item => state.assigned && state.grant && actor === state.owner &&
      sql.values[sql.values.length - 2] === true &&
      (sql.text.includes("o.request_id =") ? requested === item.requestId : !["FAILED","SUCCEEDED"].includes(item.status)));
  };
  const lookup = createOperationLookup(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }),
    { AWS_EXPECTED_ACCOUNT_ID: account, AWS_REGION: region });
  const server = createApp(readEnv(env).auth, async () => state.profile, undefined, undefined, undefined, lookup)
    .listen(0, "127.0.0.1");
  t.after(async () => { await server[Symbol.asyncDispose](); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  const jwt = token({});
  async function get(code: number, path: string = row.requestId, bearer = jwt) {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1/operations/" + path,
      { headers: bearer ? { Authorization: "Bearer " + bearer } : {} });
    assert.equal(res.status, code);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.doesNotMatch(JSON.stringify(body), /private|actor|awsResourceId|awsAccountId|db-AAAA|Bearer/);
    return body;
  }
  return { get, state };
}

test("both routes authenticate and require ACTIVE profiles", async t => {
  const { get, state } = await setup(t);
  for (const path of ["unresolved", row.requestId]) {
    await get(401, path, "");
    await get(401, path, "bad");
    state.profile!.status = "DISABLED";
    await get(403, path);
  }
  assert.equal(state.queries.length, 0);
});

test("invalid IDs and query overrides fail before the audit lookup", async t => {
  const { get, state } = await setup(t);
  for (const path of ["invalid", "%ZZ", "unresolved?actor=other", row.requestId + "?all=true"]) await get(400, path);
  assert.equal(state.queries.length, 0);
});

test("ADMIN cannot distinguish missing, foreign, unassigned and revoked operations", async t => {
  const { get, state } = await setup(t);
  const missing = await get(404, randomUUID());
  await get(200);
  state.owner = randomUUID();
  assert.deepEqual(await get(404), missing);
  state.owner = id;
  state.assigned = false;
  assert.deepEqual(await get(404), missing);
  state.assigned = true;
  state.grant = false;
  assert.deepEqual(await get(404), missing);
  state.grant = true;
  state.profile!.permissions = ["ec2:read"];
  assert.deepEqual(await get(404), missing);
  assert.deepEqual(await get(200, "unresolved"), { operations: [], truncated: false });
});

for (const status of ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "UNKNOWN", "FAILED", "SUCCEEDED"]) {
  test("read-only receipt and recovery for " + status + " with execution disabled", async t => {
    const { get, state } = await setup(t);
    state.rows = [{ ...row, status }];
    const receipt = await get(200);
    assert.match(receipt.resourceRef, /^[\w-]{43}$/);
    assert.deepEqual(receipt, { requestId: row.requestId, action: row.action, status,
      resourceType: "RDS", resourceRef: receipt.resourceRef, updatedAt: row.updatedAt.toISOString() });
    assert.deepEqual(await get(200, "unresolved"), {
      operations: ["FAILED","SUCCEEDED"].includes(status) ? [] : [receipt], truncated: false,
    });
    for (const sql of state.queries) {
      assert.match(sql.text, /o.actor_user_id = .*::uuid/);
      assert.match(sql.text, /u.status = 'ACTIVE'/);
      assert.match(sql.text, /user_resource_assignments/);
      assert.match(sql.text, /role_permissions/);
      assert.doesNotMatch(sql.text, /UPDATE|DELETE|INSERT|TRUNCATE/);
      assert.ok(sql.values.includes(account) && sql.values.includes("us-west-2"));
    }
    assert.match(state.queries[1].text, /'REQUESTED','IN_PROGRESS','ACCEPTED','UNKNOWN'/);
  });
}

test("unresolved is static and bounded with deterministic ordering and explicit truncation", async t => {
  const { get, state } = await setup(t);
  state.rows = Array.from({ length: 51 }, () => ({ ...row, requestId: randomUUID() }));
  const result = await get(200, "unresolved");
  assert.equal(result.operations.length, 50);
  assert.equal(result.truncated, true);
  assert.match(state.queries[0].text, /ORDER BY o.updated_at DESC, o.request_id DESC LIMIT/);
  assert.equal(state.queries[0].values.at(-1), 51);
});

test("database errors never appear as successful empty recovery", async t => {
  const { get, state } = await setup(t);
  state.failure = true;
  for (const path of ["unresolved", row.requestId]) assert.deepEqual(await get(503, path), { error: "Operations unavailable" });
});

test("invalid regional configuration fails closed", async t => {
  const { get, state } = await setup(t, "us-east-1");
  await get(503);
  assert.equal(state.queries.length, 0);
});
