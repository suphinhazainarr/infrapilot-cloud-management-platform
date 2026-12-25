import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { createServer, get, request as httpRequest, type IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { FetchError } from "aws-jwt-verify/error";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { createApp } from "../src/app.js";
import { createAccessTokenVerifier } from "../src/auth/jwt.verifier.js";
import { readEnv } from "../src/config/env.js";
import { createDatabase } from "../src/database/database.client.js";
import { createUserLookup, type UserLookup } from "../src/modules/users/user.repository.js";

const env = {
  COGNITO_USER_POOL_ID: "us-west-2_TestPool",
  COGNITO_CLIENT_ID: "testclient",
};
const issuer = `https://cognito-idp.us-west-2.amazonaws.com/${env.COGNITO_USER_POOL_ID}`;
const subject = "test-subject";

function signingKey(kid: string, alg = "RS256") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey,
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg, use: "sig" },
  };
}

const first = signingKey("first");
const second = signingKey("second");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function token(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = first) {
  const now = Math.floor(Date.now() / 1_000);
  const head = encode({ alg: key.jwk.alg, kid: key.jwk.kid, ...header });
  const payload = encode({
    iss: issuer, client_id: env.COGNITO_CLIENT_ID, token_use: "access",
    sub: subject, iat: now, exp: now + 600, ...claims,
  });
  const input = `${head}.${payload}`;
  const signature = sign(key.jwk.alg === "RS512" ? "RSA-SHA512" : "RSA-SHA256",
    Buffer.from(input), key.privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

function keySet(...keys: (typeof first.jwk)[]) {
  return new TextEncoder().encode(JSON.stringify({ keys })).buffer;
}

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
      return profile;
    });
    await checkProfile(403, { error: "Forbidden" }, token({ "cognito:groups": ["admin"], status: "ACTIVE" }));
    assert.deepEqual(subjects, [subject]);
  });
}

test("returns only the trusted active identity and rechecks status on the next request", async (t) => {
  const profile = { id: profileId, status: "ACTIVE", cognitoSub: subject, email: "private@example.invalid" };
  const { checkProfile, checkMe, fetchKeys } = await serve(t, env, undefined, async (id) => {
    assert.equal(id, subject);
    return profile;
  });
  const jwt = token({ id: "other", email: "other@example.invalid" });
  await checkProfile(200, { user: { id: profileId, status: "ACTIVE" } }, jwt);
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
  ["unexpected failure", createUserLookup(() => { throw new TypeError("private stack"); }), 500],
] as const) {
  test("sanitizes " + scenario + " without affecting authentication or health", async (t) => {
    const find = t.mock.fn(lookup);
    const { checkProfile, checkHealth, checkMe } = await serve(t, env, undefined, find);
    await checkProfile(status, { error: status === 503 ? "Application access unavailable" : "Internal server error" });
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
