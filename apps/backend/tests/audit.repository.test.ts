import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";
import type { AuthorizedIntent, Reference } from "../src/modules/audit/audit.types.js";

const ref: Reference = {
  actorUserId: randomUUID(), managedResourceId: randomUUID(), requestId: randomUUID(), action: "RDS_START",
};
const intent: AuthorizedIntent = {
  ...ref, roles: ["OPERATOR"], region: "us-west-2", resourceType: "RDS",
  awsAccountId: "1".repeat(12), awsResourceId: "db-" + "A".repeat(26),
};

function capture(results: unknown[][] = []) {
  const statements: Prisma.Sql[] = [];
  const query = async (sql: Prisma.Sql) => {
    statements.push(sql);
    return results.shift() ?? [{ requestId: ref.requestId }];
  };
  return { statements, repo: createAuditRepository(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] })) };
}

test("grant SQL allows exactly the repository projection, initial intent and processing fields", () => {
  const sql = readFileSync(new URL(
    "../prisma/migrations/20261226020000_grant_audit_operations/migration.sql", import.meta.url,
  ), "utf8").trim().replace(/\s+/g, " ");
  const grants = [
    "SELECT (request_id, actor_user_id, idempotency_key, managed_resource_id, action, status, updated_at)",
    "INSERT (idempotency_key, actor_user_id, actor_role_snapshot, managed_resource_id, aws_account_id, region, resource_type, aws_resource_id, environment_snapshot, action)",
    "UPDATE (status, previous_state, observed_state, aws_request_id, error_code, error_message, processing_started_at, accepted_at, completed_at, updated_at)",
  ];
  assert.equal(sql, ["BEGIN;", ...grants.map(fields =>
    "GRANT " + fields + " ON TABLE public.audit_operations TO infrapilot_app;"), "COMMIT;"].join(" "));
});

test("authorization requires assignment and active actor, insert uses defaults, replay lookup is private", async () => {
  const { repo, statements } = capture([[], [], []]);
  const key = randomUUID();
  await repo.authorization(intent);
  assert.equal(await repo.insert(intent, key), undefined);
  assert.equal(await repo.findByKey(ref.actorUserId, key), undefined);
  const [auth, insert, lookup] = statements;
  assert.match(auth.text, /JOIN public.user_resource_assignments a ON a.user_id = u.id/);
  assert.match(auth.text, /JOIN public.managed_resources m ON m.id = a.resource_id/);
  assert.match(auth.text, /u.status = 'ACTIVE'/);
  assert.deepEqual(auth.values, [ref.actorUserId, intent.awsAccountId, intent.region, "RDS", intent.awsResourceId]);
  assert.match(insert.text, /ON CONFLICT DO NOTHING/);
  assert.doesNotMatch(insert.text.split("VALUES")[0], /\b(status|id|request_id|previous_state|aws_request_id|error_code|\w+_at)\b/);
  assert.match(lookup.text, /WHERE actor_user_id = \$1::uuid AND idempotency_key = \$2::uuid/);
  assert.deepEqual(lookup.values, [ref.actorUserId, key]);
  for (const sql of statements) {
    assert.ok(!sql.text.includes(key) && !sql.text.includes(ref.actorUserId) && !sql.text.includes(intent.awsResourceId));
    assert.doesNotMatch(sql.text, /SELECT \*|RETURNING \*/);
  }
});

test("all transitions condition on identity and prior status, setting only appropriate milestones", async () => {
  const { repo, statements } = capture();
  const request = randomUUID();
  await repo.claim(ref, "stopped");
  await repo.accept(ref, request);
  await repo.succeed(ref, "available");
  await repo.fail(ref, "IN_PROGRESS", "AWS_REJECTED");
  await repo.unknown(ref, "ACCEPTED");
  assert.ok(statements[1].values.includes(request));
  assert.deepEqual(statements.map(s => s.values.at(-1)), ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "IN_PROGRESS", "ACCEPTED"]);
  const milestones = ["processing_started_at", "accepted_at", "completed_at", "completed_at", undefined];
  statements.forEach(({ text, values }, index) => {
    assert.deepEqual(values.slice(-5, -1), [ref.requestId, ref.actorUserId, ref.managedResourceId, ref.action]);
    assert.match(text, /WHERE request_id = .* AND actor_user_id = .*[\s\S]+AND managed_resource_id = .* AND action = .* AND status = \$\d+::public.audit_operation_status/);
    const fields = text.split("WHERE")[0];
    assert.doesNotMatch(fields, /actor_|request_id = .*::uuid|idempotency|managed_resource|action =|snapshot|requested_at|aws_account_id|aws_resource_id/);
    assert.match(fields, /updated_at = GREATEST\(CURRENT_TIMESTAMP, updated_at\)/);
    assert.deepEqual(fields.match(/(?:processing_started|accepted|completed)_at/g) ?? [], milestones[index] ? [milestones[index]] : []);
    assert.ok(!milestones[index] || fields.includes(milestones[index] + " = GREATEST(CURRENT_TIMESTAMP, updated_at)"));
  });
  assert.deepEqual(Object.keys(repo).sort(), ["accept", "authorization", "claim", "fail", "findByKey", "insert", "succeed", "unknown"]);
});

test("arbitrary failure payloads and states cannot flow into SQL or reopen UNKNOWN", async () => {
  const { repo, statements } = capture();
  const raw = "private stack and tokens";
  await repo.claim(ref, raw);
  await repo.accept(ref, raw);
  await repo.fail(ref, "ACCEPTED", "VERIFIED_FAILURE", raw);
  assert.ok(statements[2].values.includes("VERIFIED_FAILURE"));
  assert.doesNotMatch(JSON.stringify(statements), /private/);
  for (const code of [raw, "constructor", "__proto__", new Error(raw)]) {
    assert.throws(() => repo.fail(ref, "IN_PROGRESS", code as never), { code: "INVALID_CONTEXT" });
  }
  assert.throws(() => repo.fail(ref, "UNKNOWN" as never, "VERIFIED_FAILURE"), { code: "TRANSITION_CONFLICT" });
  assert.equal(statements.length, 3);
});

test("a missed conditional update checks existence only in scope and never retries the write", async () => {
  for (const found of [true, false]) {
    const { repo, statements } = capture([[], found ? [{}] : []]);
    await assert.rejects(repo.claim(ref), { code: found ? "TRANSITION_CONFLICT" : "OPERATION_NOT_FOUND" });
    assert.equal(statements.length, 2);
    assert.match(statements[1].text, /SELECT 1 FROM public.audit_operations WHERE request_id/);
    assert.deepEqual(statements[1].values, [ref.requestId, ref.actorUserId, ref.managedResourceId, ref.action]);
  }
});
