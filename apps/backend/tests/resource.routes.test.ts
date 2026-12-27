import { resourceRef } from "../src/modules/resources/identity.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { createApp } from "../src/app.js";
import { readEnv } from "../src/config/env.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createAssignmentLookup } from "../src/modules/resources/resource.repository.js";
import { createResourceService } from "../src/modules/resources/resource.service.js";
import type { UserLookup } from "../src/modules/users/user.repository.js";
import { env, first, keySet, subject, token } from "./auth.fixture.js";

const account = "1".repeat(12);
const config = { enabled: true, expectedAccountId: account, region: "us-west-2", profile: "infrapilot-dev" } as const;
const EC2 = "i-" + "a".repeat(17);
const RDS = "db-" + "A".repeat(26);
const tags = [{ Key: "Environment", Value: "Development" }, { Key: "ManagedBy", Value: "InfraPilot" },
  { Key: "Secret", Value: "private" }];
const ec2 = { InstanceId: EC2, Tags: tags, ClientToken: "private" };
const rds = { DBInstanceIdentifier: "demo", DbiResourceId: RDS, TagList: tags, Engine: "postgres",
  DBInstanceArn: `arn:aws:rds:us-west-2:${account}:db:demo`, Endpoint: { Address: "private" }, MultiAZ: false };
const expected = {
  EC2: { instanceId: EC2, name: null, instanceType: null, state: null, region: config.region,
    availabilityZone: null, privateIpAddress: null, launchTime: null, environment: "Development" },
  RDS: { dbInstanceIdentifier: "demo", engine: "postgres", engineVersion: null, dbInstanceClass: null,
    status: null, region: config.region, availabilityZone: null, allocatedStorageGiB: null, multiAz: false,
    publiclyAccessible: null, instanceCreateTime: null, environment: "Development" },
};

