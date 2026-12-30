import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { ActivityPage } from "@/pages/ActivityPage";
import { RecentActivity } from "@/components/RecentActivity";
import { fetchActivity } from "@/lib/api/activity";
import { statuses } from "@/lib/api/lifecycle";
import { boundary } from "@/hooks/useActivity";

const auth = vi.hoisted(() => ({
  user: { access_token: "first-token", expired: false, profile: { sub: "one" } },
  session: { status: "authenticated", expire: vi.fn(), signOut: vi.fn() },
}));
vi.mock("react-oidc-context", () => ({ useAuth: () => auth }));
vi.mock("@/auth/useAuthSession", () => ({ useAuthSession: () => auth.session }));

beforeEach(() => {
  auth.user = { access_token: "first-token", expired: false, profile: { sub: "one" } };
  auth.session.status = "authenticated";
  auth.session.expire.mockClear();
});

const grants = ["activity:readall", "ec2:read", "rds:read"];
function view(permissions = grants) {
  return <MemoryRouter>
    <Routes>
      <Route element={<Outlet context={permissions} />}>
        <Route index element={<ActivityPage />} />
      </Route>
    </Routes>
  </MemoryRouter>;
}
const row = {
  requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", resourceType: "EC2", resourceName: "EC2 abc123",
  action: "EC2_STOP", status: "SUCCEEDED", environment: "Development", region: "us-west-2",
  actor: "You", actorRoles: ["OPERATOR"], previousState: "running", observedState: "stopped",
  requestedAt: "2026-12-27T10:00:00.000Z", acceptedAt: "2026-12-27T10:00:03.000Z",
  completedAt: "2026-12-27T10:01:00.000Z", errorCategory: null,
};
function response(items: unknown[] = [row], nextCursor: string | null = null) {
  return Response.json({ items, nextCursor });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const path = () => String(vi.mocked(fetch).mock.calls.at(-1)?.[0]);
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("loads protected activity and opens the operation timeline without persisting data", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response());
  render(view());
  expect(screen.getByText(/Loading activity/)).toBeTruthy();
  await screen.findByText(row.resourceName);
  expect(fetch).toHaveBeenCalledWith("/api/v1/activity?limit=20", expect.objectContaining({
    method: "GET", headers: { Authorization: "Bearer first-token" }, cache: "no-store", mode: "same-origin", redirect: "error",
  }));
  fireEvent.click(button(/Details for/));
  const dialog = within(screen.getByRole("dialog"));
  for (const text of [row.requestId, "OPERATOR", "You", "running", "stopped", "Development", "us-west-2",
    new Date(row.acceptedAt).toLocaleString()]) expect(dialog.getByText(text)).toBeTruthy();
  expect(dialog.getByText(/Timeline/).textContent).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  fireEvent.click(button("Close details"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

test.each(statuses)("renders %s and its safe details", async status => {
  const completedAt = ["FAILED","SUCCEEDED"].includes(status) ? row.completedAt : null;
  const acceptedAt = ["REQUESTED","IN_PROGRESS"].includes(status) ? null : row.acceptedAt;
  const errorCategory = status === "FAILED" ? "OPERATION_FAILED" : status === "UNKNOWN" ? "OUTCOME_UNCERTAIN" : null;
  vi.mocked(fetch).mockResolvedValueOnce(response([{ ...row, status, acceptedAt, completedAt, errorCategory,
    resourceType: "RDS", action: "RDS_START", resourceName: "RDS abc123", actor: "Another user" }]));
  render(view());
  await screen.findByText("Another user");
  fireEvent.click(button(/Details for RDS/));
  const dialog = screen.getByRole("dialog");
  if (errorCategory) expect(dialog.textContent).toContain(errorCategory);
  if (!completedAt) expect(dialog.textContent).toContain("Not recorded");
  if (status === "UNKNOWN") expect(dialog.textContent).toContain("outcome is uncertain");
  if (status === "ACCEPTED") expect(dialog.textContent).toContain("still unverified");
});

test("debounces search, sends server filters and distinguishes empty results", async () => {
  vi.mocked(fetch).mockImplementation(async () => response([]));
  render(view(["activity:readown", "ec2:read"]));
  await screen.findByText("No activity yet");
  change("Search activity", "EC");
  change("Search activity", "EC2 abc");
  expect(fetch).toHaveBeenCalledTimes(1);
  await screen.findByText("No matching operations");
  expect(fetch).toHaveBeenCalledTimes(2);
  change("Resource type", "EC2");
  change("Action", "stop");
  change("Status", "SUCCEEDED");
  change("From", "2026-03-08");
  change("Through", "2026-03-08");
  await screen.findByText("No matching operations");
  const params = new URL(path(), location.origin).searchParams;
  expect(Object.fromEntries(params)).toEqual({ resourceType: "EC2", action: "stop", status: "SUCCEEDED",
    search: "EC2 abc", from: new Date(2026,2,8).toISOString(), to: new Date(2026,2,9).toISOString(), limit: "20" });
  change("Through", "2026-03-07");
  expect(screen.getByRole("alert").textContent).toMatch(/end date/);
  fireEvent.click(button("Clear filters"));
  await screen.findByText("No activity yet");
  expect(path()).toBe("/api/v1/activity?limit=20");
});

test("date boundaries advance the local calendar through year end", () => {
  expect(boundary("2026-12-31", true)).toBe(new Date(2027,0,1).toISOString());
  expect(boundary("2026-12-31")).toBe(new Date(2026,11,31).toISOString());
});

test("cursor navigation replaces pages and refresh and filter changes restart at page one", async () => {
  const cursor = "A".repeat(82);
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...row, requestId: crypto.randomUUID(), resourceName: "Item " + i }));
  vi.mocked(fetch).mockImplementation(async url => String(url).includes("cursor=") ? response() : response(rows, cursor));
  render(view());
  await screen.findByText("Page 1");
  fireEvent.click(button("Next"));
  await screen.findByText("Page 2");
  expect(path()).toContain("cursor=" + cursor);
  expect(screen.queryByText("Item 0")).toBeNull();
  fireEvent.click(button("Previous"));
  await screen.findByText("Page 1");
  fireEvent.click(button("Next"));
  await screen.findByText("Page 2");
  change("Action", "stop");
  await screen.findByText("Page 1");
  expect(path()).not.toContain("cursor");
  fireEvent.click(button("Next"));
  await screen.findByText("Page 2");
  fireEvent.click(button("Refresh"));
  await screen.findByText("Page 1");
  expect(path()).toBe("/api/v1/activity?action=stop&limit=20");
  expect(screen.getByText(/Last refreshed/)).toBeTruthy();
});

