import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { User, UserManager } from "oidc-client-ts";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "@/App";
import * as authConfig from "@/auth/auth.config";
import { configureCognito } from "./setup";

const profilePath = "/api/v1/users/me";
const id = "f4cab302-f6c6-43d4-9679-a8320efe4fed";
const activeProfile = () => Response.json({ user: { id, status: "ACTIVE" } });

function pendingProfile() {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  vi.mocked(fetch).mockReturnValueOnce(pending);
  return resolve;
}

function testUser(returnTo = "/") {
  const now = Math.floor(Date.now() / 1000);
  return new User({
    profile: {
      sub: "test-user", email: "test.user@example.invalid", iss: "test", aud: "testclient", iat: now, exp: now + 600,
    },
    token_type: "Bearer",
    access_token: "private-access",
    id_token: "private-id",
    refresh_token: "private-refresh",
    expires_at: now + 600,
    userState: { returnTo },
  });
}

beforeEach(() => {
  configureCognito();
  vi.mocked(fetch).mockImplementation(async (path) => {
    if (path === profilePath) return activeProfile();
    throw new Error("Network disabled in tests");
  });
  vi.spyOn(UserManager.prototype, "getUser").mockResolvedValue(null);
  vi.spyOn(UserManager.prototype, "signinCallback").mockRejectedValue(new Error("private-error"));
  vi.spyOn(UserManager.prototype, "signinRedirect").mockResolvedValue(undefined);
});

function visit(path: string) {
  window.history.replaceState(null, "", path);
  render(<StrictMode><App /></StrictMode>);
}

test("a successful callback runs once and restores an approved route without callback parameters", async () => {
  const callback = vi.mocked(UserManager.prototype.signinCallback).mockResolvedValue(testUser("/rds"));
  visit("/auth/callback?code=private-code&state=private-state");
  expect(await screen.findByRole("heading", { name: "RDS Databases" })).toBeTruthy();
  expect(callback).toHaveBeenCalledTimes(1);
  expect(window.location.href).toBe("http://localhost:5173/rds");
  expect(screen.getByText("Demo mode")).toBeTruthy();
  expect(screen.getByRole("button", { name: /user menu for test.user@example.invalid/i })).toBeTruthy();
  expect(document.body.textContent).not.toContain("private-");
  await waitFor(() => {
    expect(fetch).toHaveBeenCalledWith("/api/v1/health", expect.not.objectContaining({ headers: expect.anything() }));
  });
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([profilePath, "/api/v1/health"]);
  expect(fetch).toHaveBeenCalledWith(profilePath, expect.objectContaining({
    headers: { Authorization: "Bearer private-access" },
    mode: "same-origin", cache: "no-store", redirect: "error",
  }));
});

test("the dashboard stays unmounted during a single Strict Mode profile check", async () => {
  const resolve = pendingProfile();
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(testUser());
  visit("/settings");
  expect(await screen.findByText(/checking your access/i)).toBeTruthy();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.queryByText("Demo mode")).toBeNull();
  await act(async () => resolve(activeProfile()));
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
});

test.each(["disabled", "missing"])("a %s profile shows only a generic denial and allows sign-out", async (reason) => {
  vi.mocked(UserManager.prototype.signinCallback).mockResolvedValue(testUser("/rds"));
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "private-" + reason }, { status: 403 }));
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  vi.spyOn(authConfig, "logoutUrl").mockReturnValue("#signed-out");
  visit("/auth/callback?code=private-code&state=private-state");
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toMatch(/contact your administrator/i);
  expect(document.body.textContent).not.toContain("private-");
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(location.href).toBe("http://localhost:5173/rds");
  expect(fetch).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(location.hash).toBe("#signed-out"));
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("401 removes the local session and requires interactive sign-in", async () => {
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(testUser());
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  visit("/ec2");
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(remove).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(UserManager.prototype.signinRedirect).toHaveBeenCalledWith(expect.objectContaining({
    state: { returnTo: "/ec2" },
  }));
});

test.each(["503", "network"])("%s failure blocks access until manual retry succeeds", async (failure) => {
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(testUser());
  if (failure === "503") vi.mocked(fetch).mockResolvedValueOnce(new Response("private-error", { status: 503 }));
  else vi.mocked(fetch).mockRejectedValueOnce(new TypeError("private-network"));
  visit("/settings");
  expect(await screen.findByRole("heading", { name: /temporarily unavailable/i })).toBeTruthy();
  expect(document.body.textContent).not.toContain("private-");
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === profilePath)).toHaveLength(2);
});

test.each([
  ["malformed JSON", new Response("private-invalid")],
  ["missing user", Response.json({})],
  ["invalid UUID", Response.json({ user: { id: "private-id", status: "ACTIVE" } })],
  ["disabled", Response.json({ user: { id, status: "DISABLED" } })],
  ["unexpected status", Response.json({ user: { id, status: "PENDING" } })],
  ["server error", new Response("private-error", { status: 500 })],
] as const)("profile response with %s fails closed", async (_, response) => {
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(testUser());
  vi.mocked(fetch).mockResolvedValueOnce(response);
  visit("/settings");
  expect(await screen.findByRole("heading", { name: "Unable to verify access" })).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(document.body.textContent).not.toContain("private-");
  expect(fetch).toHaveBeenCalledOnce();
});

