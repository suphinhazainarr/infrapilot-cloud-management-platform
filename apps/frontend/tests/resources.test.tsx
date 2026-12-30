import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UserManager } from "oidc-client-ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "@/App";

import * as config from "@/auth/auth.config";
import * as lifecyclePolicy from "@/lib/lifecycleAvailability";
import { configureCognito } from "./setup";
import { testUser } from "./user.fixture";

const fetchedAt = "2026-01-02T09:15:00.000Z";
const common = { region: "us-west-2", environment: "Development", availabilityZone: null };
const instance = { ...common, instanceId: "i-test", name: "Test compute", state: "running",
  privateIpAddress: "192.0.2.1", instanceType: "t3.micro", launchTime: fetchedAt };
const db = { ...common, dbInstanceIdentifier: "test-db", engine: "postgres", engineVersion: "17",
  status: "available", dbInstanceClass: "db.t3.micro", allocatedStorageGiB: 20, multiAz: false,
  publiclyAccessible: false, instanceCreateTime: null };

const decision = (action: string) => ({ enabled: true, busy: false, allowedActions: [action] });
let advertise = false;
function inventory(...resources: unknown[]) {
  if (advertise) resources = resources.map((item, index) => {
    const row = item as Record<string, unknown>;
    return { resourceRef: String.fromCharCode(65 + index).repeat(43),
      lifecycle: decision((row.state ?? row.status) === "stopped" ? "start" : "stop"), ...row };
  });
  return Response.json({ resources, count: resources.length, fetchedAt: advertise ? new Date().toISOString() : fetchedAt });
}
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { resolve, promise };
}

const reads = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
let manager: UserManager;
let permissions: string[];
let roles: string[];
const resource = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  configureCognito();
  advertise = false;
  reads.mockReset().mockImplementation(async () => Response.json({ operations: [], truncated: false }));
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
    if (String(path).startsWith("/api/v1/operations/")) return reads(String(path), init);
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
  permissions.push("ec2:stop", "ec2:start", "rds:stop", "rds:start", "rds:reboot");
  advertise = true;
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
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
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
      expect(enabled.map(button => button.textContent)).toEqual(index === 0 ? ["Stop"] : index === 1 ? ["Start"] : []);
    }
    expect(resource).toHaveBeenCalledOnce();
  });
}

test("the action list for one target cannot authorize a second target", async () => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(compute, { ...compute, instanceId: "i-01234568", lifecycle: null }));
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

test("the current EC2 review lock rejects reboot even if advertised", async () => {
  permitActions();
  permissions.push("ec2:reboot");
  resource.mockResolvedValueOnce(inventory({ ...compute, lifecycle: { ...decision("stop"), allowedActions: ["reboot", "stop"] } }));
  await timedVisit("/ec2");
  expect(button("Stop")).toHaveProperty("disabled", false);
  expect(screen.getByText(/EC2 restart verification/)).toBeTruthy();
  expect(button("Reboot")).toHaveProperty("disabled", true);
  expect(resource).toHaveBeenCalledOnce();
});

