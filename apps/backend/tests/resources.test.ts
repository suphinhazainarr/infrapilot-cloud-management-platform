import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Request, Response } from "express";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { mapEligibleInstance } from "../src/integrations/aws/ec2/ec2.mapper.js";
import { mapEligibleRdsInstance } from "../src/integrations/aws/rds/rds.mapper.js";
import { validResourceId, type ResourceIdentity } from "../src/modules/resources/identity.js";
import { filterAssigned } from "../src/modules/resources/resource.filter.js";
import { AssignmentLookupUnavailable, createAssignmentLookup } from "../src/modules/resources/resource.repository.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";
import type { Permission } from "../src/modules/users/permissions.js";

const account = "1".repeat(12);
const config = { enabled: true, expectedAccountId: account, region: "us-west-2", profile: "test" } as const;
const ec2 = { awsAccountId: account, region: config.region, resourceType: "EC2", awsResourceId: "i-abcdef01" } as const;
const rds = { ...ec2, resourceType: "RDS", awsResourceId: "db-" + "A".repeat(26) } as const;
const tags = [{ Key: "ManagedBy", Value: "InfraPilot" }, { Key: "Environment", Value: "Development" }];
const instance = mapEligibleInstance({ InstanceId: ec2.awsResourceId, Tags: tags }, config.region, account)!;
const database = { DBInstanceIdentifier: "demo", Engine: "postgres", DbiResourceId: rds.awsResourceId, TagList: tags };
const db = mapEligibleRdsInstance(database, config)!;
const id = "f4cab302-f6c6-43d4-9679-a8320efe4fed";
const sql = readFileSync(new URL("../prisma/migrations/20261225030000_create_resource_assignments/migration.sql", import.meta.url), "utf8");

