import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UserManager } from "oidc-client-ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "@/App";
import * as availability from "@/lib/lifecycleAvailability";
import * as config from "@/auth/auth.config";
import { configureCognito } from "./setup";
import { testUser } from "./user.fixture";

const fetchedAt = "2026-01-02T09:15:00.000Z";
const common = { region: "us-west-2", environment: "Development", availabilityZone: null };
const instance = { ...common, instanceId: "i-test", name: "Test compute", state: "running",
  privateIpAddress: "192.0.2.1", instanceType: "t3.micro", launchTime: fetchedAt };
const db = { ...common, dbInstanceIdentifier: "test-db", engine: "postgres", engineVersion: "17",
  status: "available", dbInstanceClass: "db.t3.micro", allocatedStorageGiB: 20, multiAz: false,
  publiclyAccessible: false, instanceCreateTime: null };
function inventory(...resources: unknown[]) {
  return Response.json({ resources, count: resources.length, fetchedAt });
}
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { resolve, promise };
}

let manager: UserManager;
let permissions: string[];
let roles: string[];
const resource = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  configureCognito();
  permissions = ["ec2:read", "rds:read"];
  roles = ["ADMIN"];
  vi.spyOn(UserManager.prototype, "getUser").mockImplementation(async function (this: UserManager) {
    manager = this;
    return testUser();
  });
  vi.spyOn(UserManager.prototype, "signinRedirect").mockResolvedValue(undefined);
  resource.mockReset().mockImplementation(async path => inventory(path.endsWith("/ec2") ? instance : db));
  vi.mocked(fetch).mockImplementation(async (path, init) => {
    if (path === "/api/v1/users/me") return Response.json({
      user: { id: crypto.randomUUID(), status: "ACTIVE", roles, permissions },
    });
    if (path === "/api/v1/health") return Response.json({ status: "ok", service: "infrapilot-api" });
    return resource(String(path), init);
  });
});

function visit(path = "/ec2") {
  window.history.replaceState(null, "", path);
  return render(<StrictMode><App /></StrictMode>);
}
function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}
const compute = { ...instance, instanceId: "i-01234567" };
const requestId = "42eefa1c-1a9d-40c9-b583-e74dffbf6bf4";

function permitActions() {
  permissions.push("ec2:stop", "ec2:start", "rds:reboot");
  vi.spyOn(availability, "verifiedActions").mockReturnValue(["start", "stop", "reboot"]);
}

test("an administrator with grants cannot infer availability from inventory or health", async () => {
  permissions.push("ec2:stop", "ec2:reboot");
  resource.mockResolvedValueOnce(inventory({ ...compute, actions: ["stop", "reboot"] }));
  visit();
  expect(await screen.findByText("No lifecycle actions available")).toBeTruthy();
  for (const name of ["Start", "Stop", "Reboot"]) {
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  }
  expect(resource).toHaveBeenCalledOnce();
});