test("reviewed EC2 reboot confirms once and running never establishes completion", async () => {
  vi.spyOn(lifecyclePolicy, "supportsReboot").mockReturnValue(true);
  permitActions();
  permissions.push("ec2:reboot");
  const running = { ...compute, lifecycle: { enabled: true, busy: false, allowedActions: ["stop", "reboot"] } };
  resource.mockResolvedValueOnce(inventory(running)).mockResolvedValueOnce(Response.json({
    instanceId: compute.instanceId, action: "EC2_REBOOT", status: "ACCEPTED", requestId,
  }, { status: 202 })).mockResolvedValueOnce(inventory(running));
  reads.mockResolvedValueOnce(recovery()).mockResolvedValueOnce(Response.json({
    ...receipt, resourceType: "EC2", action: "EC2_REBOOT", status: "UNKNOWN",
  }));
  await timedVisit("/ec2");
  click("Reboot");
  expect(screen.getByRole("dialog").textContent).toContain("hard reboot");
  click("Cancel");
  expect(resource).toHaveBeenCalledOnce();
  click("Reboot");
  const confirm = button("Confirm reboot");
  await act(async () => { confirm.click(); confirm.click(); });
  expect(resource.mock.calls[1][0]).toBe("/api/v1/resources/ec2/i-01234567/reboot");
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(screen.getByText(/Reboot accepted/)).toBeTruthy();
  expect(screen.getByText("running")).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
  await advance(5000);
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(button("Reboot")).toHaveProperty("disabled", true);
  expect(screen.queryByText(/Completion verified/)).toBeNull();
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
  click("Stop");
  click("Confirm stop");
  const signal = resource.mock.calls[1][1]?.signal;
  click(/User menu/);
  click("Sign out");
  await waitFor(() => expect(signal?.aborted).toBe(true));
  await act(async () => pending.resolve(Response.json({
    requestId, dbInstanceIdentifier: "test-db", action: "RDS_STOP", status: "ACCEPTED",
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
  click("Stop");
  click("Confirm stop");
  const signal = resource.mock.calls[1][1]?.signal;
  const replacement = testUser();
  replacement.profile.sub = "replacement";
  replacement.access_token = "next-token";
  await act(async () => manager.events.load(replacement));
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(3));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(new Response(null, { status: 401 })));
  expect(await screen.findByRole("button", { name: "Stop" })).toHaveProperty("disabled", false);
  expect(screen.queryByText(/your session expired/i)).toBeNull();
});

test("accepted stop queues a single read after an existing refresh and stays unresolved", async () => {
  permitActions();
  const post = deferred();
  const read = deferred();
  resource.mockResolvedValueOnce(inventory(db)).mockReturnValueOnce(post.promise).mockReturnValueOnce(read.promise);
  visit("/rds");
  await screen.findByText("test-db");
  click("Stop");
  click("Confirm stop");
  click("Refresh");
  await act(async () => post.resolve(Response.json({
    requestId, dbInstanceIdentifier: "test-db", action: "RDS_STOP", status: "ACCEPTED",
  }, { status: 202 })));
  expect(resource).toHaveBeenCalledTimes(3);
  await act(async () => read.resolve(inventory(db)));
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET", "GET"]);
  expect(screen.getByText(/AWS accepted the request/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
  expect(screen.getByText("available")).toBeTruthy();
  expect(screen.queryByText(/Completion verified/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "EC2 Instances" }));
  await screen.findByText("Test compute");
  fireEvent.click(screen.getByRole("link", { name: "RDS Databases" }));
  expect(await screen.findByText(requestId)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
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
  await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", locked));
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test.each([
  [403, "Forbidden", /Access changed/],
  [404, "Resource unavailable", /Access changed/],
  [409, "Operation conflict", /still be unresolved/],
  [409, "Instance ineligible", /configuration prevents/],
  [409, "Operation rejected", /AWS rejected/],
  [503, "Lifecycle disabled", /actions are disabled/],
  [503, "Operation unavailable", /service is unavailable/],
] as const)("shows safe feedback for %i %s", async (status, error, message) => {
  permitActions();
  const rejected = error === "Operation rejected";
  const body = rejected ? { error, requestId, action: "EC2_STOP", instanceId: compute.instanceId, status: "FAILED" } : { error };
  resource.mockResolvedValueOnce(inventory(compute)).mockResolvedValueOnce(Response.json(body, { status })).mockResolvedValueOnce(inventory(compute));
  visit();
  await screen.findByText(compute.instanceId);
  click("Stop");
  click("Confirm stop");
  expect(await screen.findByText(message)).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", !rejected));
  expect(resource).toHaveBeenCalledTimes(rejected ? 3 : 2);
});

test("inventory changes invalidate an open confirmation", async () => {
  permitActions();
  const pending = deferred();
  resource.mockResolvedValueOnce(inventory(compute)).mockReturnValueOnce(pending.promise);
  visit();
  await screen.findByText(compute.instanceId);
  const refresh = screen.getByRole("button", { name: "Refresh" });
  click("Stop");
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(refresh);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => pending.resolve(inventory({ ...compute, state: "stopping" })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(resource).toHaveBeenCalledTimes(2);
});

test.each(["network", "mismatch", "unknown"])("RDS %s outcome stays locked across refresh", async reason => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(db)).mockImplementationOnce(async () => {
    if (reason === "network") throw Error("private details");
    const unknown = reason === "unknown";
    return Response.json({ requestId, action: "RDS_STOP", dbInstanceIdentifier: unknown ? "test-db" : "wrong",
      status: unknown ? "UNKNOWN" : "ACCEPTED", ...(unknown && { error: "Outcome uncertain. Do not retry." }),
      detail: "private details" }, { status: unknown ? 503 : 202 });
  });
  visit("/rds");
  await screen.findByText("test-db");
  click("Stop");
  expect(screen.getByRole("dialog").textContent).toContain("Connections will close");
  click("Confirm stop");
  expect(await screen.findByText(/Do not retry/)).toBeTruthy();
  expect(Boolean(screen.queryByText(requestId))).toBe(reason === "unknown");
  expect(document.body.textContent).not.toContain("private details");
  expect(resource.mock.calls[1][0]).toBe("/api/v1/resources/rds/test-db/stop");
  click("Refresh");
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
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

test.each(["network", "503"])("overview preserves inventory during activity %s failure and reloads on return", async failure => {
  permissions.push("activity:readall");
  let attempts = 0;
  let unavailable = true;
  resource.mockImplementation(async path => {
    if (path === "/api/v1/activity?limit=5") {
      attempts++;
      if (unavailable) {
        if (failure === "network") throw Error("private detail");
        return new Response("private detail", { status: 503 });
      }
      return Response.json({ items: [], nextCursor: null });
    }
    return inventory(path.endsWith("/ec2") ? instance : { ...db, status: "stopped" });
  });
  visit("/");
  await screen.findByText("Recent activity is unavailable.");
  await screen.findByText("test-db");
  expect(screen.getByText("Test compute")).toBeTruthy();
  expect(document.body.textContent).not.toContain("private detail");
  count("EC2 instances", 1);
  count("RDS databases", 1);
  count("Active", 1);
  count("Stopped", 1);
  count("Other states", 0);
  const loaded = resource.mock.calls.length;
  const initial = attempts;
  expect(initial).toBe(1);
  click("Refresh");
  await waitFor(() => expect(resource).toHaveBeenCalledTimes(loaded + 2));
  expect(attempts).toBe(initial);
  unavailable = false;
  fireEvent.click(screen.getByRole("link", { name: "EC2 Instances" }));
  await screen.findByText("Test compute");
  fireEvent.click(screen.getByRole("link", { name: "Overview" }));
  await screen.findByText("No activity yet.");
  expect(attempts).toBe(initial + 1);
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
  expect(screen.getByText("Assigned resources")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Recent activity" })).toBeNull();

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
  click("Stop");
  await act(async () => click("Confirm stop"));
  await advance(90_000);
  expect(resource.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET", "GET", "GET", "GET"]);
  expect(generate).toHaveBeenCalledOnce();
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty("disabled", true);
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

const receipt = { requestId, action: "RDS_STOP", resourceType: "RDS", resourceRef: "A".repeat(43),
  status: "ACCEPTED", updatedAt: fetchedAt };
function recovery(...operations: unknown[]) {
  return Response.json({ operations, truncated: false });
}
const button = (name: string) => screen.getByRole("button", { name });

test("stale backend evidence keeps inventory visible without granting Stop", async () => {
  permitActions();
  resource.mockResolvedValueOnce(Response.json({ count: 1, fetchedAt: new Date(Date.now() - 120000).toISOString(),
    resources: [{ ...db, resourceRef: receipt.resourceRef, lifecycle: decision("stop") }] }));
  await timedVisit("/rds");
  expect(screen.getByText("test-db")).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("removing an assignment clears private receipts even if the card subsequently returns", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(receipt));
  await timedVisit("/rds");
  expect(screen.getByText(requestId)).toBeTruthy();
  resource.mockResolvedValueOnce(inventory());
  await act(async () => click("Refresh"));
  await act(async () => click("Refresh"));
  expect(screen.queryByText(requestId)).toBeNull();
  expect(button("Stop")).toHaveProperty("disabled", true);
  await advance(5000);
  expect(reads).toHaveBeenCalledOnce();
});

test("a delayed inventory read started before completion cannot unlock a subsequent action", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(receipt)).mockResolvedValueOnce(Response.json({ ...receipt, status: "SUCCEEDED" }));
  await timedVisit("/rds");
  const old = deferred();
  const next = deferred();
  resource.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  click("Refresh");
  await advance(5000);
  await act(async () => old.resolve(inventory(db)));
  expect(button("Stop")).toHaveProperty("disabled", true);
  await act(async () => next.resolve(inventory({ ...db, lifecycle: { ...decision("stop"), busy: true } })));
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("a stale terminal receipt cannot release ACCEPTED and the tracking deadline is finite", async () => {
  permitActions();
  const user = testUser();
  user.expires_in = 1800;
  vi.mocked(UserManager.prototype.getUser).mockResolvedValue(user);
  reads.mockResolvedValueOnce(recovery(receipt))
    .mockResolvedValueOnce(Response.json({ ...receipt, status: "SUCCEEDED", updatedAt: "2025-01-01T00:00:00.000Z" }))
    .mockImplementation(async () => Response.json(receipt));
  await timedVisit("/rds");
  await advance(5000);
  expect(screen.getByText(/Completion has not been verified/)).toBeTruthy();
  await advance(610000);
  expect(screen.getByText(/Tracking paused/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
  expect(reads.mock.calls.length).toBeLessThanOrEqual(121);
});

test("only an exact, idle decision with a valid reference can activate a card", async () => {
  permitActions();
  const idle = decision("stop");
  const invalid = [null, {}, [], "enabled", { ...idle, busy: true }, { ...idle, busy: null },
    { ...idle, enabled: false }, { ...idle, enabled: 1 }, { ...idle, extra: true },
    decision("STOP"), decision("REBOOT"), decision("start"), { ...idle, allowedActions: ["stop", "start"] },
    { ...idle, allowedActions: ["start", "reboot"] }, { ...idle, allowedActions: ["reboot", "reboot"] },
    { ...idle, allowedActions: ["stop", "stop"] }, { ...idle, allowedActions: "stop" }];
  resource.mockResolvedValueOnce(inventory(...invalid.map((lifecycle, i) => ({
    ...db, dbInstanceIdentifier: "db-" + i, lifecycle,
  })), { ...db, resourceRef: "short" }));
  await timedVisit("/rds");
  expect(screen.getAllByRole("group", { name: /Lifecycle/ })).toHaveLength(invalid.length + 1);
  for (const action of ["Start", "Stop", "Reboot"]) {
    expect(screen.getAllByRole("button", { name: action }).every(b => b.hasAttribute("disabled"))).toBe(true);
  }
});

const rebootDb = { ...db, lifecycle: decision("reboot") };
const rebootReceipt = { ...receipt, action: "RDS_REBOOT" };

test.each([
  ["feature withheld", { lifecycle: decision("stop") }, /disabled or withheld/],
  ["stopped", { status: "stopped" }, /must be available/],
  ["transition", { status: "rebooting" }, /must be available/],
  ["unsupported", { multiAz: true }, /unsupported/],
  ["missing grant", {}, /do not have permission/],
  ["stale", { lifecycle: null }, /stale or unavailable/],
  ["busy", { lifecycle: { enabled: false, busy: true, allowedActions: [] } }, /operation is unresolved/],
] as const)("RDS reboot explains a locked card (%s)", async (reason, override, explanation) => {
  permitActions();
  if (reason === "missing grant") permissions = permissions.filter(p => p !== "rds:reboot");
  resource.mockResolvedValueOnce(inventory({ ...rebootDb, ...override }));
  await timedVisit("/rds");
  expect(button("Reboot")).toHaveProperty("disabled", true);
  expect(screen.getByText(explanation)).toBeTruthy();
  expect(resource).toHaveBeenCalledOnce();
});

test("RDS reboot confirms once and waits for verified completion and fresh inventory", async () => {
  permitActions();
  const both = { ...db, lifecycle: { ...decision("stop"), allowedActions: ["stop", "reboot"] } };
  const refreshed = deferred();
  resource.mockResolvedValueOnce(inventory(both))
    .mockResolvedValueOnce(Response.json({ requestId, action: "RDS_REBOOT", dbInstanceIdentifier: "test-db",
      status: "ACCEPTED" }, { status: 202 }))
    .mockResolvedValueOnce(inventory(both)).mockReturnValueOnce(refreshed.promise);
  reads.mockResolvedValueOnce(recovery()).mockResolvedValueOnce(Response.json({ ...rebootReceipt, status: "SUCCEEDED" }));
  await timedVisit("/rds");
  expect(button("Stop")).toHaveProperty("disabled", false);
  click("Reboot");
  const dialog = screen.getByRole("dialog");
  for (const label of ["Reboot RDS database", "test-db", "Development", "us-west-2", "active database connections"]) {
    expect(dialog.textContent).toContain(label);
  }
  click("Cancel");
  expect(resource).toHaveBeenCalledOnce();
  click("Reboot");
  const confirm = button("Confirm reboot");
  await act(async () => { confirm.click(); confirm.click(); });
  const posts = resource.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0][0]).toBe("/api/v1/resources/rds/test-db/reboot");
  expect(screen.getByText(/Reboot accepted by AWS/)).toBeTruthy();
  expect(screen.queryByText(/Reboot completion verified/)).toBeNull();
  expect(button("Reboot")).toHaveProperty("disabled", true);
  expect(button("Stop")).toHaveProperty("disabled", true);
  await advance(5000);
  expect(screen.getByText(/Reboot completion verified/)).toBeTruthy();
  expect(button("Reboot")).toHaveProperty("disabled", true);
  await act(async () => refreshed.resolve(inventory(rebootDb)));
  expect(button("Reboot")).toHaveProperty("disabled", false);
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("lost reboot response recovers UNKNOWN by reference across reload without resubmission", async () => {
  permitActions();
  const unknown = { ...rebootReceipt, status: "UNKNOWN" };
  reads.mockResolvedValueOnce(recovery()).mockResolvedValueOnce(recovery(unknown)).mockResolvedValueOnce(recovery(unknown));
  resource.mockResolvedValueOnce(inventory(rebootDb)).mockRejectedValueOnce(Error("private"))
    .mockImplementation(async () => inventory(rebootDb));
  const first = await timedVisit("/rds");
  click("Reboot");
  await act(async () => click("Confirm reboot"));
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(screen.queryByText(/private/)).toBeNull();
  await advance(5000);
  expect(screen.getByText(requestId)).toBeTruthy();
  first.unmount();
  await act(async () => { visit("/rds"); });
  expect(screen.getByText(/Reboot outcome uncertain/)).toBeTruthy();
  expect(button("Reboot")).toHaveProperty("disabled", true);
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test.each([401, 403, "identity"] as const)("reboot tracking clears private receipts on %s", async reason => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(rebootReceipt));
  await timedVisit("/rds");
  expect(screen.getByText(requestId)).toBeTruthy();
  if (reason === "identity") {
    const replacement = testUser();
    replacement.profile.sub = "replacement";
    await act(async () => manager.events.load(replacement));
  } else {
    reads.mockResolvedValueOnce(new Response(null, { status: reason }));
    await advance(5000);
  }
  expect(screen.queryByText(requestId)).toBeNull();
  expect(screen.queryByText(/Reboot accepted/)).toBeNull();
});

test("recovered reboot distinguishes requested, processing and failed", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery({ ...rebootReceipt, status: "REQUESTED" }))
    .mockResolvedValueOnce(Response.json({ ...rebootReceipt, status: "IN_PROGRESS" }))
    .mockResolvedValueOnce(Response.json({ ...rebootReceipt, status: "FAILED" }));
  await timedVisit("/rds");
  expect(screen.getByText(/Reboot requested/)).toBeTruthy();
  await advance(5000);
  expect(screen.getByText(/Processing reboot request/)).toBeTruthy();
  await advance(5000);
  expect(screen.getByText(/Reboot failed/)).toBeTruthy();
});

test("RDS Start uses one confirmation and stays locked through acceptance until fresh capabilities", async () => {
  permitActions();
  const next = deferred();
  resource.mockResolvedValueOnce(inventory({ ...db, status: "stopped" }))
    .mockResolvedValueOnce(Response.json({ requestId, action: "RDS_START", dbInstanceIdentifier: "test-db",
      status: "ACCEPTED" }, { status: 202 }))
    .mockResolvedValueOnce(inventory(db)).mockReturnValueOnce(next.promise);
  reads.mockResolvedValueOnce(recovery()).mockResolvedValueOnce(Response.json({
    ...receipt, action: "RDS_START", status: "SUCCEEDED",
  }));
  await timedVisit("/rds");
  expect(button("Reboot")).toHaveProperty("disabled", true);
  click("Start");
  await act(async () => click("Confirm start"));
  expect(resource.mock.calls[1][0]).toBe("/api/v1/resources/rds/test-db/start");
  expect(button("Stop")).toHaveProperty("disabled", true);
  await advance(4999);
  expect(reads).toHaveBeenCalledOnce();
  await advance(1);
  expect(screen.getByText(/Completion verified/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
  await act(async () => next.resolve(inventory(db)));
  expect(button("Stop")).toHaveProperty("disabled", false);
  await advance(15000);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test("reload recovers by immutable reference across a rename and excludes a same-name replacement", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(receipt)).mockResolvedValueOnce(recovery(receipt));
  const first = await timedVisit("/rds");
  expect(screen.getByText(requestId)).toBeTruthy();
  first.unmount();
  resource.mockResolvedValueOnce(inventory({ ...db, dbInstanceIdentifier: "renamed" }, db));
  await act(async () => { visit("/rds"); });
  expect(screen.getByText(requestId)).toBeTruthy();
  const [original, replacement] = screen.getAllByRole("button", { name: "Stop" });
  expect(original).toHaveProperty("disabled", true);
  expect(replacement).toHaveProperty("disabled", false);
  expect(reads).toHaveBeenCalledTimes(2);
});

test.each(["malformed", "failed", "truncated"])("%s recovery never enables actions", async reason => {
  permitActions();
  const pending = deferred();
  reads.mockReturnValueOnce(pending.promise);
  await timedVisit("/rds");
  expect(button("Stop")).toHaveProperty("disabled", true);
  await act(async () => pending.resolve(reason === "failed" ? new Response(null, { status: 503 })
    : reason === "truncated" ? Response.json({ operations: [], truncated: true }) : recovery({ ...receipt, status: "FAILED" })));
  expect(screen.getByText(/recovery incomplete/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("polling serializes slow reads, backs off, and stops on UNKNOWN", async () => {
  permitActions();
  const slow = deferred();
  reads.mockResolvedValueOnce(recovery({ ...receipt, status: "REQUESTED" }))
    .mockReturnValueOnce(slow.promise).mockResolvedValueOnce(Response.json({ ...receipt, status: "IN_PROGRESS" }))
    .mockResolvedValueOnce(Response.json({ ...receipt, status: "UNKNOWN" }))
    .mockResolvedValueOnce(Response.json({ ...receipt, status: "FAILED" }));
  await timedVisit("/rds");
  await advance(11000);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(reads.mock.calls[1][0]).toBe("/api/v1/operations/" + requestId);
  await act(async () => slow.resolve(new Response(null, { status: 503 })));
  await advance(9999);
  expect(reads).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(screen.getByText(/Request in progress/)).toBeTruthy();
  await advance(5000);
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
  await advance(60000);
  expect(reads).toHaveBeenCalledTimes(4);
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("four consecutive read failures pause tracking without releasing the reservation", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(receipt)).mockRejectedValue(Error("private"));
  await timedVisit("/rds");
  await advance(125000);
  expect(reads).toHaveBeenCalledTimes(5);
  expect(screen.getByText(/Tracking paused/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test.each([401, 403, 404, "mismatch", "inventory"] as const)("revocation or invalid correlation clears receipts (%s)", async code => {
  permitActions();
  reads.mockResolvedValueOnce(recovery(receipt)).mockResolvedValueOnce(typeof code === "number"
    ? new Response(null, { status: code }) : Response.json({ ...receipt, resourceRef: "B".repeat(43), status: "SUCCEEDED" }));
  await timedVisit("/rds");
  expect(screen.getByText(requestId)).toBeTruthy();
  if (code === "inventory") {
    resource.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => click("Refresh"));
  }
  await advance(5000);
  expect(screen.queryByText(requestId)).toBeNull();
  expect(screen.queryByText(/Completion verified/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop" })?.hasAttribute("disabled") ?? true).toBe(true);
});

test("a lost response recovers a matching reservation without a second POST", async () => {
  permitActions();
  resource.mockResolvedValueOnce(inventory(db)).mockRejectedValueOnce(Error("lost"));
  reads.mockResolvedValueOnce(recovery()).mockResolvedValueOnce(recovery(receipt));
  await timedVisit("/rds");
  click("Stop");
  await act(async () => click("Confirm stop"));
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  await advance(5000);
  expect(screen.getByText(requestId)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
  expect(resource.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

test("an old poll cannot publish a receipt after identity replacement", async () => {
  permitActions();
  const late = deferred();
  reads.mockResolvedValueOnce(recovery(receipt)).mockReturnValueOnce(late.promise);
  await timedVisit("/rds");
  await advance(5000);
  const signal = reads.mock.calls[1][1]?.signal;
  const replacement = testUser();
  replacement.profile.sub = "next-user";
  await act(async () => manager.events.load(replacement));
  expect(signal?.aborted).toBe(true);
  await act(async () => late.resolve(Response.json({ ...receipt, status: "SUCCEEDED" })));
  expect(screen.queryByText(requestId)).toBeNull();
  expect(button("Stop")).toHaveProperty("disabled", false);
});

test.each(["hidden", "offline"])("%s cancels an active poll and resumes only reads", async mode => {
  permitActions();
  const pending = deferred();
  reads.mockResolvedValueOnce(recovery(receipt)).mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ ...receipt, status: "FAILED" }));
  await timedVisit("/rds");
  await advance(5000);
  const signal = reads.mock.calls[1][1]?.signal;
  async function pause(value: boolean) {
    if (mode === "hidden") return visibility(value);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(!value);
    await act(async () => { window.dispatchEvent(new Event(value ? "offline" : "online")); });
  }
  await pause(true);
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(Response.json({ ...receipt, status: "SUCCEEDED" })));
  await advance(15000);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Completion verified/)).toBeNull();
  await pause(false);
  await advance(10000);
  expect(reads).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/operation failed/)).toBeTruthy();
  expect(resource.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
});

test("recovered UNKNOWN stays restricted without polling or releasing on idle inventory", async () => {
  permitActions();
  reads.mockResolvedValueOnce(recovery({ ...receipt, status: "UNKNOWN" }));
  await timedVisit("/rds");
  await advance(61000);
  expect(reads).toHaveBeenCalledOnce();
  expect(screen.getByText(/Do not retry/)).toBeTruthy();
  expect(button("Stop")).toHaveProperty("disabled", true);
});

test("a busy card reveals no receipt from another actor", async () => {
  permitActions();
  resource.mockResolvedValueOnce(inventory({ ...db, lifecycle: { enabled: false, busy: true, allowedActions: [] } }));
  await timedVisit("/rds");
  expect(screen.getByText(/Resource busy/)).toBeTruthy();
  expect(screen.queryByText(/Request ID/)).toBeNull();
  expect(button("Stop")).toHaveProperty("disabled", true);
  expect(reads).toHaveBeenCalledOnce();
});

test("capability expiry dismisses confirmation before the next inventory refresh", async () => {
  permitActions();
  resource.mockResolvedValueOnce(Response.json({
    resources: [{ ...db, resourceRef: receipt.resourceRef, lifecycle: decision("stop") }],
    count: 1, fetchedAt: new Date(Date.now() - 55000).toISOString(),
  }));
  await timedVisit("/rds");
  click("Stop");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await advance(5100);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Stop")).toHaveProperty("disabled", true);
  expect(resource).toHaveBeenCalledOnce();
});
