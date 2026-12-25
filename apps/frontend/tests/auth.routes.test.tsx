import { fireEvent, render, screen } from "@testing-library/react";
import { UserManager } from "oidc-client-ts";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "@/App";
import { configureCognito } from "./setup";

beforeEach(() => {
  configureCognito();
  vi.spyOn(UserManager.prototype, "getUser").mockResolvedValue(null);
  vi.spyOn(UserManager.prototype, "signinRedirect").mockResolvedValue(undefined);
});

function visit(path: string) {
  window.history.replaceState(null, "", path);
  render(<App />);
}

test.each(["", "https://example.invalid"])("a missing or invalid Cognito domain (%j) blocks sign-in", async (domain) => {
  vi.stubEnv("VITE_COGNITO_DOMAIN", domain);
  visit("/rds");
  const button = await screen.findByRole("button", { name: "Sign in" });
  expect(window.location.pathname).toBe("/login");
  expect(screen.getByRole("status").textContent).toMatch(/configuration required/i);
  expect(button).toHaveProperty("disabled", true);
  fireEvent.click(button);
  expect(UserManager.prototype.getUser).not.toHaveBeenCalled();
  expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["/", "/ec2", "/rds", "/activity", "/users", "/settings", "/unknown"])(
  "signed-out visits to %s reach login without opening the dashboard or starting sign-in",
  async (path) => {
    visit(path);
    expect(await screen.findByRole("button", { name: "Sign in" })).toHaveProperty("disabled", false);
    expect(window.location.pathname).toBe("/login");
    expect(screen.queryByRole("navigation", { name: "Dashboard" })).toBeNull();
    expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("session initialization keeps the requested route private until the user is known", () => {
  vi.mocked(UserManager.prototype.getUser).mockReturnValue(new Promise<never>(() => {}));
  visit("/settings");
  expect(screen.getByRole("status").textContent).toMatch(/checking your session/i);
  expect(window.location.pathname).toBe("/settings");
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("sign-in passes a nonce and only the requested dashboard path, then disables repeated clicks", async () => {
  const redirect = vi.mocked(UserManager.prototype.signinRedirect).mockReturnValue(new Promise<never>(() => {}));
  visit("/ec2?filter=private#fragment");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  const pending = await screen.findByRole("button", { name: /signing in/i });
  expect(pending).toHaveProperty("disabled", true);
  fireEvent.click(pending);
  expect(redirect).toHaveBeenCalledTimes(1);
  expect(redirect).toHaveBeenCalledWith({ nonce: expect.stringMatching(/.+/), state: { returnTo: "/ec2" } });
});

test("a failed sign-in offers a retry without revealing provider details", async () => {
  vi.mocked(UserManager.prototype.signinRedirect).mockRejectedValue(new Error("PRIVATE_PROVIDER_DETAILS"));
  visit("/login");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/try again/i);
  expect(document.body.textContent).not.toContain("PRIVATE_PROVIDER_DETAILS");
  expect(screen.getByRole("button", { name: "Sign in" })).toHaveProperty("disabled", false);
});