test("an authorized session loses dashboard access while a new identity is checked", async () => {
  let manager!: UserManager;
  vi.mocked(UserManager.prototype.getUser).mockImplementation(async function (this: UserManager) {
    manager = this;
    return testUser();
  });
  visit("/settings");
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const resolve = pendingProfile();
  const replacement = testUser();
  replacement.profile.sub = "replacement";
  replacement.access_token = "private-replacement";
  await act(async () => manager.events.load(replacement));
  expect(screen.getByText(/checking your access/i)).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).toHaveBeenLastCalledWith(profilePath, expect.objectContaining({
    headers: { Authorization: "Bearer private-replacement" },
  }));
  await act(async () => resolve(new Response(null, { status: 403 })));
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeTruthy();
  await act(async () => manager.events.unload());
});

test.each([200, 401])("a stale %i cannot authorize or expire a replacement session", async (status) => {
  let manager!: UserManager;
  vi.mocked(UserManager.prototype.getUser).mockImplementation(async function (this: UserManager) {
    manager = this;
    return testUser();
  });
  const resolve = pendingProfile();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
  visit("/settings");
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
  const replacement = testUser();
  replacement.profile.sub = "replacement";
  replacement.access_token = "private-replacement";
  await act(async () => manager.events.load(replacement));
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeTruthy();
  expect(signal?.aborted).toBe(true);
  await act(async () => resolve(status === 200 ? activeProfile() : new Response(null, { status })));
  expect(screen.getByRole("heading", { name: "Access denied" })).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => manager.events.unload());
});

test("a token expiring during verification cannot open the dashboard", async () => {
  const user = testUser();
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(user);
  const resolve = pendingProfile();
  visit("/settings");
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  user.expires_at = 0;
  await act(async () => resolve(activeProfile()));
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});

test("an unsafe callback destination falls back to the overview", async () => {
  vi.mocked(UserManager.prototype.signinCallback).mockResolvedValue(testUser("//example.invalid"));
  visit("/auth/callback?code=private-code&state=private-state");
  expect(await screen.findByRole("heading", { name: "Infrastructure overview" })).toBeTruthy();
  expect(window.location.href).toBe("http://localhost:5173/");
});

test.each(["?error=private-error&state=private-state", "?code=private-code", ""])(
  "a failed or incomplete callback (%s) cleans the URL and offers a safe way back",
  async (query) => {
    visit("/auth/callback" + query);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(document.body.textContent).not.toContain("private-");
    expect(window.location.href).toBe("http://localhost:5173/auth/callback");
    expect(UserManager.prototype.signinCallback).toHaveBeenCalledTimes(query.includes("state=") ? 1 : 0);
    fireEvent.click(screen.getByRole("link", { name: /back to sign in/i }));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("callback parameters on other routes never trigger a code exchange", async () => {
  visit("/users?code=private-code&state=private-state");
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(UserManager.prototype.signinCallback).not.toHaveBeenCalled();
});

test.each([undefined, 0])("missing or expired token lifetime (%s) never opens the dashboard", async (expiry) => {
  const user = testUser();
  user.expires_at = expiry;
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(user);
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  visit("/ec2");
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("expiration removes the local user and returns to login without a silent redirect", async () => {
  let expire: (() => void) | undefined;
  vi.mocked(UserManager.prototype.getUser).mockImplementation(async function (this: UserManager) {
    vi.spyOn(this.events, "addAccessTokenExpired").mockImplementation((listener) => {
      expire = listener;
      return () => { expire = undefined; };
    });
    return testUser();
  });
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  visit("/settings");
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  expect(expire).toBeDefined();
  await act(async () => { expire?.(); });
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(window.location.pathname).toBe("/login");
  expect(remove).toHaveBeenCalledOnce();
  expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
});

test("sign out clears the user before leaving for Cognito and passes only public parameters", async () => {
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(testUser());
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  const buildLogout = authConfig.logoutUrl;
  // Keep jsdom on this page while checking the exact redirect and order of operations.
  const logout = vi.spyOn(authConfig, "logoutUrl").mockReturnValue("#signed-out");
  visit("/activity");
  const menu = await screen.findByRole("button", { name: /User menu/ });
  fireEvent.click(menu);
  expect(screen.getByText("Signed in as")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(menu.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(location.hash).toBe("#signed-out"));
  expect(remove).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledBefore(logout);
  expect(screen.queryByRole("navigation")).toBeNull();
  const url = new URL(buildLogout(logout.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe("https://test-only.auth.us-west-2.amazoncognito.com/logout");
  expect([...url.searchParams]).toEqual([["client_id", "testclient"], ["logout_uri", "http://localhost:5173/"]]);
});
