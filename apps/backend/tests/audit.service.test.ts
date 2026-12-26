import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Request, Response } from "express";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client.js";
import { AuditAction, type AuditOperationStatus } from "../src/generated/prisma/enums.js";
import { discoverEc2Instances } from "../src/integrations/aws/ec2/ec2.service.js";
import { discoverRdsInstances } from "../src/integrations/aws/rds/rds.service.js";
import { createAuditService } from "../src/modules/audit/audit.service.js";
import { createAuditRepository } from "../src/modules/audit/audit.repository.js";
import type { Operation, OperationContext } from "../src/modules/audit/audit.types.js";
import { permissionCodes, type Permission, type Role } from "../src/modules/users/permissions.js";
import { requireApplicationUser } from "../src/modules/users/user.middleware.js";

const account = "1".repeat(12);
const config = { enabled: true, profile: "infrapilot-dev", region: "us-west-2", expectedAccountId: account } as const;
const sts = { async send() { return { Account: account, Arn: "arn:aws:sts::" + account + ":assumed-role/test/session" }; } };
const tags = [{ Key: "Environment", Value: "Development" }, { Key: "ManagedBy", Value: "InfraPilot" }];
const [ec2, other] = await discoverEc2Instances(config, {
  sts, ec2: { async send() {
    return { Reservations: [{ Instances: ["i-aaaaaaaa", "i-bbbbbbbb"].map(InstanceId => ({
      InstanceId, Tags: [...tags, { Key: "Name", Value: "private-name" }], State: { Name: "stopped" as const },
    })) }] };
  } },
});
const [rds] = await discoverRdsInstances(config, {
  sts, rds: { async send() {
    return { DBInstances: [{ DBInstanceIdentifier: "example", DbiResourceId: "db-" + "A".repeat(26),
      Engine: "postgres", DBInstanceStatus: "available", TagList: tags }] };
  } },
});

async function actor(roles: Role[] = ["OPERATOR"], permissions: Permission[] = [...permissionCodes]) {
  const req = { user: { id: "synthetic" } } as Request;
  await requireApplicationUser(async () => ({ id: randomUUID(), status: "ACTIVE", roles, permissions }))(
    req, {} as Response, () => {});
  return req.applicationUser!;
}

// A mock of the query boundary. Simulates unique slots and compare-and-set,
// without claiming to exercise PostgreSQL transaction isolation or permissions.
async function setup() {
  const context: OperationContext = { actor: await actor(), resource: ec2, action: "EC2_START" };
  const resources = new Map([ec2.instanceId, other.instanceId, rds.dbiResourceId].map(id => [id, randomUUID()]));
  const rows: (Operation & { actor: string; key: string; managedResourceId: string })[] = [];
  const calls: Prisma.Sql[] = [];
  const state = { assigned: true, granted: true, active: true, fail: "" };
  async function query(sql: Prisma.Sql) {
    calls.push(sql);
    const text = sql.text.trim();
    if (state.fail && text.startsWith(state.fail)) throw new Error("private SQL");
    const values = sql.values as string[];
    if (text.includes("FROM public.users")) {
      const base = { id: values[0], status: state.active ? "ACTIVE" : "DISABLED", managedResourceId: resources.get(values[4]) };
      return state.assigned ? [
        { ...base, name: "VIEWER", code: "ec2:read" },
        ...permissionCodes.map(code => ({ ...base, name: "OPERATOR", code: state.granted ? code : "ec2:read" })),
      ] : [];
    }
    if (text.startsWith("INSERT")) {
      const [key, actor, , managedResourceId] = values;
      if (rows.some(row => (row.actor === actor && row.key === key) ||
          (row.managedResourceId === managedResourceId && !["SUCCEEDED", "FAILED"].includes(row.status)))) return [];
      const row = { key, actor, managedResourceId, requestId: randomUUID(), status: "REQUESTED" as const,
        action: values.at(-1) as AuditAction };
      rows.push(row);
      return [row];
    }
    if (text.startsWith("UPDATE")) {
      const [requestId, actor, managedResourceId, action, expected] = values.slice(-5);
      const index = rows.findIndex(row => row.requestId === requestId && row.actor === actor &&
        row.managedResourceId === managedResourceId && row.action === action && row.status === expected);
      if (index < 0) return [];
      const status = text.match(/status = '([A-Z_]+)'/)![1] as AuditOperationStatus;
      rows[index] = { ...rows[index], status };
      return [rows[index]];
    }
    if (text.startsWith("SELECT 1")) return rows.filter(row => row.requestId === values[0]);
    return rows.filter(row => row.actor === values[0] && row.key === values[1]);
  }
  const repo = createAuditRepository(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }));
  return { context, repo, service: createAuditService(config, repo), state, rows, calls };
}

