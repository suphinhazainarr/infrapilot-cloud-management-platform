import { mockAudit, httpFixture } from "./lifecycle.fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import {
  DescribeInstanceAttributeCommand, DescribeInstancesCommand, EC2Client, EC2ServiceException, RebootInstancesCommand,
  StartInstancesCommand, StopInstancesCommand, type Instance,
} from "@aws-sdk/client-ec2";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { readEnv } from "../src/config/env.js";
import { mutationTransport } from "../src/integrations/aws/aws.clients.js";
import { dispatchEc2, type LifecycleClients } from "../src/integrations/aws/ec2/ec2.lifecycle.js";
import { IneligibleState } from "../src/integrations/aws/lifecycle.js";
import { createEc2LifecycleService } from "../src/modules/resources/ec2.lifecycle.service.js";
import { env, first, keySet, token } from "./auth.fixture.js";

const account = "1".repeat(12);
const instanceId = "i-0123456789abcdef0";
const enabled = {
  ...env, AWS_INTEGRATION_ENABLED: "true", AWS_LIFECYCLE_ENABLED: "true",
  AWS_PROFILE: "infrapilot-dev", AWS_EXPECTED_ACCOUNT_ID: account, NODE_ENV: "development",
};
const stopped = { Name: "stopped", Code: 80 } as const;
const running = { Name: "running", Code: 16 } as const;

test("execution is opt-in, development only and requires the approved integrated profile", () => {
  assert.equal(readEnv({ ...enabled, AWS_LIFECYCLE_ENABLED: undefined }).lifecycleEnabled, false);
  for (const override of [
    { AWS_LIFECYCLE_ENABLED: "TRUE" }, { AWS_LIFECYCLE_ENABLED: "" }, { AWS_LIFECYCLE_ENABLED: "1" },
    { AWS_INTEGRATION_ENABLED: "false" }, { AWS_PROFILE: "other" }, { NODE_ENV: "production" },
    { AWS_REGION: "us-east-1" },
  ]) assert.throws(() => readEnv({ ...enabled, ...override }));
});

test("the mutation SDK configuration makes one attempt even on a retryable transport error", async () => {
  let attempts = 0;
  const client = new EC2Client({
    ...mutationTransport, region: "us-west-2",
    credentials: { accessKeyId: "offline", secretAccessKey: "offline" },
    requestHandler: {
      async handle() {
        attempts++;
        throw Object.assign(new Error("offline"), { name: "TimeoutError" });
      },
    },
  });
  try {
    assert.equal(await client.config.maxAttempts(), 1);
    await assert.rejects(client.send(new RebootInstancesCommand({ InstanceIds: [instanceId] })), { name: "TimeoutError" });
    assert.equal(attempts, 1);
  } finally {
    client.destroy();
  }
});

type Mutation = StartInstancesCommand | StopInstancesCommand | RebootInstancesCommand;

