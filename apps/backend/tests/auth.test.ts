import assert from "node:assert/strict";
import { env, issuer, subject, signingKey, first, second, encode, token, keySet } from "./auth.fixture.js";
import { once } from "node:events";
import { createServer, get, request as httpRequest, type IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { FetchError } from "aws-jwt-verify/error";
import { SimpleFetcher } from "aws-jwt-verify/https";
import express from "express";
import { requireAuth } from "../src/auth/auth.middleware.js";
import { requireApplicationUser, requirePermission } from "../src/modules/users/user.middleware.js";
import { resolveAccess, type AccessRow } from "../src/modules/users/permissions.js";
import { createApp } from "../src/app.js";
import { createAccessTokenVerifier } from "../src/auth/jwt.verifier.js";
import { readEnv } from "../src/config/env.js";
import { createDatabase } from "../src/database/database.client.js";
import { createUserLookup, type UserLookup } from "../src/modules/users/user.repository.js";

async function serve(
  t: TestContext,
  source: NodeJS.ProcessEnv = env,
  retrieve: (uri: string) => Promise<ArrayBuffer> = async () => keySet(first.jwk),
  lookup?: UserLookup,
) {
  // Replace only HTTPS retrieval. The real verifier parses, caches and checks the keys.
  const fetchKeys = t.mock.method(SimpleFetcher.prototype, "fetch", retrieve);
  const server = createServer(createApp(readEnv(source).auth, lookup));
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;

  async function checkMe(authorization: string | string[] | undefined, status: 200 | 401 | 503, id = subject) {
    // An array sends separate header lines, unlike fetch's comma-joined Headers.
    const request = get(origin + "/api/v1/auth/me", {
      headers: authorization === undefined ? {} : { Authorization: authorization },
    });
    const [response] = await once(request, "response") as [IncomingMessage];
    const body = await json(response);
    assert.equal(response.statusCode, status);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["www-authenticate"], status === 401 ? "Bearer" : undefined);
    if (status === 200) assert.deepEqual(body, { user: { id } });
    else assert.deepEqual(body, { error: status === 401 ? "Unauthorized" : "Authentication unavailable" });
  }

  async function checkHealth() {
    const response = await fetch(origin + "/api/v1/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", service: "infrapilot-api" });
  }

  async function checkProfile(status: number, expected: unknown, jwt: string | null = token()) {
    const body = JSON.stringify({ id: "other", sub: "other", status: "ACTIVE", email: "other@example.invalid" });
    const request = httpRequest(origin + "/api/v1/users/me?cognitoSub=other&id=other&status=ACTIVE", {
      headers: {
        ...(jwt === null ? {} : { Authorization: "Bearer " + jwt }),
        "X-User-Id": "other", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
      },
    });
    request.end(body);
    const [response] = await once(request, "response") as [IncomingMessage];
    assert.equal(response.statusCode, status);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["www-authenticate"], status === 401 ? "Bearer" : undefined);
    assert.deepEqual(await json(response), expected);
  }

  return { checkMe, checkHealth, checkProfile, fetchKeys };
}

const profileId = "f4cab302-f6c6-43d4-9679-a8320efe4fed";