for (const action of Object.values(AuditAction)) {
  test(action + " requires its exact grant and records a canonical scoped snapshot", async () => {
    const { context, service, calls, rows } = await setup();
    context.action = action;
    context.resource = action.startsWith("EC2") ? ec2 : rds;
    const permission = action.toLowerCase().replace("_", ":") as Permission;
    context.actor = await actor(["ADMIN"], permissionCodes.filter(code => code !== permission));
    await assert.rejects(service.createOperation(context, randomUUID()), { code: "MISSING_PERMISSION" });
    context.actor = await actor(["OPERATOR"], [permission]);
    const result = await service.createOperation(context, randomUUID());
    assert.equal(result.created, true);
    assert.deepEqual(result.operation, { requestId: rows[0].requestId, action, status: "REQUESTED" });
    assert.deepEqual(calls[1].values.slice(1, 3), [context.actor.id, "OPERATOR,VIEWER"]);
    assert.ok(calls[1].values.includes(context.resource === ec2 ? ec2.instanceId : rds.dbiResourceId));
    assert.doesNotMatch(JSON.stringify(calls), /private-name/);
  });
}

test("rejects untrusted profiles, disabled actors, viewers, unsupported intent and invalid keys", async () => {
  const { context, service, calls } = await setup();
  const create = (changes: Partial<OperationContext>) => service.createOperation({ ...context, ...changes }, randomUUID());
  await assert.rejects(create({ actor: JSON.parse(JSON.stringify(context.actor)) }), { code: "INVALID_CONTEXT" });
  await assert.rejects(create({ actor: { ...context.actor, status: "DISABLED" as never } }), { code: "INVALID_CONTEXT" });
  await assert.rejects(create({ actor: await actor(["VIEWER"]) }), { code: "MISSING_PERMISSION" });
  await assert.rejects(create({ action: "DELETE" as never }), { code: "INVALID_CONTEXT" });
  await assert.rejects(create({ resource: rds }), { code: "UNSUPPORTED_RESOURCE" });
  for (const key of ["", "invalid", "00000000-0000-1000-8000-000000000001"]) {
    await assert.rejects(service.createOperation(context, key), { code: "INVALID_IDEMPOTENCY_KEY" });
  }
  assert.equal(calls.length, 0);
});

test("rejects copied discovery data, production, unknown environments and wrong scope", async () => {
  const { context, repo, service, calls } = await setup();
  assert.ok(Object.isFrozen(ec2) && Object.isFrozen(ec2.tags));
  for (const Environment of ["Development", "Production", "Unknown", null]) {
    const resource = { ...ec2, tags: { ...ec2.tags, Environment } };
    await assert.rejects(service.createOperation({ ...context, resource }, randomUUID()), { code: "RESOURCE_DENIED" });
  }
  for (const override of [{ expectedAccountId: "2".repeat(12) }, { region: "us-east-1" }, { profile: "default" }]) {
    const invalid = createAuditService({ ...config, ...override } as typeof config, repo);
    await assert.rejects(invalid.createOperation(context, randomUUID()), { code: "UNSUPPORTED_RESOURCE" });
  }
  assert.equal(calls.length, 0);
});

test("current assignment, ACTIVE status and action permission are mandatory at creation and claim", async () => {
  for (const field of ["assigned", "active", "granted"] as const) {
    const { context, service, state, rows } = await setup();
    const { operation } = await service.createOperation(context, randomUUID());
    state[field] = false;
    const error = { code: field === "granted" ? "MISSING_PERMISSION" : "RESOURCE_DENIED" };
    await assert.rejects(service.createOperation(context, randomUUID()), error);
    await assert.rejects(service.claimOperation(operation, context), error);
    assert.equal(rows[0].status, "REQUESTED");
  }
});