async function fixture(t: TestContext, active = true, reconcile = true, rebootApproved = false) {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  t.mock.method(console, "info", () => {});
  const providerId = randomUUID();
  const instance: Instance = {
    InstanceId: instanceId, State: stopped, Placement: { AvailabilityZone: "us-west-2a" }, RootDeviceType: "ebs",
    Tags: [{ Key: "ManagedBy", Value: "InfraPilot" }, { Key: "Environment", Value: "Development" }],
  };
  const mock = mockAudit("EC2", instanceId, account, ["ec2:start", "ec2:stop", "ec2:reboot"]);
  const { state, repo, events } = mock;
  const mutations: Mutation[] = [];
  const descriptions: DescribeInstancesCommand[] = [];
  const attributes: DescribeInstanceAttributeCommand[] = [];
  const $metadata = { httpStatusCode: 200, requestId: providerId, attempts: 1 };
  const options = readEnv({ ...enabled, AWS_LIFECYCLE_ENABLED: String(active), AWS_EC2_REBOOT_ENABLED: String(rebootApproved),
    AWS_EC2_RECONCILIATION_ENABLED: String(reconcile), AWS_RDS_RECONCILIATION_ENABLED: "true" });
  const service = createEc2LifecycleService(options, repo, async () => {
    state.factories++;
    return {
      destroy() { state.destroyed++; },
      sts: { async send() {
        events.push("sts");
        return { Account: state.stsAccount, Arn: "arn:aws:sts::" + state.stsAccount + ":assumed-role/test/session" };
      } },
      ec2: { async send(command: DescribeInstancesCommand | DescribeInstanceAttributeCommand) {
        if (command instanceof DescribeInstanceAttributeCommand) {
          attributes.push(command);
          if (state.failure === "attribute") throw new Error("private AWS error");
          return { InstanceId: instanceId, DisableApiStop: { Value: state.protected } };
        }
        descriptions.push(command);
        events.push("describe");
        if (events.includes("IN_PROGRESS")) state.change();
        return { Reservations: [{ OwnerId: state.owner, Instances: [instance] }] };
      } },
      mutation: { async send(command: Mutation, options: { abortSignal: AbortSignal }) {
        mutations.push(command);
        events.push("dispatch");
        if (!options.abortSignal) throw new Error("no deadline");
        if (state.response === "reject") throw new EC2ServiceException({
          name: "UnauthorizedOperation", $fault: "client", $metadata: { ...$metadata, httpStatusCode: 403 },
          message: "private rejection",
        });
        if (state.response === "timeout") throw Object.assign(new Error("private timeout"), { name: "TimeoutError" });
        if (state.response === "network") throw new TypeError("private connection reset");
        if (state.response === "malformed") return { $metadata };
        if (state.response === "server") return { $metadata: { ...$metadata, httpStatusCode: 500 } };
        if (command instanceof RebootInstancesCommand) return { $metadata };
        const start = command instanceof StartInstancesCommand;
        const change = { InstanceId: state.response === "wrong" ? "i-aaaaaaaa" : instanceId,
          PreviousState: start ? stopped : running, CurrentState: { Name: start ? "pending" : "stopping" } };
        return { $metadata, [start ? "StartingInstances" : "StoppingInstances"]: [change] };
      } },
    } as unknown as LifecycleClients;
  });
  const { post, statuses } = await httpFixture(t, mock, options, "ec2/" + instanceId, service);
  return { state, instance, post, events, statuses, mutations, descriptions, attributes, providerId };
}

test("disabled routes require authentication without initializing AWS or creating records", async t => {
  const { post, state } = await fixture(t, false);
  await post(401, { jwt: "" });
  await post(401, { jwt: "invalid" });
  await post(401, { jwt: token({ token_use: "id" }) });
  await post(503);
  await post(403, { path: "rds/example/start" });
  await post(404, { path: "ec2/" + instanceId + "/terminate" });
  assert.equal(state.factories, 0);
  assert.equal(state.keys.size, 0);
});

test("strict JSON, UUIDv4, duplicate header, path and query validation", async t => {
  const { post, state } = await fixture(t);
  for (const key of [null, "bad", "00000000-0000-1000-8000-000000000001", [randomUUID(), randomUUID()]]) {
    await post(400, { key });
  }
  for (const body of ["", "{}", "null", "{", '{"confirmed":false}', '{"confirmed":"true"}',
    '{"confirmed":false,"confirmed":true}', ...["actor", "role", "environment", "region", "account", "Force",
      "Hibernate", "SkipOsShutdown", "InstanceIds"].map(key => JSON.stringify({ confirmed: true, [key]: true }))]) {
    await post(400, { body });
  }
  await post(400, { path: "ec2/i-not-valid/start" });
  await post(400, { path: "ec2/" + instanceId + "/start?force=true" });
  await post(400, { type: "text/plain" });
  await post(413, { body: " ".repeat(102401) });
  assert.equal(state.factories, 0);
});

test("disabled, viewer, missing permission and unassigned ADMIN fail before AWS", async t => {
  const { post, state } = await fixture(t);
  state.status = "DISABLED";
  await post(403);
  state.status = "ACTIVE";
  state.roles = ["VIEWER"];
  await post(403);
  state.roles = ["ADMIN"];
  state.permissions = ["ec2:stop"];
  await post(403);
  state.permissions = ["ec2:start"];
  state.assigned = false;
  await post(404);
  assert.equal(state.factories, 0);
  assert.equal(state.keys.size, 0);
});

