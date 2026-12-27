import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { createApp } from "../src/app.js";
import { readEnv } from "../src/config/env.js";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import { AuditOperationStatus } from "../src/generated/prisma/enums.js";
import type { ActivityRow } from "../src/modules/activity/activity.dto.js";
import { createActivityRepository } from "../src/modules/activity/activity.repository.js";
import { createActivityService } from "../src/modules/activity/activity.service.js";
import type { UserLookup } from "../src/modules/users/user.repository.js";
import { env, first, keySet, token } from "./auth.fixture.js";

const row: ActivityRow = {
  requestId: randomUUID(), requestedAt: new Date(), resourceName: "Demo-db", resourceType: "RDS",
  action: "RDS_REBOOT", status: "REQUESTED", environment: "Development", region: "us-west-2",
  own: true, roles: ["ADMIN"], previousState: "available", observedState: null,
  acceptedAt: null, completedAt: null,
};

async function setup(t: TestContext, region = "us-west-2") {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  t.mock.method(console, "info", () => {});
  const state = {
    profile: { id: randomUUID(), status: "ACTIVE", roles: ["ADMIN"],
      permissions: ["activity:readall","rds:read"] } as Awaited<ReturnType<UserLookup>>,
    rows: [] as ActivityRow[], queries: [] as Prisma.Sql[], failure: false,
  };
  const query = async (sql: Prisma.Sql) => {
    state.queries.push(sql);
    if (state.failure) throw Error("private SQL");
    return state.rows;
  };
  const repository = createActivityRepository(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }));
  const service = createActivityService(repository, { AWS_EXPECTED_ACCOUNT_ID: "111111111111", AWS_REGION: region });
  const server = createApp(readEnv(env).auth, async () => state.profile, undefined, undefined, undefined, undefined, service)
    .listen(0, "127.0.0.1");
  t.after(async () => { await server[Symbol.asyncDispose](); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const { port } = address;
  const jwt = token({});
  async function get(status: number, query = "", bearer = jwt) {
    const response = await fetch("http://127.0.0.1:" + port + "/api/v1/activity" + query,
      { headers: bearer ? { Authorization: "Bearer " + bearer } : {} });
    assert.equal(response.status, status, query);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.doesNotMatch(JSON.stringify(body), /private|Bearer|idempotency|cognito|awsRequest|stack|total/i);
    return body;
  }
  return { state, get };
}

test("activity requires an access token and active user before reading", async t => {
  const { state, get } = await setup(t);
  await get(401, "", "");
  await get(401, "", "invalid");
  await get(401, "", token({ token_use: "id" }));
  state.profile!.status = "DISABLED";
  await get(403);
  assert.equal(state.queries.length, 0);
});

test("activity denies missing activity or read grants and non-admin readall", async t => {
  const { state, get } = await setup(t);
  const user = state.profile!;
  user.permissions = ["rds:read"];
  await get(403);
  user.permissions = ["activity:readall"];
  await get(403);
  user.roles = ["OPERATOR"];
  user.permissions.push("ec2:read");
  await get(403);
  assert.equal(state.queries.length, 0);
});

test("activity returns empty history with no counts and binds literal search and bounds", async t => {
  const { state, get } = await setup(t);
  assert.deepEqual(await get(200), { items: [], nextCursor: null });
  assert.equal(state.queries[0].values.at(-1), 21);
  await get(200, "?action=Reboot&search=demo_db&limit=100&resourceType=RDS&status=ACCEPTED");
  const sql = state.queries[1];
  assert.doesNotMatch(sql.text, /demo_db|COUNT\(|INSERT |UPDATE |DELETE /i);
  for (const value of ["demo_db", "REBOOT", "RDS", "ACCEPTED", 101]) assert.ok(sql.values.includes(value));
});

test("activity rejects invalid or duplicate filters, injection and malformed dates and cursors", async t => {
  const { state, get } = await setup(t);
  for (const query of ["limit=0", "limit=101", "limit=1.2", "limit=1&limit=2", "cursor=bad",
    "action=terminate", "search=", "status=toString", "resourceType=S3", "actor=admin",
    "search=%27%20OR%201%3D1--", "search=%25", "search=" + "a".repeat(65),
    "from=2026-02-30T00:00:00Z", "from=2026-03-01T00:00:00Z&to=2026-02-01T00:00:00Z"]) {
    await get(400, "?" + query);
  }
  assert.equal(state.queries.length, 0);
});

for (const status of Object.values(AuditOperationStatus)) {
  test("activity maps only explicit safe fields for " + status, async t => {
    const { state, get } = await setup(t);
    const record = { ...row, status, errorMessage: "private", cognitoSub: "private", idempotencyKey: randomUUID(),
      actorUserId: randomUUID(), awsRequestId: "private", observedState: "private" };
    state.rows = [record];
    const body = await get(200, "?status=" + status);
    const { roles, own, ...safe } = row;
    assert.deepEqual(body.items, [{ ...safe, status, requestedAt: row.requestedAt.toISOString(), actor: "You",
      actorRoles: roles, errorCategory: status === "UNKNOWN" ? "OUTCOME_UNCERTAIN" :
        status === "FAILED" ? "OPERATION_FAILED" : null }]);
  });
}

test("activity fails closed on invalid region", async t => {
  const { state, get } = await setup(t, "us-east-1");
  await get(503);
  assert.equal(state.queries.length, 0);
});

test("activity sanitizes query errors", async t => {
  const { state, get } = await setup(t);
  state.failure = true;
  assert.deepEqual(await get(503), { error: "Activity unavailable" });
});