test("profile requests require a verified access token before lookup", async (t) => {
  const lookup = t.mock.fn(async () => null);
  const { checkProfile } = await serve(t, env, undefined, lookup);
  for (const jwt of [null, token({ token_use: "id" }), token({ exp: 1 }), "malformed"]) {
    await checkProfile(401, { error: "Unauthorized" }, jwt);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

for (const [scenario, profile] of [
  ["missing", null],
  ["disabled", { id: profileId, status: "DISABLED" }],
  ["unknown status", { id: profileId, status: "PENDING" }],
  ["invalid ID", { id: "not-a-uuid", status: "ACTIVE" }],
] as const) {
  test("denies " + scenario + " profile despite identity overrides and group claims", async (t) => {
    const subjects: string[] = [];
    const { checkProfile } = await serve(t, env, undefined, async (id) => {
      subjects.push(id);
      return profile && { ...profile, roles: [], permissions: [] };
    });
    await checkProfile(403, { error: "Forbidden" }, token({ "cognito:groups": ["admin"], status: "ACTIVE" }));
    assert.deepEqual(subjects, [subject]);
  });
}

test("returns only the trusted active identity and rechecks status on the next request", async (t) => {
  const profile = { id: profileId, status: "ACTIVE", roles: [], permissions: [], cognitoSub: subject, email: "private@example.invalid" };
  const { checkProfile, checkMe, fetchKeys } = await serve(t, env, undefined, async (id) => {
    assert.equal(id, subject);
    return profile;
  });
  const jwt = token({ id: "other", email: "other@example.invalid" });
  await checkProfile(200, { user: { id: profileId, status: "ACTIVE", roles: [], permissions: [] } }, jwt);
  profile.status = "DISABLED";
  await checkProfile(403, { error: "Forbidden" }, jwt);
  await checkMe("Bearer " + jwt, 200);
  assert.equal(fetchKeys.mock.callCount(), 1);
});

for (const [scenario, lookup, status] of [
  ["missing configuration", createUserLookup(createDatabase(null).getClient), 503],
  ["database outage", createUserLookup(() => {
    throw Object.assign(new Error("postgresql://private"), { code: "ECONNREFUSED" });
  }), 503],
  ["unexpected database failure", createUserLookup(() => { throw new TypeError("private stack"); }), 503],
] as const) {
  test("sanitizes " + scenario + " without affecting authentication or health", async (t) => {
    const find = t.mock.fn(lookup);
    const { checkProfile, checkHealth, checkMe } = await serve(t, env, undefined, find);
    await checkProfile(status, { error: "Application access unavailable" });
    await checkHealth();
    await checkMe("Bearer " + token(), 200);
    assert.equal(find.mock.callCount(), 1);
  });
}

test("configuration accepts only the regional pool and bounded Cognito ID formats", () => {
  assert.deepEqual(readEnv(env).auth, { userPoolId: env.COGNITO_USER_POOL_ID, clientId: env.COGNITO_CLIENT_ID });
  for (const pool of ["us-west-2_", "us-west-2_12_3", "us-west-2_abc/", "us-west-2_" + "a".repeat(46)]) {
    assert.equal(readEnv({ ...env, COGNITO_USER_POOL_ID: pool }).auth, null);
  }
  for (const client of ["", " bad", "bad client", "a.b", "a".repeat(129)]) {
    assert.equal(readEnv({ ...env, COGNITO_CLIENT_ID: client }).auth, null);
  }
});

const unavailable: [string, NodeJS.ProcessEnv][] = [
  ["missing settings", {}],
  ["blank settings", { COGNITO_USER_POOL_ID: "", COGNITO_CLIENT_ID: "" }],
  ["missing pool", { COGNITO_CLIENT_ID: env.COGNITO_CLIENT_ID }],
  ["missing client", { COGNITO_USER_POOL_ID: env.COGNITO_USER_POOL_ID }],
  ["wrong region", { ...env, COGNITO_USER_POOL_ID: "us-east-1_TestPool" }],
  ["malformed client", { ...env, COGNITO_CLIENT_ID: "invalid/client" }],
];
for (const [scenario, source] of unavailable) {
  test(`health remains public and identity unavailable with ${scenario}`, async (t) => {
    const { checkMe, checkHealth, fetchKeys } = await serve(t, source);
    await checkHealth();
    await checkMe(undefined, 401);
    await checkMe(`Bearer ${token()}`, 503);
    assert.equal(fetchKeys.mock.callCount(), 0);
  });
}

test("startup, public health and missing credentials never fetch signing keys", async (t) => {
  const { checkMe, checkHealth, fetchKeys } = await serve(t);
  await checkHealth();
  await checkMe(undefined, 401);
  assert.equal(fetchKeys.mock.callCount(), 0);
});

test("rejects malformed, duplicate and comma-joined Authorization fields before verification", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  const jwt = token();
  const valid = `Bearer ${jwt}`;
  for (const header of [
    "", "Bearer", "Basic credentials", jwt, `Bearer  ${jwt}`, `Bearer\t${jwt}`, `${valid} extra`,
    `${valid}, ${valid}`, [valid, valid], [valid, "Basic credentials"], ["Basic credentials", valid],
  ]) await checkMe(header, 401);
  assert.equal(fetchKeys.mock.callCount(), 0);
});

test("rejects malformed JWTs, opaque refresh tokens and missing key IDs", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  for (const invalid of ["a.b.c", "a.b", "opaque-refresh-token", "a..b", token({}, { kid: undefined })]) {
    await checkMe(`Bearer ${invalid}`, 401);
  }
  assert.equal(fetchKeys.mock.callCount(), 0);
});

test("returns only the verified sub and reuses keys across requests", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  const jwt = token({
    email: "private@example.invalid", "cognito:groups": ["admin"], scope: "openid email",
  }, { jku: "https://untrusted.invalid/keys", x5u: "https://untrusted.invalid/cert" });
  await checkMe(`Bearer ${jwt}`, 200);
  await checkMe(`bearer ${token({ sub: "another-user" })}`, 200, "another-user");
  assert.deepEqual(fetchKeys.mock.calls.map(({ arguments: [uri] }) => uri), [
    issuer + "/.well-known/jwks.json",
  ]);
});

