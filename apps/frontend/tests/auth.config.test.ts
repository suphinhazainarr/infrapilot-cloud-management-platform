import { webcrypto } from "node:crypto";
import { OidcClient } from "oidc-client-ts";
import { assert, expect, test, vi } from "vitest";
import { dashboardPath, oidcSettings, readAuthConfig } from "@/auth/auth.config";

const origin = "http://localhost:5173";
const vite = { BASE_URL: "/", MODE: "test", DEV: true, PROD: false, SSR: false };
const env = {
  ...vite,
  VITE_COGNITO_AUTHORITY: "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_TestPool",
  VITE_COGNITO_CLIENT_ID: "testclient",
  VITE_COGNITO_DOMAIN: "https://test-only.auth.us-west-2.amazoncognito.com",
  VITE_COGNITO_REDIRECT_URI: origin + "/auth/callback",
  VITE_COGNITO_LOGOUT_URI: origin + "/",
};

test("missing or invalid Cognito settings fail closed", () => {
  expect(readAuthConfig(vite, origin)).toBeNull();
  for (const invalid of [
    { VITE_COGNITO_AUTHORITY: env.VITE_COGNITO_DOMAIN },
    { VITE_COGNITO_AUTHORITY: env.VITE_COGNITO_AUTHORITY.replace("us-west-2_", "us-east-1_") },
    { VITE_COGNITO_CLIENT_ID: "" },
    { VITE_COGNITO_CLIENT_ID: "invalid client" },
    { VITE_COGNITO_DOMAIN: env.VITE_COGNITO_DOMAIN + ".example.invalid" },
    { VITE_COGNITO_DOMAIN: env.VITE_COGNITO_DOMAIN.replace("https:", "http:") },
    { VITE_COGNITO_REDIRECT_URI: origin + "/login" },
    { VITE_COGNITO_LOGOUT_URI: "https://example.invalid/" },
  ]) {
    expect(readAuthConfig({ ...env, ...invalid }, origin)).toBeNull();
  }
  const alternate = "http://127.0.0.1:5173";
  expect(readAuthConfig({
    ...env,
    VITE_COGNITO_REDIRECT_URI: alternate + "/auth/callback",
    VITE_COGNITO_LOGOUT_URI: alternate + "/",
  }, alternate)).toBeNull();
});

test("the public client requests authorization code with PKCE and only openid email", () => {
  const config = readAuthConfig(env, origin);
  assert(config);
  const settings = oidcSettings(config);
  expect(settings).toMatchObject({
    authority: env.VITE_COGNITO_AUTHORITY,
    client_id: env.VITE_COGNITO_CLIENT_ID,
    redirect_uri: env.VITE_COGNITO_REDIRECT_URI,
    response_type: "code",
    disablePKCE: false,
    scope: "openid email",
    automaticSilentRenew: false,
  });
  expect(settings).not.toHaveProperty("client_secret");
});

test("only transaction state survives a fresh OIDC client in the same tab", async () => {
  const config = readAuthConfig(env, origin);
  assert(config);
  const { userStore, stateStore } = oidcSettings(config);
  assert(userStore && stateStore);
  await userStore.set("user", "test session");
  expect(await userStore.get("user")).toBe("test session");
  expect(sessionStorage.length).toBe(0);

  await stateStore.set("transaction", "test state");
  expect(sessionStorage.length).toBe(1);
  expect(localStorage.length).toBe(0);
  const fresh = oidcSettings(config);
  expect(await fresh.userStore?.getAllKeys()).toEqual([]);
  expect(await fresh.stateStore?.remove("transaction")).toBe("test state");
  expect(sessionStorage.length).toBe(0);
});

test("the OIDC client generates S256 and opaque state without exposing the verifier", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const config = readAuthConfig(env, origin);
  assert(config);
  const settings = oidcSettings(config);
  const client = new OidcClient({
    ...settings,
    metadata: { issuer: config.authority, authorization_endpoint: config.domain + "/oauth2/authorize" },
  });
  const request = await client.createSigninRequest({ nonce: crypto.randomUUID(), state: { returnTo: "/ec2" } });
  const params = new URL(request.url).searchParams;
  expect(params.get("response_type")).toBe("code");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("code_challenge")).toBeTruthy();
  expect(params.get("state")).toBe(request.state.id);
  expect(params.get("nonce")).toBeTruthy();
  expect(params.has("code_verifier")).toBe(false);
  expect(params.has("client_secret")).toBe(false);
  expect(await settings.stateStore?.remove(request.state.id)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test("only known dashboard paths can be a sign-in destination", () => {
  for (const path of ["/", "/ec2", "/rds", "/activity", "/users", "/settings"]) {
    expect(dashboardPath(path)).toBe(path);
  }
  for (const path of [
    "https://example.invalid", "//example.invalid", "/\\example.invalid", "/%2Fexample.invalid",
    "/auth/callback", "/login", "/ec2?code=private", "/rds#fragment", "/other", {}, null,
  ]) {
    expect(dashboardPath(path)).toBe("/");
  }
});