test.each([401,403,503])("clears history on HTTP %i", async status => {
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(new Response("private", { status }));
  render(view());
  await screen.findByText(row.resourceName);
  fireEvent.click(button("Refresh"));
  if (status === 401) await waitFor(() => expect(auth.session.expire).toHaveBeenCalledOnce());
  else await screen.findByText(status === 403 ? "Access denied" : /temporarily unavailable/);
  expect(document.body.textContent).not.toContain(row.resourceName);
  expect(document.body.textContent).not.toContain("private");
});

test("network failure permits a manual retry", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(Error("private")).mockResolvedValueOnce(response());
  render(view());
  await screen.findByText(/Check your connection/);
  fireEvent.click(button("Try again"));
  await screen.findByText(row.resourceName);
});

test("rejects malformed activity, duplicate requests, unsafe values and inconsistent statuses", async () => {
  for (const result of [
    response([row,row]), response([{ ...row, errorMessage: "private" }]), response([{ ...row, status: "ACCEPTED" }]),
    response([{ ...row, actor: "private" }]), response([{ ...row, action: "RDS_STOP" }]),
    response([{ ...row, requestedAt: "bad" }]), response([row], "bad"), new Response("private"),
  ]) {
    vi.mocked(fetch).mockResolvedValueOnce(result);
    expect(await fetchActivity({}, "test", new AbortController().signal)).toEqual({ kind: "invalid" });
  }
});

