import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { User, UserManager } from "oidc-client-ts";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "@/App";
import * as authConfig from "@/auth/auth.config";
import { configureCognito } from "./setup";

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