test.each(["VIEWER", "UNKNOWN"])("role %s cannot submit even with action grants", async role => {
  permitActions();
  roles = [role];
  visit("/rds");
  expect(await screen.findByText("Read-only access")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reboot" })).toHaveProperty("disabled", true);
});

for (const service of ["ec2", "rds"]) {
  test(service + " restricts actions by current state, region, development scope and configuration", async () => {
    permitActions();
    permissions.push("ec2:reboot", "rds:start", "rds:stop");
    const rows = service === "ec2" ? [
      compute, { ...compute, state: "stopped" }, { ...compute, state: "pending" },
      { ...compute, state: null }, { ...compute, region: "us-east-1" }, { ...compute, environment: "Production" },
    ].map((row, i) => ({ ...row, instanceId: "i-0000000" + i })) : [
      db, { ...db, status: "stopped" }, { ...db, status: "starting" }, { ...db, status: "unknown" },
      { ...db, multiAz: true }, { ...db, engine: "mysql" }, { ...db, multiAz: null },
    ].map((row, i) => ({ ...row, dbInstanceIdentifier: "db-" + i }));
    resource.mockResolvedValueOnce(inventory(...rows));
    visit("/" + service);
    for (const [index, row] of rows.entries()) {
      const id = "instanceId" in row ? row.instanceId : row.dbInstanceIdentifier;
      const group = await screen.findByRole("group", { name: "Lifecycle actions for " + id });
      const enabled = within(group).getAllByRole("button").filter(button => !button.hasAttribute("disabled"));
      expect(enabled.map(button => button.textContent)).toEqual(index === 0 ? ["Stop", "Reboot"] : index === 1 ? ["Start"] : []);
    }
    expect(resource).toHaveBeenCalledOnce();
  });
}

test("the action list for one target cannot authorize a second target", async () => {
  permitActions();
  vi.mocked(availability.verifiedActions).mockImplementation(item =>
    "instanceId" in item && item.instanceId === compute.instanceId ? ["stop"] : []);
  resource.mockResolvedValueOnce(inventory(compute, { ...compute, instanceId: "i-01234568" }));
  visit();
  await screen.findByText(compute.instanceId);
  const [first, second] = screen.getAllByRole("button", { name: "Stop" });
  expect(first).toHaveProperty("disabled", false);
  expect(second).toHaveProperty("disabled", true);
  fireEvent.click(first);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(resource).toHaveBeenCalledOnce();
});

test("EC2 requires confirmation, submits once and refreshes without claiming completion", async () => {
  permitActions();
  roles = ["OPERATOR"];
  const response = deferred();
  resource.mockResolvedValueOnce(inventory(compute)).mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(inventory({ ...compute, state: "stopped" }));
  visit();
  await screen.findByText(compute.instanceId);
  for (const name of ["Start", "Reboot"]) {
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  }
  click("Stop");
  const dialog = screen.getByRole("dialog", { name: "Stop EC2 instance?" });
  for (const value of [compute.name, compute.instanceId, compute.region, compute.environment, compute.state, "Unsaved work"]) {
    expect(dialog.textContent).toContain(value);
  }
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  click("Cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Stop" })));
  expect(resource).toHaveBeenCalledOnce();
  click("Stop");
  const confirm = screen.getByRole("button", { name: "Confirm stop" });
  act(() => { confirm.click(); confirm.click(); });
  expect(resource).toHaveBeenCalledTimes(2);
  expect(resource).toHaveBeenLastCalledWith("/api/v1/resources/ec2/i-01234567/stop", expect.objectContaining({
    method: "POST", mode: "same-origin", redirect: "error", cache: "no-store",
    headers: { Authorization: "Bearer private-access", "Content-Type": "application/json",
      "Idempotency-Key": expect.stringMatching(/^[a-f0-9-]{14}4[a-f0-9-]{21}$/) },
    body: '{"confirmed":true}',
  }));
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
  await act(async () => response.resolve(Response.json({
    requestId, instanceId: compute.instanceId, action: "EC2_STOP", status: "ACCEPTED",
  }, { status: 202 })));
  expect(await screen.findByText("stopped")).toBeTruthy();
  expect(screen.getByText(requestId)).toBeTruthy();
  expect(screen.getByText(/Completion has not been verified/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET"]);
});