test("cancels a stale request and ignores its late unauthorized response", async () => {
  let resolve!: (value: Response) => void;
  const first = new Promise<Response>(done => { resolve = done; });
  vi.mocked(fetch).mockReturnValueOnce(first).mockResolvedValueOnce(response());
  render(view());
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
  change("Action", "stop");
  expect(signal?.aborted).toBe(true);
  await screen.findByText(row.resourceName);
  await act(async () => resolve(new Response(null, { status: 401 })));
  expect(auth.session.expire).not.toHaveBeenCalled();
  expect(screen.getByText(row.resourceName)).toBeTruthy();
});

test("identity switch and permission revocation unmount private details", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(response([{ ...row, resourceName: "New" }]));
  const app = render(view());
  await screen.findByText(row.resourceName);
  fireEvent.click(button(/Details for/));
  auth.user = { access_token: "second-token", profile: { sub: "two" }, expired: false };
  app.rerender(view());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(row.resourceName)).toBeNull();
  await screen.findByText("New");
  app.rerender(view(["ec2:read"]));
  expect(screen.getByText("Access denied")).toBeTruthy();
  expect(screen.queryByText("New")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("an expired session clears private data immediately", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response());
  const app = render(view());
  await screen.findByText(row.resourceName);
  auth.session.status = "expired";
  app.rerender(view());
  expect(screen.queryByText(row.resourceName)).toBeNull();
});

test("changing page size requests a fresh bounded page", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(response([
    row, { ...row, requestId: crypto.randomUUID(), resourceName: "Second" },
  ], "B".repeat(82)));
  render(view());
  await screen.findByText(row.resourceName);
  change("Rows per page", "2");
  await screen.findByText("Second");
  expect(path()).toBe("/api/v1/activity?limit=2");
  expect(button("Next").hasAttribute("disabled")).toBe(false);
});

test("hidden history is cleared and access is rechecked on return", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(new Response(null, { status: 403 }));
  render(view());
  await screen.findByText(row.resourceName);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByText(row.resourceName)).toBeNull();
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText("Access denied");
  expect(screen.queryByText(row.resourceName)).toBeNull();
});

test("the API deadline rejects late results", async () => {
  const timer = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  vi.mocked(fetch).mockImplementationOnce(async () => {
    timer.abort();
    return response();
  });
  expect(await fetchActivity({}, "test", new AbortController().signal)).toEqual({ kind: "timeout" });
});

function recent(permissions = grants) {
  return <MemoryRouter>
    <Routes>
      <Route element={<Outlet context={permissions} />}>
        <Route index element={<RecentActivity />} />
        <Route path="/activity" element={<ActivityPage />} />
      </Route>
    </Routes>
  </MemoryRouter>;
}

test.each(["EC2", "RDS"])("%s reboot appears in Overview, Activity Logs and details", async resourceType => {
  const item = { ...row, resourceType, resourceName: resourceType + " demo", action: resourceType + "_REBOOT",
    status: "ACCEPTED", completedAt: null, previousState: resourceType === "EC2" ? "running" : "available",
    observedState: resourceType === "RDS" ? "rebooting" : null };
  vi.mocked(fetch).mockImplementation(async () => response([item]));
  render(recent(["ec2:read", "rds:read", "activity:readall"]));
  expect(await screen.findByText("reboot " + resourceType)).toBeTruthy();
  expect(screen.getByText("AWS accepted").title).toContain("still unverified");
  fireEvent.click(screen.getByRole("link", { name: "View all activity" }));
  fireEvent.click(await screen.findByRole("button", { name: "Details for " + item.resourceName + " reboot" }));
  const details = screen.getByRole("dialog");
  expect(details.textContent).toContain("reboot");
  expect(details.textContent).toContain("still unverified");
  expect(details.textContent).toContain(row.requestId);
});