for (const action of ["start", "stop"]) {
  test(action + " claims, rechecks and sends only a single instance ID, then replays without AWS", async t => {
    const { post, instance, state, events, descriptions, mutations, attributes, providerId } =
      await fixture(t, true, true, true);
    instance.State = action === "start" ? stopped : running;
    const input = { path: "ec2/" + instanceId + "/" + action, key: randomUUID() };
    const result = await post(202, input);
    assert.deepEqual(result, { requestId: state.keys.get(input.key)?.requestId, instanceId,
      action: "EC2_" + action.toUpperCase(), status: "ACCEPTED" });
    assert.equal(state.provider, providerId);
    assert.deepEqual(events, ["authorize", "sts", "describe", "authorize", "REQUESTED", "authorize",
      "IN_PROGRESS", "sts", "describe", "authorize", "dispatch", "ACCEPTED"]);
    assert.equal(descriptions.length, 2);
    for (const command of descriptions) {
      assert.ok(command instanceof DescribeInstancesCommand);
      assert.deepEqual(command.input, { InstanceIds: [instanceId] });
    }
    assert.equal(attributes.length, action === "stop" ? 2 : 0);
    for (const command of attributes) assert.deepEqual(command.input, { InstanceId: instanceId, Attribute: "disableApiStop" });
    const Command = action === "start" ? StartInstancesCommand : StopInstancesCommand;
    assert.ok(mutations[0] instanceof Command);
    assert.deepEqual(mutations[0].input, { InstanceIds: [instanceId] });
    instance.State = { Name: "pending" };
    assert.deepEqual(await post(200, input), result);
    await post(409, { key: input.key, path: "ec2/" + instanceId + "/" + (action === "start" ? "stop" : "start") });
    assert.equal(state.factories, 1);
    assert.equal(mutations.length, 1);
  });
}

test("identity, instance ID, owner, region and all required tags fail closed", async t => {
  const { post, state, instance, mutations } = await fixture(t);
  state.stsAccount = "2".repeat(12);
  await post(503);
  state.stsAccount = account;
  state.owner = "";
  await post(404);
  state.owner = "2".repeat(12);
  await post(404);
  state.owner = account;
  instance.InstanceId = "i-aaaaaaaa";
  await post(404);
  instance.InstanceId = instanceId;
  instance.Placement = { AvailabilityZone: "us-east-1a" };
  await post(404);
  instance.Placement = { AvailabilityZone: "us-west-2a" };
  const [managed, dev] = instance.Tags!;
  for (const tags of [[], [managed], [dev], [managed, dev, dev], [managed, dev, { ...dev, Value: "Production" }],
    [managed, { ...dev, Value: "Production" }], [managed, { ...dev, Value: "Unknown" }]]) {
    instance.Tags = tags;
    await post(404);
  }
  assert.equal(state.keys.size + mutations.length, 0);
});

test("state, storage, management and stop protection must be explicitly eligible", async t => {
  const { post, instance, state, mutations } = await fixture(t);
  for (const Name of ["pending", "stopping", "shutting-down", "running", undefined] as const) {
    instance.State = { Name, Code: 80 };
    await post(409);
  }
  instance.State = { Name: "terminated", Code: 48 };
  await post(404);
  instance.State = stopped;
  instance.InstanceLifecycle = "spot";
  await post(409);
  delete instance.InstanceLifecycle;
  instance.Tags!.push({ Key: "aws:autoscaling:groupName", Value: "example" });
  await post(409);
  instance.Tags!.pop();
  const path = "ec2/" + instanceId + "/stop";
  await post(409, { path });
  await post(503, { path: "ec2/" + instanceId + "/reboot" });
  instance.State = running;
  instance.RootDeviceType = "instance-store";
  await post(409, { path });
  instance.RootDeviceType = "ebs";
  state.protected = true;
  await post(409, { path });
  state.protected = undefined;
  await post(503, { path });
  state.failure = "attribute";
  await post(503, { path });
  assert.equal(state.keys.size + mutations.length, 0);
});