test("accepts the updated Cognito issuer for the same pool", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  const updated = issuer.replace("cognito-idp.", "issuer-cognito-idp.");
  await checkMe(`Bearer ${token({ iss: updated })}`, 200);
  assert.equal(fetchKeys.mock.calls[0].arguments[0], updated + "/.well-known/jwks.json");
});

test("rejects signatures from another key and changes to signed claims", async (t) => {
  const { checkMe } = await serve(t);
  await checkMe(`Bearer ${token({}, { kid: first.jwk.kid }, second)}`, 401);
  const [header, , signature] = token().split(".");
  const modifiedPayload = token({ sub: "changed" }).split(".")[1];
  await checkMe(`Bearer ${header}.${modifiedPayload}.${signature}`, 401);
});

test("rejects even a correctly signed RS512 token and rejects unsigned tokens", async (t) => {
  const other = signingKey("other", "RS512");
  const { checkMe } = await serve(t, env, async () => keySet(first.jwk, other.jwk));
  await checkMe(`Bearer ${token({}, {}, other)}`, 401);
  const [header, payload] = token({}, { alg: "none" }).split(".");
  await checkMe(`Bearer ${header}.${payload}.`, 401);
  await checkMe(`Bearer ${header}.${payload}.invalid`, 401);
});

test("untrusted or missing issuers cannot select a JWKS location", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  for (const iss of [undefined, issuer + "Other", "https://untrusted.invalid/pool"]) {
    await checkMe(`Bearer ${token({ iss })}`, 401);
  }
  assert.equal(fetchKeys.mock.callCount(), 0);
});

const invalidClaims: [string, Record<string, unknown>][] = [
  ["expired", { exp: 1 }],
  ["missing expiration", { exp: undefined }],
  ["invalid expiration", { exp: "tomorrow" }],
  ["not yet valid", { nbf: Math.floor(Date.now() / 1000) + 300 }],
  ["future issuance", { iat: Math.floor(Date.now() / 1000) + 300 }],
  ["wrong client even with matching audience", { client_id: "otherclient", aud: env.COGNITO_CLIENT_ID }],
  ["missing client", { client_id: undefined }],
  ["ID token", { token_use: "id", aud: env.COGNITO_CLIENT_ID }],
  ["refresh token", { token_use: "refresh" }],
  ["missing token use", { token_use: undefined }],
  ["missing subject", { sub: undefined }],
  ["empty subject", { sub: "" }],
  ["blank subject", { sub: "  " }],
  ["subject with a control character", { sub: "user\u0000" }],
  ["non-string subject", { sub: 123 }],
];
for (const [scenario, claims] of invalidClaims) {
  test(`rejects signed token with invalid claims (${scenario})`, async (t) => {
    const { checkMe } = await serve(t);
    await checkMe(`Bearer ${token(claims)}`, 401);
  });
}

test("concurrent requests share a key refresh but retain separate identities", async (t) => {
  const config = readEnv(env).auth;
  assert.ok(config);
  let keys = keySet(first.jwk);
  const fetchKeys = t.mock.method(SimpleFetcher.prototype, "fetch", async () => keys);
  const verify = createAccessTokenVerifier(config);
  assert.deepEqual(await verify(token()), { id: subject });
  keys = keySet(first.jwk, second.jwk);
  const users = await Promise.all([
    verify(token({ sub: "alice", email: "private@example.invalid" }, {}, second)),
    verify(token({ sub: "bob" }, {}, second)),
    verify(token({ sub: "carol" })),
  ]);
  assert.deepEqual(users, [{ id: "alice" }, { id: "bob" }, { id: "carol" }]);
  assert.equal(fetchKeys.mock.callCount(), 2);
});