test("concurrent duplicates yield one receipt, one actor-scoped replay and only one claim", async () => {
  const { service, context, rows } = await setup();
  const key = randomUUID();
  const results = await Promise.all([service.createOperation(context, key), service.createOperation(context, key)]);
  const original = results.find(result => result.created)!.operation;
  const replay = results.find(result => !result.created)!.operation;
  assert.deepEqual(original, replay);
  assert.equal(rows.length, 1);
  for (const copy of [replay, { ...original }]) {
    await assert.rejects(service.claimOperation(copy, context), { code: "TRANSITION_CONFLICT" });
  }
  const claims = await Promise.allSettled([service.claimOperation(original, context), service.claimOperation(original, context)]);
  assert.equal(claims.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(claims.find(result => result.status === "rejected")?.reason.code, "TRANSITION_CONFLICT");
  assert.equal(rows[0].status, "IN_PROGRESS");
});

test("same key rejects changed intent, other actors cannot see a holder and can use an independent target", async () => {
  const { service, context, rows } = await setup();
  const key = randomUUID();
  const { operation } = await service.createOperation(context, key);
  for (const changes of [{ action: AuditAction.EC2_STOP }, { resource: other }]) {
    await assert.rejects(service.createOperation({ ...context, ...changes }, key), { code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(service.claimOperation(operation, { ...context, ...changes }), { code: "RESOURCE_DENIED" });
  }
  const second = { ...context, actor: await actor() };
  await assert.rejects(service.createOperation(second, key), { code: "RESOURCE_BUSY", message: "RESOURCE_BUSY" });
  assert.equal((await service.createOperation({ ...second, resource: other }, key)).created, true);
  assert.equal(rows.length, 2);
});

test("simultaneous requests by two actors have one winner and one busy result", async () => {
  const { service, context } = await setup();
  const second = { ...context, actor: await actor() };
  const results = await Promise.allSettled([context, second].map(c => service.createOperation(c, randomUUID())));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected")?.reason.code, "RESOURCE_BUSY");
});

for (const outcome of ["FAILED", "UNKNOWN", "SUCCEEDED"] as const) {
  for (const accepted of [false, true]) {
    if (!accepted && outcome === "SUCCEEDED") continue;
    test((accepted ? "ACCEPTED" : "IN_PROGRESS") + " to " + outcome + " retains history and enforces the slot", async () => {
      const { context, service } = await setup();
      const key = randomUUID();
      const { operation } = await service.createOperation(context, key);
      await assert.rejects(service.markAccepted(operation), { code: "TRANSITION_CONFLICT" });
      const claimed = await service.claimOperation(operation, context);
      await assert.rejects(service.markSucceeded(claimed), { code: "TRANSITION_CONFLICT" });
      const current = accepted ? await service.markAccepted(claimed, randomUUID()) : claimed;
      if (accepted) {
        assert.equal(current.status, "ACCEPTED");
        await assert.rejects(service.markFailed(claimed, "AWS_REJECTED"), { code: "TRANSITION_CONFLICT" });
      }
      const final = outcome === "FAILED" ? await service.markFailed(current, "VERIFIED_FAILURE")
        : outcome === "UNKNOWN" ? await service.markUnknown(current) : await service.markSucceeded(current, "running");
      assert.equal(final.status, outcome);
      await assert.rejects(service.claimOperation(final, context), { code: "TRANSITION_CONFLICT" });
      await assert.rejects(service.markSucceeded(final), { code: "TRANSITION_CONFLICT" });
      await assert.rejects(service.markFailed(final, "AWS_REJECTED"), { code: "TRANSITION_CONFLICT" });
      assert.deepEqual(await service.createOperation(context, key), { created: false, operation: final });
      const next = service.createOperation(context, randomUUID());
      if (outcome === "UNKNOWN") await assert.rejects(next, { code: "RESOURCE_BUSY" });
      else assert.equal((await next).created, true);
    });
  }
}

test("database failures before recording and after claim are sanitized and never imply success", async () => {
  const { state, service, context, rows } = await setup();
  const error = { code: "AUDIT_UNAVAILABLE", message: "AUDIT_UNAVAILABLE" };
  for (const fail of ["SELECT", "INSERT"]) {
    state.fail = fail;
    await assert.rejects(service.createOperation(context, randomUUID()), error);
    assert.equal(rows.length, 0);
  }
  state.fail = "";
  const { operation } = await service.createOperation(context, randomUUID());
  const claimed = await service.claimOperation(operation, context);
  state.fail = "UPDATE";
  await assert.rejects(service.markAccepted(claimed), error);
  assert.equal(rows[0].status, "IN_PROGRESS");
});