test("recent activity preserves the first five in server order and links to the full history", async () => {
  const five = Array.from({ length: 5 }, (_, i) => ({
    ...row, requestId: crypto.randomUUID(), resourceName: "Resource " + (5 - i),
  }));
  vi.mocked(fetch).mockResolvedValueOnce(response(five, "A".repeat(82))).mockResolvedValueOnce(response());
  render(recent());
  expect(screen.getByText(/Loading activity/)).toBeTruthy();
  const entries = await screen.findAllByRole("listitem");
  expect(entries).toHaveLength(5);
  entries.forEach((entry, index) => {
    expect(entry.textContent).toContain(five[index].resourceName);
    expect(entry.querySelector("time")?.dateTime).toBe(row.requestedAt);
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(path()).toBe("/api/v1/activity?limit=5");
  fireEvent.click(screen.getByRole("link", { name: "View all activity" }));
  await screen.findByRole("heading", { name: "Activity Logs" });
  await screen.findByText(row.resourceName);
  expect(path()).toBe("/api/v1/activity?limit=20");
});

test.each([
  ["REQUESTED", "Requested"], ["IN_PROGRESS", "In progress"], ["ACCEPTED", "AWS accepted"],
  ["SUCCEEDED", "Succeeded"], ["FAILED", "Failed"], ["UNKNOWN", "Unknown"],
])("recent RDS activity distinguishes %s", async (status, label) => {
  vi.mocked(fetch).mockResolvedValueOnce(response([{
    ...row, status, resourceName: "RDS abc123", resourceType: "RDS", action: "RDS_START",
    completedAt: ["SUCCEEDED", "FAILED"].includes(status) ? row.completedAt : null,
    acceptedAt: ["REQUESTED", "IN_PROGRESS"].includes(status) ? null : row.acceptedAt,
    errorCategory: status === "FAILED" ? "OPERATION_FAILED" : status === "UNKNOWN" ? "OUTCOME_UNCERTAIN" : null,
  }]));
  render(recent(["rds:read", "activity:readown"]));
  const badge = await screen.findByText(label, { selector: '[data-slot="badge"]' });
  expect(screen.getByText("RDS abc123")).toBeTruthy();
  expect(screen.getByText(/start RDS/i)).toBeTruthy();
  if (status === "ACCEPTED") expect(badge.title).toContain("still unverified");
  if (status === "UNKNOWN") expect(badge.title).toContain("uncertain");
});

test("recent history rejects oversized results, supports retry, empty and manual refresh", async () => {
  const oversized = Array.from({ length: 6 }, () => ({ ...row, requestId: crypto.randomUUID() }));
  vi.mocked(fetch).mockResolvedValueOnce(response(oversized)).mockResolvedValueOnce(response([]))
    .mockResolvedValueOnce(response());
  render(recent());
  await screen.findByRole("alert");
  expect(screen.queryByRole("listitem")).toBeNull();
  fireEvent.click(button("Try again"));
  await screen.findByText("No activity yet.");
  fireEvent.click(button("Refresh recent activity"));
  await screen.findByText(row.resourceName);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("recent history requires both grants and clears on permission loss and forbidden refresh", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(response())
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const app = render(recent(["ec2:read"]));
  app.rerender(recent(["activity:readall"]));
  expect(fetch).not.toHaveBeenCalled();
  app.rerender(recent());
  await screen.findByText(row.resourceName);
  app.rerender(recent(["ec2:read"]));
  expect(screen.queryByText(row.resourceName)).toBeNull();
  app.rerender(recent());
  await screen.findByText(row.resourceName);
  fireEvent.click(button("Refresh recent activity"));
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  expect(screen.queryByText(row.resourceName)).toBeNull();
});

test("recent history aborts old identity requests and clears on logout", async () => {
  let resolve!: (value: Response) => void;
  const late = new Promise<Response>(done => { resolve = done; });
  vi.mocked(fetch).mockResolvedValueOnce(response()).mockReturnValueOnce(late)
    .mockResolvedValueOnce(response([{ ...row, resourceName: "New identity" }]));
  const app = render(recent());
  await screen.findByText(row.resourceName);
  fireEvent.click(button("Refresh recent activity"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const signal = vi.mocked(fetch).mock.calls[1][1]?.signal;
  auth.user = { access_token: "second", profile: { sub: "two" }, expired: false };
  app.rerender(recent());
  expect(signal?.aborted).toBe(true);
  await screen.findByText("New identity");
  await act(async () => resolve(response()));
  expect(screen.queryByText(row.resourceName)).toBeNull();
  auth.session.status = "signed-out";
  app.rerender(recent());
  expect(screen.queryByText("New identity")).toBeNull();
});

test("recent activity expires a rejected session", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
  render(recent());
  await waitFor(() => expect(auth.session.expire).toHaveBeenCalledOnce());
});