for (const revoked of ["assignment", "role", "profile", "state", "tags", "dependency"]) {
  test("post-claim " + revoked + " change records a pre-dispatch failure", async t => {
    const { state, post, instance, mutations } = await fixture(t);
    state.change = () => {
      if (revoked === "assignment") state.assigned = false;
      if (revoked === "role") {
        state.roles = ["VIEWER"];
        state.permissions = ["ec2:read"];
      }
      if (revoked === "profile") state.status = "DISABLED";
      if (revoked === "state") instance.State = running;
      if (revoked === "tags") instance.Tags = [];
      if (revoked === "dependency") throw new Error("private AWS failure");
    };
    const key = randomUUID();
    const result = await post(revoked === "role" ? 403 : revoked === "state" ? 409 : revoked === "dependency" ? 503 : 404, { key });
    assert.equal(result.requestId, state.keys.get(key)?.requestId);
    assert.equal(state.keys.get(key)?.status, "FAILED");
    assert.equal(mutations.length, 0);
  });
}

test("insert and claim failures prevent dispatch", async t => {
  const { post, state, mutations } = await fixture(t);
  state.failure = "insert";
  await post(503);
  assert.equal(state.keys.size, 0);
  state.failure = "IN_PROGRESS";
  const key = randomUUID();
  await post(503, { key });
  assert.equal(state.keys.get(key)?.status, "REQUESTED");
  await post(200, { key });
  assert.equal(mutations.length, 0);
});

for (const sameKey of [true, false]) {
  test("concurrent inserts for a single target dispatch once, same key = " + sameKey, async t => {
    const { post, state, mutations, statuses } = await fixture(t);
    // Both calls must reach INSERT before either mock transaction can win.
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const timeout = setTimeout(release, 5_000);
    t.after(() => clearTimeout(timeout));
    let count = 0;
    state.beforeInsert = async () => {
      if (++count === 2) release();
      await barrier;
    };
    const key = randomUUID();
    const expected = sameKey ? [200, 202] : [202, 409];
    await Promise.all([post(expected, { key }), post(expected, { key: sameKey ? key : randomUUID() })]);
    assert.equal(count, 2);
    assert.deepEqual(statuses.sort(), expected);
    assert.equal((await post(409)).error, "Operation conflict");
    assert.equal(mutations.length, 1);
    assert.equal(state.keys.size, 1);
  });
}

test("new stop protection after the claim prevents StopInstances", async t => {
  const { state, post, instance, mutations } = await fixture(t);
  instance.State = running;
  state.change = () => { state.protected = true; };
  await post(409, { path: "ec2/" + instanceId + "/stop" });
  assert.equal(state.code, "STATE_CONFLICT");
  assert.equal(mutations.length, 0);
});

test("Reboot defaults off and requires lifecycle and service-specific observation", async t => {
  const both = { ...enabled, AWS_EC2_RECONCILIATION_ENABLED: "true", AWS_RDS_RECONCILIATION_ENABLED: "true" };
  assert.equal(readEnv(both).ec2RebootApproved, false);
  assert.equal(readEnv(both).rdsRebootApproved, false);
  for (const key of ["AWS_EC2_REBOOT_ENABLED","AWS_RDS_REBOOT_ENABLED"]) {
    for (const invalid of ["", "TRUE", "1", "yes"]) assert.throws(() => readEnv({ ...both, [key]: invalid }));
    const parsed = readEnv({ ...both, [key]: "true" });
    assert.equal(parsed.ec2RebootApproved, false);
    assert.equal(parsed.rdsRebootApproved, key === "AWS_RDS_REBOOT_ENABLED");
    const off = readEnv({ ...both, [key]: "true", AWS_LIFECYCLE_ENABLED: "false" });
    assert.equal(off.ec2RebootApproved || off.rdsRebootApproved, false);
  }
  assert.equal(readEnv({ ...enabled, AWS_RDS_REBOOT_ENABLED: "true" }).rdsRebootApproved, false);
  assert.equal(readEnv({ ...enabled, AWS_EC2_REBOOT_ENABLED: "true" }).ec2RebootApproved, false);
  const { state, post, mutations } = await fixture(t);
  const input = { path: "ec2/" + instanceId + "/reboot" };
  await post(401, { ...input, jwt: "" });
  assert.deepEqual(await post(503, input), { error: "Lifecycle disabled" });
  state.permissions = [];
  await post(403, input);
  assert.equal(state.keys.size, 0);
  assert.equal(state.factories, 0);
  assert.equal(mutations.length, 0);
});

