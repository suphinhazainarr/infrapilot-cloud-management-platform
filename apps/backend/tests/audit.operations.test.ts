import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { AuditAction, AuditOperationStatus } from "../src/generated/prisma/enums.js";
import { validResourceId } from "../src/modules/resources/identity.js";
import { roleNames } from "../src/modules/users/permissions.js";

// Offline contract checks only. No SQL is executed by this suite.
const migration = new URL("../prisma/migrations/20261226010000_create_audit_operations/migration.sql", import.meta.url);
const sql = readFileSync(migration, "utf8").replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8").replace(/\s+/g, " ");

function literals(fragment: string) {
  return [...fragment.matchAll(/'([^']+)'/g)].map(match => match[1]);
}

test("audit enums match the six approved actions and six operation statuses", () => {
  const actions = ["EC2_START", "EC2_STOP", "EC2_REBOOT", "RDS_START", "RDS_STOP", "RDS_REBOOT"];
  const statuses = ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "SUCCEEDED", "FAILED", "UNKNOWN"];
  assert.deepEqual(Object.values(AuditAction), actions);
  assert.deepEqual(Object.values(AuditOperationStatus), statuses);
  assert.deepEqual(literals(sql.match(/CREATE TYPE public.audit_action AS ENUM \([^)]+\)/)?.[0] ?? ""), actions);
  assert.deepEqual(literals(sql.match(/CREATE TYPE public.audit_operation_status AS ENUM \([^)]+\)/)?.[0] ?? ""), statuses);
  assert.match(sql, /action public.audit_action NOT NULL, status public.audit_operation_status NOT NULL DEFAULT 'REQUESTED'/);
});

test("operation identities are generated, unique and scoped to the actor", () => {
  assert.match(sql, /\( id UUID NOT NULL DEFAULT gen_random_uuid\(\), request_id UUID NOT NULL DEFAULT gen_random_uuid\(\), idempotency_key UUID NOT NULL/);
  assert.match(sql, /PRIMARY KEY \(id\)/);
  assert.match(sql, /UNIQUE \(request_id\)/);
  assert.match(sql, /UNIQUE \(actor_user_id, idempotency_key\)/);
  assert.ok(schema.includes("@@unique([actorUserId, idempotencyKey])"));
  const pattern = sql.match(/idempotency_key::text ~ '([^']+)'/);
  assert.ok(pattern);
  const key = "01900000-aaaa-4bbb-8ccc-000000000001";
  assert.match(key, new RegExp(pattern[1]));
  assert.doesNotMatch(key.replace("4bbb", "1bbb"), new RegExp(pattern[1]));
});

