import { expect, test, vi } from "vitest";
import { fetchOperation, fetchUnresolved } from "@/lib/api/operations";

const requestId = "42eefa1c-1a9d-40c9-b583-e74dffbf6bf4";
const row = { requestId, resourceType: "EC2", action: "EC2_START", status: "REQUESTED",
  resourceRef: "A".repeat(43), updatedAt: "2026-12-26T12:01:02.000Z" };
const signal = new AbortController().signal;

test("both authenticated reads use same-origin requests without redirect or cache", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ operations: [row], truncated: false }))
    .mockResolvedValueOnce(Response.json(row));
  const list = await fetchUnresolved("access", signal);
  const single = await fetchOperation(requestId, "access", signal);
  expect(list.kind).toBe("ok");
  expect(single.kind).toBe("ok");
  for (const path of ["unresolved", requestId]) {
    expect(fetch).toHaveBeenCalledWith("/api/v1/operations/" + path, expect.objectContaining({
      method: "GET", mode: "same-origin", redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer access" },
    }));
  }
});

test("never sends an invalid path or an unauthenticated read", async () => {
  await fetchOperation(requestId + "?x", "access", signal);
  await fetchUnresolved("", signal);
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  { status: "DONE" }, { resourceType: "RDS" }, { resourceType: "OTHER" },
  { action: "EC2_DELETE" }, { updatedAt: "2026-02-30T00:00:00.000Z" },
  { requestId: crypto.randomUUID() }, { resourceRef: "x" }, { resourceRef: "/".repeat(43) },
  { actor: "private" },
])("invalid or unrelated receipt is unavailable %j", async override => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...row, ...override }));
  expect(await fetchOperation(requestId, "access", signal)).toEqual({ kind: "unavailable" });
});

test.each([
  { operations: [row], truncated: 0 }, { operations: [row, row], truncated: false },
  { operations: [{ ...row, status: "SUCCEEDED" }], truncated: false },
  { operations: [row, { ...row, requestId: crypto.randomUUID() }], truncated: false },
  { operations: [row, { ...row, resourceRef: "B".repeat(43) }], truncated: false },
  { operations: [row, null], truncated: false }, { operations: [], truncated: false, private: true },
])("rejects ambiguous or partial recovery %#", async body => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(body));
  expect(await fetchUnresolved("access", signal)).toEqual({ kind: "unavailable" });
});