test("offline schema and SQL declare restricted links, timestamps and unique identities", () => {
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.match(schema, /@@unique\(\[awsAccountId, region, resourceType, awsResourceId\]/);
  assert.match(schema, /@@id\(\[userId, resourceId\]\)/);
  assert.match(sql, /CREATE TYPE public.resource_type AS ENUM \('EC2', 'RDS'\)/);
  assert.match(sql, /CREATE TABLE public.managed_resources \(\s+id UUID NOT NULL DEFAULT gen_random_uuid\(\)/);
  assert.match(sql, /aws_account_id TEXT NOT NULL CHECK .*\[0-9\]\{12\}/);
  assert.match(sql, /region TEXT NOT NULL CHECK \(region = 'us-west-2'\)/);
  assert.match(sql, /resource_type public.resource_type NOT NULL/);
  assert.match(sql, /aws_resource_id TEXT NOT NULL/);
  assert.match(sql, /CREATE UNIQUE INDEX managed_resources_identity_key\s+ON public.managed_resources \(aws_account_id, region, resource_type, aws_resource_id\)/);
  assert.match(sql, /CREATE TABLE public.user_resource_assignments \(\s+user_id UUID NOT NULL,\s+resource_id UUID NOT NULL/);
  for (const name of ["created_at", "assigned_at"]) assert.ok(sql.includes(name + " TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP"));
  assert.match(sql, /PRIMARY KEY \(user_id, resource_id\)/);
  assert.match(sql, /CREATE INDEX .* ON public.user_resource_assignments \(resource_id\)/);
  for (const table of ["users", "managed_resources"]) {
    assert.ok(sql.includes("REFERENCES public." + table + " (id) ON DELETE RESTRICT ON UPDATE RESTRICT"));
  }
});

test("only seven lookup columns granted, no seeds or mutations", () => {
  assert.deepEqual(sql.match(/GRANT[^;]+;/g)?.map(line => line.replace(/\s+/g, " ")), [
    "GRANT SELECT (id, aws_account_id, region, resource_type, aws_resource_id) ON TABLE public.managed_resources TO infrapilot_app;",
    "GRANT SELECT (user_id, resource_id) ON TABLE public.user_resource_assignments TO infrapilot_app;",
  ]);
  assert.doesNotMatch(sql, /\b(INSERT|COPY|TRUNCATE|CASCADE|ALTER|DROP|DELETE FROM|UPDATE public)\b/i);
});

test("JavaScript exercises the SQL pattern text and application validators offline", () => {
  const patterns = [...sql.matchAll(/aws_resource_id ~ '([^']+)'/g)];
  assert.equal(patterns.length, 2);
  for (const type of ["EC2", "RDS"] as const) {
    const regex = new RegExp(patterns[type === "EC2" ? 0 : 1][1]);
    const valid = type === "EC2" ? [ec2.awsResourceId, "i-0123456789abcdef0"] : [rds.awsResourceId];
    for (const value of [...valid, "demo", "db-short", "i-abcdef0", "i-ABCDEF01", "db-" + "a".repeat(26),
      ec2.awsResourceId, rds.awsResourceId, valid[0] + " ", valid[0] + "0"]) {
      assert.equal(validResourceId(type, value), valid.includes(value));
      assert.equal(regex.test(value), valid.includes(value));
    }
  }
});

async function profile(permissions: Permission[] = ["ec2:read", "rds:read"]) {
  const req = { user: { id: "verified" }, body: { id: "other" }, query: { region: "other" } } as unknown as Request;
  await requireApplicationUser(async subject => {
    assert.equal(subject, "verified");
    return { id, status: "ACTIVE", roles: ["ADMIN"], permissions };
  })(req, {} as Response, () => {});
  return req.applicationUser!;
}

function lookup(query: (sql: TemplateStringsArray, ...params: string[]) => Promise<unknown>) {
  return createAssignmentLookup(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }), config);
}

test("trusted profile only, no ADMIN bypass, no cached assignments or client scope overrides", async () => {
  const user = await profile();
  let rows: unknown[] = [ec2, ec2];
  let calls = 0;
  const read = lookup(async (statement, ...params) => {
    calls++;
    assert.deepEqual(params, [account, config.region, "EC2", id]);
    assert.match(statement.join("?"), /WHERE u.id = \?::uuid AND u.status = 'ACTIVE'/);
    return rows;
  });
  assert.equal(await read(JSON.parse(JSON.stringify(user)), "EC2"), null);
  assert.equal(await read(await profile([]), "EC2"), null);
  assert.equal(calls, 0);
  assert.deepEqual(await read(user, "EC2"), [ec2]);
  rows = [{ awsAccountId: null, region: null, resourceType: null, awsResourceId: null }];
  const empty = await read(user, "EC2");
  assert.deepEqual(empty, []);
  assert.deepEqual(filterAssigned(config, empty!, [instance]), []);
  rows = []; // WHERE excludes a missing or disabled user.
  assert.equal(await read(user, "EC2"), null);
  assert.equal(calls, 3);
});

test("malformed, foreign and failed reads reject without partial grants or private detail", async () => {
  const user = await profile();
  for (const bad of [rds, { ...ec2, awsResourceId: "*" }, { ...ec2, awsAccountId: "2".repeat(12) },
    { ...ec2, region: "us-east-1" }, null]) {
    await assert.rejects(lookup(async () => [ec2, bad])(user, "EC2"), AssignmentLookupUnavailable);
  }
  await assert.rejects(lookup(async () => { throw new Error("private"); })(user, "RDS"),
    error => error instanceof AssignmentLookupUnavailable && !String(error).includes("private"));
  assert.deepEqual(await lookup(async () => [rds])(user, "RDS"), [rds]);
});

test("only eligible exact matches survive, even with valid tags or assignments", () => {
  assert.deepEqual(filterAssigned(config, [ec2], [instance, { ...instance, instanceId: "i-aaaaaaaa", name: "hidden" },
    { ...instance, region: "us-east-1" }, { ...instance, awsAccountId: "2".repeat(12) },
    { ...instance, tags: {} }, { ...instance, state: "terminated" }]), [instance]);
  assert.deepEqual(filterAssigned(config, [ec2], [db]), []);
  assert.deepEqual(filterAssigned(config, [rds], []), []);
  assert.deepEqual(filterAssigned(config, [rds], [{ ...db, status: "deleted" }, { ...db, tags: {} }]), []);
  for (const change of [{ awsAccountId: "2".repeat(12) }, { region: "us-east-1" }, { resourceType: "RDS" }]) {
    assert.deepEqual(filterAssigned(config, [{ ...ec2, ...change } as ResourceIdentity], [instance]), []);
  }
});

test("RDS assignment survives rename but excludes replacement with the old name", () => {
  const renamed = mapEligibleRdsInstance({ ...database, DBInstanceIdentifier: "renamed" }, config);
  const replacement = mapEligibleRdsInstance({ ...database, DbiResourceId: "db-" + "B".repeat(26) }, config);
  assert.ok(renamed && replacement);
  assert.deepEqual(filterAssigned(config, [rds], [renamed, replacement]), [renamed]);
});

test("a missing or newly disabled profile cannot read assignments", async () => {
  const user = await profile();
  let status: string | null = "ACTIVE";
  const read = lookup(async statement => {
    assert.match(statement.join("?"), /u.status = 'ACTIVE'/);
    return status === "ACTIVE" ? [rds] : [];
  });
  assert.deepEqual(await read(user, "RDS"), [rds]);
  status = "DISABLED";
  assert.equal(await read(user, "RDS"), null);
  status = null;
  assert.equal(await read(user, "RDS"), null);
});