test("authenticated EC2 reboot with every switch on cannot reserve or dispatch, even on replay", async t => {
  const { post, state, instance, events, mutations } = await fixture(t, true, true, true);
  instance.State = running;
  const input = { path: "ec2/" + instanceId + "/reboot", key: randomUUID() };
  for (const request of [input, input, { ...input, key: randomUUID() }]) {
    assert.deepEqual(await post(503, request), { error: "Lifecycle disabled" });
  }
  assert.deepEqual(events, []);
  assert.equal(state.keys.size, 0);
  assert.equal(state.factories, 0);
  assert.equal(mutations.length, 0);
});

test("authentication, permissions and confirmation still precede the EC2 lock", async t => {
  const { post, state, mutations } = await fixture(t, true, true, true);
  const path = "ec2/" + instanceId + "/reboot";
  await post(401, { path, jwt: "" });
  await post(400, { path, body: '{"confirmed":false}' });
  state.status = "DISABLED";
  await post(403, { path });
  state.status = "ACTIVE";
  state.permissions = [];
  await post(403, { path });
  assert.equal(state.keys.size, 0);
  assert.equal(mutations.length, 0);
});

test("direct EC2 service invocation rejects forged readiness before audit or client creation", async () => {
  const { repo, events, state } = mockAudit("EC2", instanceId, account, ["ec2:reboot"]);
  const options = readEnv({ ...enabled, AWS_EC2_RECONCILIATION_ENABLED: "true", AWS_EC2_REBOOT_ENABLED: "true" });
  const service = createEc2LifecycleService({ ...options, ec2RebootApproved: true }, repo,
    async () => assert.fail("must not open clients"));
  assert.ok(service);
  assert.equal(service.rebootApproved, false);
  await assert.rejects(service({ actor: {} as Parameters<typeof service>[0]["actor"], instanceId,
    action: "EC2_REBOOT", key: randomUUID(), confirmed: true }), { code: "INVALID_CONTEXT" });
  assert.deepEqual(events, []);
  assert.equal(state.keys.size, 0);
});

test("low-level EC2 dispatch cannot send a reboot command without verification", async () => {
  const send = () => assert.fail("must not dispatch");
  await assert.rejects(dispatchEc2({ mutation: { send } } as unknown as LifecycleClients,
    "EC2_REBOOT", instanceId), IneligibleState);
});

for (const action of ["start", "stop"]) {
  test(action + " requires this provider's observer even when the other is enabled", async t => {
    const { state, post, mutations } = await fixture(t, true, false);
    assert.deepEqual(await post(503, { path: "ec2/" + instanceId + "/" + action }), { error: "Lifecycle disabled" });
    assert.equal(state.keys.size, 0);
    assert.equal(state.factories, 0);
    assert.equal(mutations.length, 0);
  });
}

test("definitive provider rejection is FAILED and a terminal replay does not dispatch", async t => {
  const { post, state, mutations } = await fixture(t);
  state.response = "reject";
  const key = randomUUID();
  const rejected = await post(409, { key });
  assert.equal(rejected.status, "FAILED");
  assert.equal(state.code, "AWS_REJECTED");
  assert.equal((await post(200, { key })).status, "FAILED");
  assert.equal(mutations.length, 1);
});

for (const scenario of ["network", "timeout", "malformed", "wrong", "server"]) {
  test(scenario + " after dispatch is UNKNOWN, retains the slot and never retries", async t => {
    const { post, state, mutations } = await fixture(t);
    state.response = scenario;
    const key = randomUUID();
    const result = await post(503, { key });
    assert.equal(result.status, "UNKNOWN");
    assert.match(String(result.error), /Do not retry/);
    assert.equal((await post(200, { key })).status, "UNKNOWN");
    await post(409);
    assert.equal(mutations.length, 1);
  });
}

test("a lost acceptance write reports uncertainty with correlation, never definitive failure", async t => {
  const { post, state, mutations } = await fixture(t);
  state.failure = "ACCEPTED";
  const key = randomUUID();
  const response = await post(503, { key });
  assert.deepEqual(response, { requestId: state.keys.get(key)?.requestId, error: "Outcome uncertain. Do not retry." });
  assert.equal((await post(200, { key })).status, "IN_PROGRESS");
  assert.equal(mutations.length, 1);
});
