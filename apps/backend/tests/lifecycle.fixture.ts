import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { createApp } from "../src/app.js";
import { AuditError } from "../src/modules/audit/audit.errors.js";
import type { AuditRepository } from "../src/modules/audit/audit.repository.js";
import type { Operation } from "../src/modules/audit/audit.types.js";
import type { Permission, Role } from "../src/modules/users/permissions.js";
import { token } from "./auth.fixture.js";

const original = token({ roles: ["ADMIN"], permissions: ["ec2:start"] });
const confirmed = '{"confirmed":true}';

export function mockAudit(resourceType: "EC2" | "RDS", instanceId: string, account: string, permissions: Permission[]) {
  const events: string[] = [];
  const actorId = randomUUID();
  const resourceId = randomUUID();
  const state = {
    status: "ACTIVE", roles: ["OPERATOR"] as Role[], permissions,
    assigned: true, owner: account, stsAccount: account, protected: false as boolean | undefined,
    failure: "", response: "", beforeInsert: async () => {}, change: () => {}, keys: new Map<string, Operation>(),
    factories: 0, destroyed: 0, code: "", provider: "" as string | undefined, evidence: undefined as "rebooting" | undefined,
  };

  // Simulate the database predicates in memory. No SQL or live AWS calls.
  function transition(expected: Operation["status"], status: Operation["status"]) {
    events.push(status);
    if (state.failure === status) throw new Error("private SQL");
    const entry = [...state.keys].find(([, row]) => row.status === expected);
    if (!entry) throw new AuditError("TRANSITION_CONFLICT");
    const next = { ...entry[1], status };
    state.keys.set(entry[0], next);
    return next;
  }
  const repo: AuditRepository = {
    async authorization(intent) {
      events.push("authorize");
      if (!state.assigned || intent.actorUserId !== actorId || intent.awsResourceId !== instanceId ||
          intent.resourceType !== resourceType || intent.awsAccountId !== account || intent.region !== "us-west-2") return [];
      return state.permissions.map(code => ({
        id: actorId, status: state.status, name: state.roles[0], code, managedResourceId: resourceId,
      }));
    },
    async findByKey(actor, key) {
      const row = state.keys.get(key);
      return actor === actorId && row ? { ...row, managedResourceId: resourceId } : undefined;
    },
    async insert(intent, key) {
      await state.beforeInsert();
      if (state.failure === "insert") throw new Error("private database failure");
      if (state.keys.has(key) || [...state.keys.values()].some(row => !["FAILED", "SUCCEEDED"].includes(row.status))) return;
      events.push("REQUESTED");
      const operation: Operation = { requestId: randomUUID(), action: intent.action, status: "REQUESTED" };
      state.keys.set(key, operation);
      return operation;
    },
    async claim() { return transition("REQUESTED", "IN_PROGRESS"); },
    async accept(_ref, id, evidence) {
      state.provider = id;
      state.evidence = evidence;
      return transition("IN_PROGRESS", "ACCEPTED");
    },
    async fail(_ref, expected, code) { state.code = code; return transition(expected, "FAILED"); },
    async unknown(_ref, expected) { return transition(expected, "UNKNOWN"); },
    async succeed() { return assert.fail("unexpected completion"); },
  };
  return { state, events, repo, actorId };
}

export async function httpFixture(t: TestContext, fixture: ReturnType<typeof mockAudit>,
  options: { auth: Parameters<typeof createApp>[0] }, pathPrefix: string,
  service?: Parameters<typeof createApp>[3], rds?: Parameters<typeof createApp>[4]) {
  const { state, actorId } = fixture;
  const server = createApp(options.auth, async () => ({
    id: actorId, status: state.status, roles: state.roles, permissions: state.permissions,
  }), undefined, service, rds).listen(0, "127.0.0.1");
  t.after(async () => {
    await server[Symbol.asyncDispose]();
    assert.equal(state.destroyed, state.factories);
  });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const port = addr.port;

  const statuses: number[] = [];
  async function post(expected: number | number[], { path = pathPrefix + "/start", body = confirmed,
    key = randomUUID() as string | string[] | null, jwt = original, type = "application/json" } = {}) {
    const req = request("http://127.0.0.1:" + port + "/api/v1/resources/" + path, {
      method: "POST", headers: {
        ...(jwt && { Authorization: "Bearer " + jwt }), ...(key && { "Idempotency-Key": key }),
        "Content-Type": type, "Content-Length": Buffer.byteLength(body),
      },
    });
    req.end(body);
    const [res] = await once(req, "response") as [IncomingMessage];
    const result = await json(res) as Record<string, unknown>;
    if (Array.isArray(expected)) {
      assert.ok(expected.includes(res.statusCode!), JSON.stringify(result));
      statuses.push(res.statusCode!);
    } else assert.equal(res.statusCode, expected, JSON.stringify(result));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.doesNotMatch(JSON.stringify(result), /private|Bearer|stack|SELECT|Prisma|awsAccountId|actorUserId/i);
    return result;
  }
  return { post, statuses };
}