test("required references preserve the actor and bind the whole registered identity", () => {
  assert.match(sql, /actor_user_id UUID NOT NULL, actor_role_snapshot TEXT\[\] NOT NULL/);
  assert.match(sql, /managed_resource_id UUID NOT NULL, aws_account_id TEXT NOT NULL, region TEXT NOT NULL, resource_type public.resource_type NOT NULL, aws_resource_id TEXT NOT NULL/);
  assert.match(sql, /FOREIGN KEY \(actor_user_id\) REFERENCES public.users \(id\) ON DELETE RESTRICT ON UPDATE RESTRICT/);
  const parent = "public.managed_resources (id, aws_account_id, region, resource_type, aws_resource_id)";
  assert.ok(sql.includes("CREATE UNIQUE INDEX managed_resources_audit_identity_key ON " + parent));
  assert.ok(sql.includes("FOREIGN KEY (managed_resource_id, aws_account_id, region, resource_type, aws_resource_id) " +
    "REFERENCES " + parent + " ON DELETE RESTRICT ON UPDATE RESTRICT"));
  assert.ok(schema.includes("@@unique([awsAccountId, region, resourceType, awsResourceId], map: \"managed_resources_identity_key\")"));
  assert.ok(schema.includes("@@id([userId, resourceId])"));
  assert.match(schema, /actor User @relation\(fields: \[actorUserId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict/);
  assert.match(schema, /managedResource ManagedResource @relation\(fields: \[managedResourceId, awsAccountId, region, resourceType, awsResourceId\].*onDelete: Restrict, onUpdate: Restrict/);
});

test("snapshots require canonical nonempty role sets and bounded display and error fields", () => {
  const sets = [...sql.matchAll(/ARRAY\[([^\]]+)\]/g)].map(match => literals(match[1]).join(","));
  const expected = Array.from({ length: 2 ** roleNames.length - 1 }, (_, i) =>
    roleNames.filter((_, bit) => ((i + 1) & (1 << bit)) !== 0).join(","));
  assert.deepEqual(sets.sort(), expected.sort());
  assert.match(sql, /resource_name_snapshot VARCHAR\(256\), environment_snapshot VARCHAR\(32\) NOT NULL/);
  assert.match(sql, /previous_state VARCHAR\(64\), observed_state VARCHAR\(64\), aws_request_id VARCHAR\(128\), error_code VARCHAR\(64\), error_message VARCHAR\(512\)/);
  assert.ok(sql.includes("error_message !~ '[[:cntrl:]]'"));
  assert.doesNotMatch(sql, /\bJSONB?\b/i);
});

test("target constraints pair the correct actions with the existing regional ID formats", () => {
  assert.ok(sql.includes("aws_account_id ~ '^[0-9]{12}$' AND region = 'us-west-2' AND environment_snapshot = 'Development'"));
  const branches = [...sql.matchAll(/resource_type = '(\w+)' AND aws_resource_id ~ '([^']+)' AND action IN \(([^)]+)\)/g)];
  assert.equal(branches.length, 2);
  for (const [index, type] of (["EC2", "RDS"] as const).entries()) {
    const [, service, pattern, actions] = branches[index];
    assert.equal(service, type);
    assert.deepEqual(literals(actions), ["START", "STOP", "REBOOT"].map(action => type + "_" + action));
    for (const value of ["i-01234567", "i-" + "a".repeat(17), "db-" + "B".repeat(26),
      "db-" + "z".repeat(26), "display-name", "i-123", "", "*"]) {
      assert.equal(new RegExp(pattern).test(value), validResourceId(type, value));
    }
  }
});

test("timestamps distinguish acceptance, processing and terminal outcomes", () => {
  assert.equal(sql.match(/TIMESTAMPTZ\(3\)/g)?.length, 5);
  for (const name of ["requested_at", "updated_at"]) {
    assert.ok(sql.includes(name + " TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP"));
  }
  for (const condition of [
    "(status = 'REQUESTED') = (processing_started_at IS NULL)",
    "(status IN ('SUCCEEDED', 'FAILED')) = (completed_at IS NOT NULL)",
    "status <> 'ACCEPTED' OR accepted_at IS NOT NULL",
    "accepted_at IS NULL OR status NOT IN ('REQUESTED', 'IN_PROGRESS')",
    "isfinite(requested_at) AND isfinite(updated_at) AND updated_at >= requested_at",
    "processing_started_at BETWEEN requested_at AND updated_at",
    "accepted_at BETWEEN processing_started_at AND updated_at",
    "completed_at BETWEEN COALESCE(accepted_at, processing_started_at) AND updated_at",
  ]) assert.ok(sql.includes(condition), condition);
});

test("one unresolved operation per target includes UNKNOWN and excludes terminal rows", () => {
  const index = sql.match(/CREATE UNIQUE INDEX audit_operations_one_unresolved_per_resource ON public.audit_operations \(managed_resource_id\) WHERE status IN \(([^)]+)\);/);
  assert.ok(index);
  assert.deepEqual(literals(index[1]), ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "UNKNOWN"]);
  for (const prefix of ["actor_user_id, ", "managed_resource_id, ", "status, ", ""]) {
    assert.ok(sql.includes("ON public.audit_operations (" + prefix + "requested_at);"));
  }
});

test("migration only creates audit objects and the parent FK index, with no grants or data changes", () => {
  const statements = sql.split(";").map(text => text.trim()).filter(Boolean);
  assert.equal(statements.shift(), "BEGIN");
  assert.equal(statements.pop(), "COMMIT");
  for (const statement of statements) {
    assert.match(statement, /^CREATE (TYPE public.audit_|TABLE public.audit_operations |(?:UNIQUE )?INDEX (?:audit_operations_|managed_resources_audit_identity_key ))/);
  }
  assert.doesNotMatch(sql, /\b(GRANT|REVOKE|DROP|TRUNCATE|CASCADE|INSERT|ALTER|COPY|infrapilot_app)\b/i);
  assert.doesNotMatch(sql.replaceAll("ON DELETE RESTRICT ON UPDATE RESTRICT", ""), /\b(DELETE|UPDATE)\b/i);
});
