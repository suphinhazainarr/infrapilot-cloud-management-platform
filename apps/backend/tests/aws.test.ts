import assert from "node:assert/strict";
import { test } from "node:test";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { readEnv } from "../src/config/env.js";
import { readAwsConfig } from "../src/integrations/aws/aws.config.js";
import { AwsCheckError } from "../src/integrations/aws/aws.errors.js";
import type { IdentityClient } from "../src/integrations/aws/aws.identity.js";
import { runAwsCheck } from "../src/scripts/check-aws.js";

const account = "1".repeat(12);
const otherAccount = "2".repeat(12);
const enabled = {
  NODE_ENV: "development",
  AWS_INTEGRATION_ENABLED: "true",
  AWS_REGION: "us-west-2",
  AWS_PROFILE: "test-profile",
  AWS_EXPECTED_ACCOUNT_ID: account,
};
const identity = {
  Account: account,
  Arn: `arn:aws:sts::${account}:assumed-role/TestRole/test-session`,
  UserId: "private-user-id",
};

test("AWS is disabled by default and never creates clients while disabled", async () => {
  assert.deepEqual(readEnv({}), {
    port: 4000, host: "127.0.0.1", nodeEnv: "development", aws: { enabled: false }, lifecycleEnabled: false, reconciliationEnabled: false,
    ec2RebootApproved: false, rdsRebootApproved: false, rdsReconciliationEnabled: false, rdsObservationMs: 5_400_000, auth: null,
    database: null,
  });
  const lines: string[] = [];
  const exit = await runAwsCheck(
    { ...enabled, AWS_INTEGRATION_ENABLED: "false" },
    () => assert.fail("unexpected client initialization"),
    (line) => lines.push(line),
  );
  assert.equal(exit, 2);
  assert.deepEqual(lines, ["AWS integration: disabled. No AWS request made."]);
});

test("development uses loopback and retains port and environment validation", () => {
  assert.equal(readEnv({ HOST: "::1", PORT: "4100" }).port, 4100);
  assert.equal(readEnv({ HOST: "localhost" }).host, "localhost");
  assert.throws(() => readEnv({ HOST: "0.0.0.0" }), /loopback/);
  assert.throws(() => readEnv({ PORT: "65536" }), /PORT/);
  assert.throws(() => readEnv({ NODE_ENV: "unknown" }), /NODE_ENV/);
  assert.equal(readEnv({ NODE_ENV: "production" }).aws.enabled, false);
});

const invalid: [string, NodeJS.ProcessEnv, AwsCheckError["reason"]][] = [
  ["ambiguous enable flag", { AWS_INTEGRATION_ENABLED: "1" }, "configuration"],
  ["production", { NODE_ENV: "production" }, "configuration"],
  ["test runtime", { NODE_ENV: "test" }, "configuration"],
  ["unsupported region", { AWS_REGION: "us-east-1" }, "region"],
  ["missing account", { AWS_EXPECTED_ACCOUNT_ID: undefined }, "account"],
  ["short account", { AWS_EXPECTED_ACCOUNT_ID: "123" }, "account"],
  ["non-numeric account", { AWS_EXPECTED_ACCOUNT_ID: "abcdefghijkl" }, "account"],
  ["missing profile", { AWS_PROFILE: undefined }, "profile"],
  ["implicit default profile", { AWS_PROFILE: "default" }, "profile"],
  ["blank profile", { AWS_PROFILE: "  " }, "profile"],
];

for (const [scenario, overrides, reason] of invalid) {
  test(`rejects ${scenario} before client initialization`, async () => {
    const source = { ...enabled, ...overrides };
    assert.throws(() => readEnv(source), { reason });
    const lines: string[] = [];
    const exit = await runAwsCheck(source, () => assert.fail("unexpected client"), (line) => lines.push(line));
    assert.equal(exit, 1);
    assert.deepEqual(lines, [`AWS check failed: ${new AwsCheckError(reason).message}`]);
  });
}

// All enabled tests inject the STS boundary. No SDK client or credential provider is invoked.
async function diagnose(send: IdentityClient["send"]) {
  const lines: string[] = [];
  let destroys = 0;
  const exit = await runAwsCheck(enabled, (config) => {
    assert.deepEqual(config, readAwsConfig(enabled));
    return { sts: { send }, destroy: () => { destroys++; } };
  }, (line) => lines.push(line));
  assert.equal(destroys, 1);
  const output = lines.join("\n");
  assert.doesNotMatch(output, /\n\s+at\s/);
  for (const sensitive of [account, otherAccount, "arn:", "test-profile", identity.UserId, "PRIVATE"]) {
    assert.equal(output.includes(sensitive), false, "diagnostic output contained sensitive details");
  }
  return { exit, lines };
}

test("verifies an assumed role via GetCallerIdentity and emits only sanitized success fields", async () => {
  const { exit, lines } = await diagnose(async (command, options) => {
    assert.ok(command instanceof GetCallerIdentityCommand);
    assert.deepEqual(command.input, {});
    assert.ok(options.abortSignal instanceof AbortSignal);
    return identity;
  });
  assert.equal(exit, 0);
  assert.deepEqual(lines, [
    "AWS integration: enabled",
    "AWS region: us-west-2",
    "AWS authentication: successful",
    "Expected account: verified",
  ]);
});

const rejected: [string, Awaited<ReturnType<IdentityClient["send"]>>, RegExp][] = [
  ["wrong account", { ...identity, Account: otherAccount }, /account verification failed/i],
  ["root", { Account: account, Arn: `arn:aws:iam::${account}:root` }, /root/i],
  ["missing ARN", { Account: account }, /role identity/i],
  ["missing account field", { Arn: identity.Arn }, /role identity/i],
  ["inconsistent ARN", { ...identity, Arn: identity.Arn.replace(account, otherAccount) }, /role identity/i],
  ["IAM user", { Account: account, Arn: `arn:aws:iam::${account}:user/test` }, /role identity/i],
];

for (const [scenario, response, expected] of rejected) {
  test(`fails closed for ${scenario}`, async () => {
    const { exit, lines } = await diagnose(async () => response);
    assert.equal(exit, 1);
    assert.match(lines.join("\n"), expected);
    assert.doesNotMatch(lines.join("\n"), /successful|verified/);
  });
}

const failures: [string, object, RegExp][] = [
  ["missing credentials", { name: "CredentialsProviderError" }, /credentials unavailable/i],
  ["expired credentials", { name: "ExpiredToken" }, /credentials expired/i],
  ["expired SSO", { name: "CredentialsProviderError", message: "PRIVATE session expired" }, /credentials expired/i],
  ["denied request", { name: "AccessDeniedException" }, /access denied/i],
  ["denied SSO assignment", { name: "CredentialsProviderError", message: "No access" }, /access denied/i],
  ["network failure", { code: "ENOTFOUND" }, /network error/i],
  ["timeout", { name: "TimeoutError" }, /timed out/i],
  ["aborted request", { name: "AbortError" }, /timed out/i],
  ["unexpected error", { name: "PRIVATE" }, /unexpected AWS error/i],
];

for (const [scenario, fields, expected] of failures) {
  test(`sanitizes ${scenario} and cleans up`, async () => {
    const { exit, lines } = await diagnose(async () => {
      throw Object.assign(new Error(`PRIVATE ${identity.Arn}`), identity, fields);
    });
    assert.equal(exit, 1);
    assert.match(lines.join("\n"), expected);
    assert.doesNotMatch(lines.join("\n"), /successful|verified/);
  });
}