async function fixture(t: TestContext, type: keyof typeof expected, disabled = false) {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  const logs: string[] = [];
  t.mock.method(console, "info", (line: string) => logs.push(line));
  const id = randomUUID();
  const state = {
    profile: { id, status: "ACTIVE", roles: ["VIEWER"], permissions: ["ec2:read", "rds:read"] } as Awaited<ReturnType<UserLookup>>,
    assigned: true, failure: "", queries: 0, clients: 0, sts: 0, pages: 0, destroyed: 0,
  };
  const scope = disabled ? { enabled: false } as const : config;
  const query = async (_sql: unknown, ...params: string[]) => {
    state.queries++;
    assert.deepEqual(params, disabled ? [type, id] : [account, config.region, type, id]);
    if (state.failure === "database") throw new Error("private SQL");
    if (state.failure === "denied") return [];
    if (disabled) return [{ assigned: state.assigned }];
    return state.assigned
      ? [{ awsAccountId: account, region: config.region, resourceType: type, awsResourceId: type === "EC2" ? EC2 : RDS }]
      : [{ awsAccountId: null, region: null, resourceType: null, awsResourceId: null }];
  };
  const lookup = createAssignmentLookup(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }), scope);
  function page() {
    state.pages++;
    if (state.failure === "timeout") throw Object.assign(new Error("private"), { name: "TimeoutError" });
    if (state.failure === "partial" && state.pages > 1) throw new Error("private page");
    return state.failure === "partial" ? "next" : undefined;
  }
  const service = createResourceService(scope, async (user, kind) => {
    if (state.failure === "internal") throw new Error("private stack");
    return lookup(user, kind);
  }, () => {
    state.clients++;
    return {
      destroy() { state.destroyed++; },
      sts: { async send() {
        state.sts++;
        if (state.failure === "credentials") throw Object.assign(new Error("private"), { name: "ExpiredToken" });
        return { Account: state.failure === "account" ? "2".repeat(12) : account,
          Arn: `arn:aws:sts::${account}:assumed-role/test/session` };
      } },
      ec2: { async send() {
        assert.equal(type, "EC2");
        return { NextToken: page(), Reservations: [
          { OwnerId: "2".repeat(12), Instances: [ec2] },
          { Instances: [
            ...(state.failure === "gone" ? [] : [ec2]),
            { ...ec2, Tags: [] }, { ...ec2, InstanceId: "i-" + "b".repeat(17) },
          ] },
        ] };
      } },
      rds: { async send() {
        assert.equal(type, "RDS");
        return { Marker: page(), DBInstances: [
          ...(state.failure === "gone" ? [] : [rds]),
          { ...rds, DbiResourceId: undefined }, { ...rds, DbiResourceId: "db-" + "B".repeat(26) },
          { ...rds, TagList: [] }, { ...rds, DBInstanceArn: rds.DBInstanceArn.replace("west", "east") },
          { ...rds, DBInstanceArn: rds.DBInstanceArn.replace(account, "2".repeat(12)) },
        ] };
      } },
    };
  });
  const server = createApp(readEnv(env).auth, async sub => {
    assert.equal(sub, subject);
    return state.profile;
  }, service).listen(0, "127.0.0.1");
  t.after(async () => {
    await server[Symbol.asyncDispose]();
    service.destroy();
    assert.equal(state.destroyed, state.clients);
    assert.doesNotMatch(logs.join(" "), /private|Bearer|eyJ|Secret/);
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/api/v1/resources/${type.toLowerCase()}?region=other&role=ADMIN&userId=other&assigned=true`;
  const jwt = token({ roles: ["ADMIN"], permissions: ["ec2:read", "rds:read"] });
  async function request(status: number, bearer = jwt, method = "GET") {
    const response = await fetch(url, { method, headers: {
      ...(bearer && { Authorization: "Bearer " + bearer }), "X-User-Id": "other", "X-AWS-Account": "other",
    } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    if (status !== 200) {
      const errors: Record<number, string> = { 401: "Unauthorized", 403: "Forbidden", 404: "Route not found",
        500: "Internal server error", 503: "Resources unavailable" };
      assert.deepEqual(body, { error: errors[status] });
    }
    return body;
  }
  return { state, request };
}

const empty = { resources: [], count: 0, fetchedAt: null };
for (const type of ["EC2", "RDS"] as const) {
  test(type + " rejects bad tokens, profiles, forged privileges and mutation methods before AWS", async t => {
    const { state, request } = await fixture(t, type);
    await request(401, "");
    await request(401, "invalid");
    const profile = state.profile!;
    state.profile = null;
    await request(403);
    state.profile = { ...profile, status: "DISABLED" };
    await request(403);
    state.profile = { ...profile, roles: ["ADMIN"], permissions: [type === "EC2" ? "rds:read" : "ec2:read"] };
    await request(403);
    state.profile = profile;
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) await request(404, undefined, method);
    assert.equal(state.queries, 0);
    state.failure = "denied";
    await request(403);
    state.failure = "database";
    await request(503);
    state.failure = "internal";
    await request(500);
    assert.equal(state.clients, 0);
  });

  test(type + " returns only assigned public fields, reuses clients and respects revocation", async t => {
    const { state, request } = await fixture(t, type);
    state.profile!.roles = ["ADMIN"];
    state.assigned = false;
    assert.deepEqual(await request(200), empty);
    assert.equal(state.clients, 0);
    state.assigned = true;
    for (const role of ["VIEWER", "OPERATOR"] as const) {
      state.profile!.roles = [role];
      const result = await request(200);
      assert.equal(new Date(result.fetchedAt).toISOString(), result.fetchedAt);
      assert.deepEqual(result, { resources: [{ ...expected[type], resourceRef: resourceRef(
        state.profile!.id, account, config.region, type, type === "EC2" ? EC2 : RDS), lifecycle: {
        enabled: false, allowedActions: [], busy: null,
      } }], count: 1, fetchedAt: result.fetchedAt });
    }
    state.failure = "gone";
    const gone = await request(200);
    assert.deepEqual(gone, { ...empty, fetchedAt: new Date(gone.fetchedAt).toISOString() });
    state.assigned = false;
    assert.deepEqual(await request(200), empty);
    assert.equal(state.clients, 1);
    assert.equal(state.sts, 3);
    assert.equal(state.pages, 3);
  });

  test(type + " disabled integration distinguishes no grants from required discovery", async t => {
    const { state, request } = await fixture(t, type, true);
    await request(503);
    state.assigned = false;
    assert.deepEqual(await request(200), empty);
    assert.equal(state.clients, 0);
  });

  for (const failure of ["credentials", "account", "timeout", "partial"]) {
    test(type + " sanitizes " + failure + " failure without leaking inventory", async t => {
      const { state, request } = await fixture(t, type);
      state.failure = failure;
      await request(503);
      assert.equal(state.sts, 1);
      assert.equal(state.pages, failure === "partial" ? 2 : failure === "timeout" ? 1 : 0);
    });
  }
}