test("a new signing key triggers JWKS refresh and is then cached", async (t) => {
  let rotated = false;
  const { checkMe, fetchKeys } = await serve(t, env, async () =>
    rotated ? keySet(first.jwk, second.jwk) : keySet(first.jwk));
  await checkMe(`Bearer ${token()}`, 200);
  rotated = true;
  const next = `Bearer ${token({}, {}, second)}`;
  await checkMe(next, 200);
  await checkMe(next, 200);
  assert.equal(fetchKeys.mock.callCount(), 2);
});

test("unknown keys are rejected and rate limited without blocking cached keys", async (t) => {
  const { checkMe, fetchKeys } = await serve(t);
  const unknown = `Bearer ${token({}, {}, second)}`;
  await checkMe(unknown, 401);
  await checkMe(unknown, 401);
  await checkMe(`Bearer ${token()}`, 200);
  assert.equal(fetchKeys.mock.callCount(), 1);
});

test("a JWKS timeout fails closed without disclosing details and a later request can recover", async (t) => {
  let offline = true;
  const { checkMe, checkHealth } = await serve(t, env, async (uri) => {
    if (offline) throw new FetchError(uri, "private timeout details");
    return keySet(first.jwk);
  });
  const bearer = `Bearer ${token()}`;
  await checkMe(bearer, 503);
  await checkHealth();
  offline = false;
  await checkMe(bearer, 200);
});

test("malformed JWKS is a verification service failure", async (t) => {
  const { checkMe } = await serve(t, env, async () => new TextEncoder().encode("invalid keys").buffer);
  await checkMe(`Bearer ${token()}`, 503);
});

test("unexpected verification infrastructure errors are sanitized", async (t) => {
  const { checkMe } = await serve(t, env, async () => { throw new Error("private internal details"); });
  await checkMe(`Bearer ${token()}`, 503);
});

test("permission checks use verified identity and fresh assignments on every request", async (t) => {
  t.mock.method(SimpleFetcher.prototype, "fetch", async () => keySet(first.jwk));
  const app = express();
  const auth = requireAuth(readEnv(env).auth);
  const row = { id: profileId, status: "ACTIVE", name: "ADMIN", code: "ec2:read" };
  let rows: AccessRow[] = [row];
  let calls = 0;
  const profile = requireApplicationUser(async id => {
    assert.equal(id, subject);
    calls++;
    return resolveAccess(rows);
  });
  const stop = requirePermission("ec2:stop");
  app.use(express.json());
  app.post("/stop", auth, profile, stop, (_req, res) => res.sendStatus(204));
  app.post("/unknown", auth, profile, requirePermission("*" as never));
  app.post("/no-profile", auth, stop);
  app.post("/no-auth", stop);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  const jwt = token({ roles: ["ADMIN"], permissions: ["ec2:stop"] });
  async function check(status: number, path = "/stop", bearer = jwt) {
    const response = await fetch("http://127.0.0.1:" + port + path + "?permissions=ec2:stop&roles=ADMIN", {
      method: "POST",
      headers: {
        ...(bearer && { Authorization: "Bearer " + bearer }),
        "Content-Type": "application/json", "X-Roles": "ADMIN", "X-Permissions": "ec2:stop",
      },
      body: JSON.stringify({ id: "other", roles: ["ADMIN"], permissions: ["ec2:stop"] }),
    });
    assert.equal(response.status, status);
    if (status !== 204) assert.deepEqual(await response.json(), { error: status === 401 ? "Unauthorized" : "Forbidden" });
  }
  await check(401, "/stop", "");
  await check(401, "/stop", "invalid");
  await check(401, "/no-auth");
  await check(403, "/no-profile");
  assert.equal(calls, 0);
  await check(403); // ADMIN without the explicit grant
  rows = [{ ...row, name: "OPERATOR", code: "ec2:stop" }];
  await check(204);
  await check(403, "/unknown");
  rows = [{ ...rows[0], status: "DISABLED" }];
  await check(403);
  rows = [];
  await check(403);
  assert.equal(calls, 5);
});

test("profile returns resolved roles and permissions alongside identity", async (t) => {
  const user = { id: profileId, status: "ACTIVE", roles: ["VIEWER"], permissions: ["ec2:read"] };
  const { checkProfile } = await serve(t, env, undefined, async () => resolveAccess([
    { id: profileId, status: "ACTIVE", name: "VIEWER", code: "ec2:read" },
  ]));
  await checkProfile(200, { user });
});
