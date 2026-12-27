import { permissionCodes, resolveAccess, roleNames } from "../src/modules/users/permissions.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Inspect the actual migration literals offline. PostgreSQL execution is a separate check.
const sql = readFileSync(new URL(
  "../prisma/migrations/20261225010000_create_rbac/migration.sql", import.meta.url,
), "utf8");

function pairs(table: string) {
  const statement = sql.split(";").find((part) => part.includes("INSERT INTO public." + table + " "));
  assert.ok(statement, "Missing seed for " + table);
  const values = statement.split("VALUES")[1].split(") AS mapping")[0];
  return values.trim().split(/\s*,\s*(?=\()/).map((row) => {
    const match = /^\('([^']+)',\s*'([^']+)'\)$/.exec(row);
    assert.ok(match, "Unexpected seed row: " + row);
    return [match[1], match[2]];
  });
}

const roles = pairs("roles");
const permissions = pairs("permissions");

// Exercise the SQL pattern in JavaScript without executing the migration.
function permissionCodePattern() {
  const table = sql.match(/CREATE TABLE public\.permissions\s*\(([^;]+)\);/);
  assert.ok(table, "Missing permissions table");
  const check = table[1].match(/CHECK\s*\(\s*code\s*~\s*'([^']+)'\s*\)/);
  assert.ok(check, "Missing permission code CHECK pattern");
  return new RegExp(check[1]);
}

test("the migration pattern accepts all 13 seeded permission codes", () => {
  const pattern = permissionCodePattern();
  assert.equal(permissions.length, 13);
  for (const [, code] of permissions) assert.match(code, pattern);
});

test("the migration pattern rejects invalid resource and action names", () => {
  const pattern = permissionCodePattern();
  for (const code of [
    "EC2:read", "rds:READ", "*:read", "ec2:*", ":read", "metrics:", "read", "",
    " rds:read", "rds:read ", "ec 2:read", "ec2:re ad", "rds:\tread", "metrics:read\n",
    "2ec:read", "2:read", "ec2:read2", "ec2:read:all",
  ]) assert.doesNotMatch(code, pattern);
});

const assignments = pairs("role_permissions");
const viewer = ["ec2:read", "rds:read", "metrics:read"];
const operator = [...viewer, "ec2:start", "ec2:stop", "ec2:reboot", "rds:start", "rds:stop", "rds:reboot"];
const admin = [...operator, "users:read", "users:manage", "roles:assign", "resources:assign"];

test("RBAC catalog has unique UUIDs, three roles and exactly the approved non-destructive codes", () => {
  const ids = [...roles, ...permissions].map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.deepEqual(roles.map(([, name]) => name).sort(), ["ADMIN", "OPERATOR", "VIEWER"]);
  assert.deepEqual(permissions.map(([, code]) => code).sort(), [...admin].sort());
});

for (const [name, expected] of Object.entries({ ADMIN: admin, OPERATOR: operator, VIEWER: viewer })) {
  test(name + " has exactly its approved permissions without duplicates", () => {
    const codes = assignments.filter(([role]) => role === name).map(([, code]) => code);
    assert.deepEqual(codes.sort(), [...expected].sort());
  });
}

test("RBAC migration seeds only catalog tables and grants no privileges or user roles", () => {
  assert.equal(assignments.length, 25);
  const statements = sql.replace(/--[^\n]*/g, "");
  assert.deepEqual([...statements.matchAll(/INSERT\s+INTO\s+(\S+)/gi)].map((match) => match[1]),
    ["public.roles", "public.permissions", "public.role_permissions"]);
  assert.doesNotMatch(statements, /\b(GRANT|REVOKE|TRUNCATE|DROP|ALTER)\b/i);
  assert.doesNotMatch(statements, /\b(UPDATE|DELETE FROM)\s+(public\.)?users\b/i);
});

const active = { id: "f4cab302-f6c6-43d4-9679-a8320efe4fed", status: "ACTIVE" };
for (const [name, codes] of Object.entries({ ADMIN: admin, OPERATOR: operator, VIEWER: viewer })) {
  test("resolves assigned " + name + " permissions", () => {
    const rows = codes.map(code => ({ ...active, name, code }));
    assert.deepEqual(resolveAccess(rows), { ...active, roles: [name], permissions: [...codes].sort() });
  });
}

test("catalog matches seeds and resolution unions, deduplicates and sorts explicit grants", () => {
  assert.deepEqual([...permissionCodes].sort(), [...admin, "activity:readown", "activity:readall"].sort());
  assert.deepEqual([...roleNames].sort(), ["ADMIN", "OPERATOR", "VIEWER"]);
  const viewerRow = { ...active, name: "VIEWER", code: "rds:read" };
  const operatorRow = { ...active, name: "OPERATOR", code: "ec2:start" };
  assert.deepEqual(resolveAccess([viewerRow, operatorRow, { ...operatorRow, code: "rds:read" }, viewerRow]),
    { ...active, roles: ["OPERATOR", "VIEWER"], permissions: ["ec2:start", "rds:read"] });
  assert.deepEqual(resolveAccess([{ ...active, name: null, code: null }]),
    { ...active, roles: [], permissions: [] });
  assert.equal(resolveAccess([viewerRow, { ...operatorRow, name: "ROOT" }]), null);
  assert.equal(resolveAccess([viewerRow, { ...operatorRow, code: "ec2:*" }]), null);
});

test("lookup migration grants only the reviewed columns to the runtime login", () => {
  const grants = readFileSync(new URL(
    "../prisma/migrations/20261225020000_grant_rbac_lookup/migration.sql", import.meta.url,
  ), "utf8");
  assert.deepEqual(grants.trim().split(/\r?\n/), [
    "BEGIN;",
    "GRANT SELECT (id, name) ON TABLE public.roles TO infrapilot_app;",
    "GRANT SELECT (id, code) ON TABLE public.permissions TO infrapilot_app;",
    "GRANT SELECT (user_id, role_id) ON TABLE public.user_roles TO infrapilot_app;",
    "GRANT SELECT (role_id, permission_id) ON TABLE public.role_permissions TO infrapilot_app;",
    "COMMIT;",
  ]);
});