test("401 on Start expires the session and clears inventory", async () => {
  permitActions();
  resource.mockResolvedValueOnce(inventory({ ...compute, state: "stopped" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  visit();
  await screen.findByText(compute.instanceId);
  click("Start");
  click("Confirm start");
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(screen.queryByText(compute.instanceId)).toBeNull();
  expect(resource).toHaveBeenCalledTimes(2);
});

test("logout aborts the pending request and ignores a late receipt", async () => {
  permitActions();
  vi.spyOn(config, "logoutUrl").mockReturnValue("#signed-out");
  const pending = deferred();
  resource.mockResolvedValueOnce(inventory(db)).mockReturnValueOnce(pending.promise);
  visit("/rds");
  await screen.findByText("test-db");
  click("Reboot");
  click("Confirm reboot");
  const signal = resource.mock.calls[1][1]?.signal;
  click(/User menu/);
  click("Sign out");
  await waitFor(() => expect(signal?.aborted).toBe(true));
  await act(async () => pending.resolve(Response.json({
    requestId, dbInstanceIdentifier: "test-db", action: "RDS_REBOOT", status: "ACCEPTED",
  }, { status: 202 })));
  expect(screen.queryByText(requestId)).toBeNull();
  expect(resource).toHaveBeenCalledTimes(2);
});

test("a late 401 from an old intent cannot expire a replacement identity or keep its card locked", async () => {
  permitActions();
  const pending = deferred();
  resource.mockResolvedValueOnce(inventory(db)).mockReturnValueOnce(pending.promise);
  visit("/rds");
  await screen.findByText("test-db");
  click("Reboot");
  click("Confirm reboot");
  const signal = resource.mock.calls[1][1]?.signal;
  const replacement = testUser();
  replacement.profile.sub = "replacement";
  replacement.access_token = "next-token";
  await act(async () => manager.events.load(replacement));
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(3));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(new Response(null, { status: 401 })));
  expect(await screen.findByRole("button", { name: "Reboot" })).toHaveProperty("disabled", false);
  expect(screen.queryByText(/your session expired/i)).toBeNull();
});

test("accepted reboot queues a single read after an existing refresh and stays unresolved", async () => {
  permitActions();
  const post = deferred();
  const read = deferred();
  resource.mockResolvedValueOnce(inventory(db)).mockReturnValueOnce(post.promise).mockReturnValueOnce(read.promise);
  visit("/rds");
  await screen.findByText("test-db");
  click("Reboot");
  click("Confirm reboot");
  click("Refresh");
  await act(async () => post.resolve(Response.json({
    requestId, dbInstanceIdentifier: "test-db", action: "RDS_REBOOT", status: "ACCEPTED",
  }, { status: 202 })));
  expect(resource).toHaveBeenCalledTimes(3);
  await act(async () => read.resolve(inventory(db)));
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET", "GET"]);
  expect(screen.getByText(/cannot verify a restart/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reboot" })).toHaveProperty("disabled", true);
  expect(screen.getByText("available")).toBeTruthy();
  expect(screen.queryByText(/Completion verified/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "EC2 Instances" }));
  await screen.findByText("Test compute");
  fireEvent.click(screen.getByRole("link", { name: "RDS Databases" }));
  expect(await screen.findByText(requestId)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reboot" })).toHaveProperty("disabled", true);
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test.each([
  ["REQUESTED", /Request recorded/, true],
  ["IN_PROGRESS", /Request in progress/, true],
  ["UNKNOWN", /Do not retry/, true],
  ["SUCCEEDED", /Completion verified/, false],
  ["FAILED", /operation failed/, false],
] as const)("stored %s is separate from the current resource state", async (status, label, locked) => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(compute)).mockResolvedValueOnce(Response.json({
    requestId, instanceId: compute.instanceId, action: "EC2_STOP", status,
  })).mockResolvedValueOnce(inventory(compute));
  visit();
  await screen.findByText(compute.instanceId);
  click("Stop");
  click("Confirm stop");
  expect(await screen.findByText(label)).toBeTruthy();
  expect(screen.getByText("running")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", locked);
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test.each([
  [403, "Forbidden", /do not have permission/],
  [404, "Resource unavailable", /no longer assigned/],
  [409, "Operation conflict", /still be unresolved/],
  [409, "Instance ineligible", /configuration prevents/],
  [409, "Operation rejected", /AWS rejected/],
  [503, "Lifecycle disabled", /actions are disabled/],
  [503, "Operation unavailable", /service is unavailable/],
] as const)("shows safe feedback for %i %s", async (status, error, message) => {
  permitActions();
  const rejected = error === "Operation rejected";
  const body = rejected ? { error, requestId, action: "EC2_STOP", instanceId: compute.instanceId, status: "FAILED" } : { error };
  resource.mockResolvedValueOnce(inventory(compute)).mockResolvedValueOnce(Response.json(body, { status }));
  visit();
  await screen.findByText(compute.instanceId);
  click("Stop");
  click("Confirm stop");
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", !rejected);
  expect(resource).toHaveBeenCalledTimes(2);
});

test("inventory changes invalidate an open confirmation", async () => {
  permitActions();
  const pending = deferred();
  resource.mockResolvedValueOnce(inventory(compute)).mockReturnValueOnce(pending.promise);
  visit();
  await screen.findByText(compute.instanceId);
  click("Refresh");
  click("Stop");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await act(async () => pending.resolve(inventory({ ...compute, state: "stopping" })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(resource).toHaveBeenCalledTimes(2);
});

test.each(["network", "mismatch", "unknown"])("RDS %s outcome stays locked across refresh", async reason => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(db)).mockImplementationOnce(async () => {
    if (reason === "network") throw Error("private details");
    const unknown = reason === "unknown";
    return Response.json({ requestId, action: "RDS_REBOOT", dbInstanceIdentifier: unknown ? "test-db" : "wrong",
      status: unknown ? "UNKNOWN" : "ACCEPTED", ...(unknown && { error: "Outcome uncertain. Do not retry." }),
      detail: "private details" }, { status: unknown ? 503 : 202 });
  });
  visit("/rds");
  await screen.findByText("test-db");
  click("Reboot");
  expect(screen.getByRole("dialog").textContent).toContain("Database connections will drop");
  click("Confirm reboot");
  expect(await screen.findByText(/Do not retry/)).toBeTruthy();
  expect(Boolean(screen.queryByText(requestId))).toBe(reason === "unknown");
  expect(document.body.textContent).not.toContain("private details");
  expect(resource.mock.calls[1][0]).toBe("/api/v1/resources/rds/test-db/reboot");
  click("Refresh");
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("button", { name: "Reboot" })).toHaveProperty("disabled", true);
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET"]);
});

function count(label: string, value: number) {
  expect(screen.getByRole("heading", { name: label }).nextElementSibling?.textContent).toBe(String(value));
}

for (const service of ["ec2", "rds"]) {
  test(service + " denies a direct visit without read permission even for ADMIN", async () => {
    permissions = permissions.filter(p => p !== service + ":read");
    visit("/" + service);
    expect(await screen.findByText("Access denied")).toBeTruthy();
    expect(resource).not.toHaveBeenCalled();
  });

  test(service + " dispatches one scoped GET under StrictMode and disables lifecycle controls", async () => {
    const pending = deferred();
    resource.mockReturnValueOnce(pending.promise);
    visit("/" + service);
    expect(await screen.findByText(/Loading (EC2|RDS)/)).toBeTruthy();
    expect(screen.queryByLabelText("Resource totals")).toBeNull();
    await waitFor(() => expect(resource).toHaveBeenCalledOnce());
    expect(resource).toHaveBeenCalledWith("/api/v1/resources/" + service, expect.objectContaining({
      method: "GET", headers: { Authorization: "Bearer private-access" },
      redirect: "error", cache: "no-store", mode: "same-origin", signal: expect.anything(),
    }));
    await act(async () => pending.resolve(inventory(service === "ec2" ? instance : db)));
    expect(await screen.findByText(/Last retrieved/)).toBeTruthy();
    expect(screen.queryByText("Demo mode")).toBeNull();
    for (const name of ["Start", "Stop", "Reboot"]) {
      expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
      click(name);
    }
    expect(resource).toHaveBeenCalledOnce();
  });
}

test("EC2 preserves unknown states and reports null and missing fields safely", async () => {
  resource.mockResolvedValueOnce(inventory(instance, ...["stopped", "pending", "stopping", "shutting-down", null]
    .map((state, index) => ({ ...common, instanceId: "test-" + index, state }))));
  visit();
  expect(await screen.findByText("Test compute")).toBeTruthy();
  for (const field of ["192.0.2.1", "i-test", "t3.micro", "running", "stopped", "pending", "stopping", "shutting-down", "Unknown"]) {
    expect(screen.getByText(field)).toBeTruthy();
  }
  expect(screen.getAllByText("Not reported").length).toBeGreaterThan(0);
  count("Total instances", 6);
  count("Running", 1);
  count("Stopped", 1);
  count("Other states", 4);
});

test("RDS renders configuration, false flags and exact AWS status text", async () => {
  const states = ["stopped", "starting", "stopping", "rebooting", "modifying", "creating", "backing-up", "failed", "other"];
  resource.mockResolvedValueOnce(inventory(db, ...states.map(status => ({
    ...common, dbInstanceIdentifier: "db-" + status, engine: "mysql", status,
  }))));
  visit("/rds");
  expect(await screen.findByText("test-db")).toBeTruthy();
  for (const field of ["postgres", "17", "db.t3.micro", "20 GiB", "available", ...states]) {
    expect(screen.getByText(field)).toBeTruthy();
  }
  expect(screen.getAllByText("No")).toHaveLength(2);
  count("Total databases", 10);
  count("Available", 1);
  count("Stopped", 1);
  count("Other states", 8);
});

test.each([null, fetchedAt])("authorized empty inventory with fetchedAt %s", async time => {
  resource.mockResolvedValueOnce(Response.json({ resources: [], count: 0, fetchedAt: time }));
  visit();
  expect(await screen.findByText(/No authorized resources/)).toBeTruthy();
  count("Total instances", 0);
  expect(Boolean(screen.queryByText(/Last retrieved/))).toBe(Boolean(time));
});

test.each([[403, "Access denied"], [503, "Service unavailable"], [500, "Could not load resources"]] as const)(
  "failed refresh %i clears the previous inventory", async (status, message) => {
    visit();
    await screen.findByText("Test compute");
    resource.mockResolvedValueOnce(new Response("private-error", { status }));
    click("Refresh");
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText("Test compute")).toBeNull();
    expect(screen.queryByLabelText("Resource totals")).toBeNull();
    expect(document.body.textContent).not.toMatch(/private-error|web-server-01|No authorized resources/);
    expect(resource).toHaveBeenCalledTimes(2);
  },
);

test("401 expires the session without redirecting automatically", async () => {
  const remove = vi.spyOn(UserManager.prototype, "removeUser");
  resource.mockResolvedValueOnce(new Response(null, { status: 401 }));
  visit();
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(remove).toHaveBeenCalledOnce();
  expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
  expect(resource).toHaveBeenCalledOnce();
});

test.each(["network", "timeout", "malformed", "invalid row", "count", "timestamp"])("%s failure is safe and retryable", async failure => {
  resource.mockImplementationOnce(async () => {
    if (failure === "network") throw new Error("private-network");
    if (failure === "timeout") throw new DOMException("private-timeout", "TimeoutError");
    if (failure === "malformed") return new Response("private-invalid");
    if (failure === "invalid row") return inventory(instance, { ...instance, state: 123 });
    return Response.json({ resources: [instance], count: failure === "count" ? 2 : 1, fetchedAt: failure === "count" ? fetchedAt : null });
  });
  visit();
  await screen.findByText("Could not load resources");
  expect(document.body.textContent).not.toMatch(/private-|Test compute|web-server-01/);
  click("Try again");
  expect(await screen.findByText("Test compute")).toBeTruthy();
});

test("navigation aborts prior reads and a late result cannot replace refreshed inventory", async () => {
  const pending = deferred();
  resource.mockReturnValueOnce(pending.promise);
  visit();
  await waitFor(() => expect(resource).toHaveBeenCalledOnce());
  const signal = resource.mock.calls[0][1]?.signal;
  fireEvent.click(screen.getByRole("link", { name: "Overview" }));
  await screen.findByText("Infrastructure overview");
  await screen.findByText("test-db");
  expect(signal?.aborted).toBe(true);
  fireEvent.click(screen.getByRole("link", { name: "EC2 Instances" }));
  await screen.findByText("Test compute");
  const refresh = deferred();
  resource.mockReturnValueOnce(refresh.promise);
  click("Refresh");
  expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty("disabled", true);
  click("Refresh");
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(5));
  await act(async () => refresh.resolve(inventory({ ...instance, name: "New result" })));
  await act(async () => pending.resolve(inventory({ ...instance, name: "Old result" })));
  expect(screen.getByText("New result")).toBeTruthy();
  expect(screen.queryByText("Old result")).toBeNull();
});

test("unmount cancels the inventory request", async () => {
  resource.mockReturnValueOnce(deferred().promise);
  const view = visit();
  await waitFor(() => expect(resource).toHaveBeenCalledOnce());
  view.unmount();
  expect(resource.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test("identity change drops visible results and checks the new permissions", async () => {
  visit();
  await screen.findByText("Test compute");
  const replacement = testUser();
  replacement.profile.sub = "replacement";
  replacement.access_token = "replacement-access";
  permissions = [];
  await act(async () => manager.events.load(replacement));
  expect(await screen.findByText("Access denied")).toBeTruthy();
  expect(screen.queryByText("Test compute")).toBeNull();
  expect(resource).toHaveBeenCalledOnce();
});

test("signing out removes inventory", async () => {
  vi.spyOn(config, "logoutUrl").mockReturnValue("#signed-out");
  visit();
  await screen.findByText("Test compute");
  click(/User menu/);
  click("Sign out");
  await waitFor(() => expect(screen.queryByText("Test compute")).toBeNull());
});

test("an empty EC2 Name tag uses the stable instance ID", async () => {
  resource.mockResolvedValueOnce(inventory({ ...instance, name: "" }));
  visit();
  expect(await screen.findByRole("heading", { name: instance.instanceId })).toBeTruthy();
});

test("expiry aborts a pending resource read and discards late inventory", async () => {
  let expire: (() => void) | undefined;
  vi.mocked(UserManager.prototype.getUser).mockImplementation(async function (this: UserManager) {
    vi.spyOn(this.events, "addAccessTokenExpired").mockImplementation(listener => {
      expire = listener;
      return () => { expire = undefined; };
    });
    return testUser();
  });
  const pending = deferred();
  resource.mockReturnValueOnce(pending.promise);
  visit();
  await waitFor(() => expect(resource).toHaveBeenCalledOnce());
  await act(async () => expire?.());
  expect(await screen.findByText(/your session expired/i)).toBeTruthy();
  expect(resource.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => pending.resolve(inventory(instance)));
  expect(screen.queryByText("Test compute")).toBeNull();
  expect(UserManager.prototype.signinRedirect).not.toHaveBeenCalled();
});

test("overview combines concurrent reads, filters real rows and paginates exact states", async () => {
  const pending = deferred();
  resource.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(inventory(db,
    { ...db, dbInstanceIdentifier: "another", status: "stopped", environment: "Lab" },
    { ...db, dbInstanceIdentifier: "changing", status: "modifying" }));
  visit("/");
  await screen.findByText("test-db");
  expect(resource).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Totals are incomplete/)).toBeTruthy();
  await act(async () => pending.resolve(inventory(instance,
    ...["pending", null, "available", "stopped"].map((state, i) => ({
      ...instance, name: null, instanceId: "id-" + i, state,
    })))));
  count("EC2 instances", 5);
  count("RDS databases", 3);
  count("Active", 2);
  count("Stopped", 2);
  count("Other states", 4);
  expect(screen.getByText("Unknown")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Test compute" }).getAttribute("href")).toBe("/ec2");
  expect(screen.getByRole("link", { name: "test-db" }).getAttribute("href")).toBe("/rds");
  expect(screen.getByText("Read only")).toBeTruthy();
  expect(screen.getByText(/once audit logging/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/demo|web-server-01|CPU usage|Backup window|Production|Staging|192\.0\.2/i);
  click("Next resources");
  expect(screen.getByText("modifying")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Lab" } });
  count("EC2 instances", 0);
  count("RDS databases", 1);
  count("Active", 0);
  count("Stopped", 1);
  count("Other states", 0);
  expect(screen.getByText("another")).toBeTruthy();
  expect(screen.queryByText("Test compute")).toBeNull();
  expect(resource).toHaveBeenCalledTimes(2);
});

test("only successful empty collections produce an empty overview", async () => {
  resource.mockImplementation(async () => inventory());
  visit("/");
  await screen.findByText("No resources to display");
  count("EC2 instances", 0);
  count("RDS databases", 0);
  expect(screen.getAllByRole("option")).toHaveLength(1);
});

test.each(["denied", "unavailable", "network"])("overview isolates %s RDS", async failure => {
  if (failure === "denied") permissions = ["ec2:read"];
  resource.mockImplementation(async path => {
    if (path.endsWith("/ec2")) return inventory(instance);
    if (failure === "network") throw new Error("private-details");
    return new Response("private-details", { status: 503 });
  });
  visit("/");
  await screen.findByText("Test compute");
  expect(screen.getByText(/Totals are incomplete/)).toBeTruthy();
  count("EC2 instances", 1);
  count("Active", 1);
  expect(screen.getByRole("heading", { name: "RDS databases" }).nextElementSibling?.textContent).toBe("\u2014");
  expect(resource).toHaveBeenCalledTimes(failure === "denied" ? 1 : 2);
  expect(document.body.textContent).not.toContain("private-details");
});

test("both unavailable services withhold totals and manual refresh restores both", async () => {
  resource.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  visit("/");
  await screen.findByText("Inventory unavailable");
  expect(screen.queryByLabelText("Resource totals")).toBeNull();
  expect(screen.queryByText("No resources to display")).toBeNull();
  click("Try again");
  await screen.findByText("Test compute");
  await screen.findByText("test-db");
  expect(resource).toHaveBeenCalledTimes(4);
});

afterEach(() => vi.useRealTimers());

async function timedVisit(path = "/") {
  vi.useFakeTimers();
  let view!: ReturnType<typeof visit>;
  await act(async () => { view = visit(path); });
  return view;
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function visibility(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

test("each service waits 30 seconds after completion, with no overlap or persistent storage", async () => {
  const store = vi.spyOn(Storage.prototype, "setItem");
  const pending = deferred();
  await timedVisit();
  expect(resource).toHaveBeenCalledTimes(2);
  resource.mockReturnValueOnce(pending.promise);
  await advance(29_999);
  expect(resource).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(resource).toHaveBeenCalledTimes(4);
  expect(screen.getByText(/Refreshing/)).toBeTruthy();
  click("Refresh");
  await advance(31_000);
  expect(resource).toHaveBeenCalledTimes(5);
  await act(async () => pending.resolve(inventory({ ...instance, state: "stopped" })));
  count("Active", 1);
  count("Stopped", 1);
  await advance(29_999);
  expect(resource).toHaveBeenCalledTimes(6);
  await advance(1);
  expect(resource).toHaveBeenCalledTimes(7);
  expect(store).not.toHaveBeenCalled();
  for (const [, init] of resource.mock.calls) {
    expect(init?.method).toBe("GET");
    expect(init?.headers).toEqual({ Authorization: "Bearer private-access" });
  }
});

test("polling never retries an interrupted intent or generates a replacement key", async () => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(db)).mockRejectedValueOnce(new TypeError("connection lost"));
  await timedVisit("/rds");
  const generate = vi.spyOn(crypto, "randomUUID");
  click("Reboot");
  await act(async () => click("Confirm reboot"));
  await advance(90_000);
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET", "GET", "GET"]);
  expect(generate).toHaveBeenCalledOnce();
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reboot" })).toHaveProperty("disabled", true);
});

test("hidden tab aborts, skips timers and ignores late failures after resume", async () => {
  const pending = deferred();
  resource.mockReturnValueOnce(pending.promise);
  await timedVisit("/rds");
  await visibility(true);
  expect(resource.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await advance(90_000);
  expect(resource).toHaveBeenCalledOnce();
  await visibility(false);
  await act(async () => pending.resolve(new Response(null, { status: 401 })));
  expect(screen.getByText("test-db")).toBeTruthy();
  await advance(30_000);
  expect(resource).toHaveBeenCalledTimes(3);
  await visibility(true);
  await advance(60_000);
  expect(resource).toHaveBeenCalledTimes(3);
});

test.each(["logout", "unmount", "navigation", "expiry", "replacement", "401", "403"])(
  "polling stops on %s", async reason => {
    vi.spyOn(config, "logoutUrl").mockReturnValue("#signed-out");
    const user = testUser();
    vi.mocked(UserManager.prototype.getUser).mockImplementation(async function (this: UserManager) {
      manager = this;
      return user;
    });
    const view = await timedVisit("/ec2");
    expect(screen.getByText("Test compute")).toBeTruthy();
    if (reason === "logout") click(/User menu/);
    await act(async () => {
      if (reason === "logout") click("Sign out");
      if (reason === "navigation") fireEvent.click(screen.getByRole("link", { name: "Settings" }));
      if (reason === "unmount") view.unmount();
      if (reason === "expiry") user.expires_at = 1;
      if (reason === "replacement") {
        permissions = [];
        const next = testUser();
        next.profile.sub = "different";
        await manager.events.load(next);
      }
      if (reason === "401" || reason === "403") resource.mockResolvedValueOnce(new Response(null, { status: Number(reason) }));
    });
    await advance(30_000);
    expect(screen.queryByText("Test compute")).toBeNull();
    await advance(120_000);
    expect(resource).toHaveBeenCalledTimes(["401", "403"].includes(reason) ? 2 : 1);
  },
);

test("temporary failures clear data and back off three times before pausing", async () => {
  await timedVisit("/ec2");
  resource.mockImplementation(async () => new Response(null, { status: 503 }));
  await advance(30_000);
  expect(screen.queryByText("Test compute")).toBeNull();
  let attempts = 2;
  for (const delay of [60_000, 120_000, 240_000]) {
    await advance(delay - 1);
    expect(resource).toHaveBeenCalledTimes(attempts);
    await advance(1);
    expect(resource).toHaveBeenCalledTimes(++attempts);
  }
  expect(screen.getByText(/Auto refresh paused/)).toBeTruthy();
  await advance(100_000);
  expect(resource).toHaveBeenCalledTimes(5);
  resource.mockResolvedValueOnce(inventory(instance));
  await act(async () => click("Try again"));
  expect(screen.getByText("Test compute")).toBeTruthy();
});

test("overview clears a revoked service and continues polling only the other one", async () => {
  await timedVisit();
  resource.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await advance(30_000);
  expect(screen.queryByText("Test compute")).toBeNull();
  expect(screen.getByText("test-db")).toBeTruthy();
  expect(screen.getByText(/Totals are incomplete/)).toBeTruthy();
  count("Active", 1);
  await advance(60_000);
  expect(resource.mock.calls.filter(([path]) => path.endsWith("/ec2"))).toHaveLength(2);
  expect(resource.mock.calls.filter(([path]) => path.endsWith("/rds"))).toHaveLength(4);
});

test("manual refresh resets the automatic deadline and pagination follows shrinking results", async () => {
  permissions = ["ec2:read"];
  resource.mockResolvedValueOnce(inventory(...Array.from({ length: 7 }, (_, i) => ({
    ...instance, instanceId: "item-" + i, name: null,
  }))));
  await timedVisit();
  click("Next resources");
  expect(screen.getByText("item-6")).toBeTruthy();
  await advance(20_000);
  await act(async () => click("Refresh"));
  expect(screen.getByText("Test compute")).toBeTruthy();
  await advance(29_999);
  expect(resource).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(resource).toHaveBeenCalledTimes(3);
});
