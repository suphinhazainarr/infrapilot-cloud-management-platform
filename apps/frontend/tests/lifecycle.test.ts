import { expect, test, vi } from "vitest";
import { submitLifecycle, type Target } from "@/lib/api/lifecycle";

const ec2 = { service: "ec2", id: "i-0123456789abcdef0" } as const;
const rds = { service: "rds", id: "dev-postgres" } as const;
const requestId = "42eefa1c-1a9d-40c9-b583-e74dffbf6bf4";
const receipt = { requestId, instanceId: ec2.id, action: "EC2_START", status: "ACCEPTED" };
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function start() {
  return submitLifecycle(ec2, "start", "access", new AbortController().signal);
}

for (const target of [ec2, rds]) {
  if (target.service === "ec2") test("EC2 rejects reboot before generating a key", async () => {
    const generate = vi.spyOn(crypto, "randomUUID");
    expect(await submitLifecycle(target, "reboot", "access", new AbortController().signal)).toEqual({ problem: "invalid" });
    expect(generate).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  const supported = target.service === "ec2" ? ["start", "stop"] as const : ["start", "stop", "reboot"] as const;
  test.each(supported)(target.service + " %s sends one confirmed intent", async action => {
    const { service, id } = target;
    const field = service === "ec2" ? "instanceId" : "dbInstanceIdentifier";
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      requestId, [field]: id, action: (service + "_" + action).toUpperCase(), status: "ACCEPTED",
    }, { status: 202 }));
    const result = await submitLifecycle(target, action, "access", new AbortController().signal);
    expect(result).toEqual({ requestId, status: "ACCEPTED" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/resources/" + service + "/" + id + "/" + action, {
      method: "POST", mode: "same-origin", cache: "no-store", redirect: "error", signal: expect.anything(),
      headers: { Authorization: "Bearer access", "Content-Type": "application/json",
        "Idempotency-Key": expect.stringMatching(uuidV4) },
      body: '{"confirmed":true}',
    });
  });
}

test("separately confirmed intents get distinct keys", async () => {
  const generate = vi.spyOn(crypto, "randomUUID");
  vi.mocked(fetch).mockImplementation(async () => Response.json({ ...receipt, status: "FAILED" }));
  await start();
  await start();
  const keys = vi.mocked(fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(generate).toHaveBeenCalledTimes(2);
  expect(keys).toEqual(generate.mock.results.map(result => result.value));
  expect(new Set(keys).size).toBe(2);
});

test("invalid resource identifiers never reach fetch", async () => {
  const invalid: Target[] = [
    { service: "ec2", id: "i-12345678/stop" }, { service: "ec2", id: "i-0123456" },
    { service: "rds", id: "x?query" }, { service: "rds", id: "db--name" },
    { service: "rds", id: "name-" }, { service: "rds", id: "a".repeat(64) },
  ];
  for (const target of invalid) {
    expect(await submitLifecycle(target, "stop", "access", new AbortController().signal)).toEqual({ problem: "invalid" });
  }
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["REQUESTED", "IN_PROGRESS", "ACCEPTED", "SUCCEEDED", "FAILED", "UNKNOWN"])(
  "200 preserves stored status %s and drops private fields", async status => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...receipt, status, internal: "private" }));
    expect(await start()).toEqual({ status, requestId });
    expect(fetch).toHaveBeenCalledOnce();
  },
);

test.each([
  [400, "Invalid request", "invalid"],
  [400, "Bad request", "invalid"],
  [413, "Request body too large", "invalid"],
  [415, "Unsupported media type", "invalid"],
  [403, "Forbidden", "forbidden"],
  [404, "Resource unavailable", "unassigned"],
  [409, "Instance ineligible", "ineligible"],
  [409, "Idempotency conflict", "conflict"],
  [409, "Operation conflict", "busy"],
  [500, "Internal server error", "unavailable"],
  [503, "Lifecycle disabled", "disabled"],
  [503, "Authentication unavailable", "unavailable"],
  [503, "Application access unavailable", "unavailable"],
  [503, "Operation unavailable", "unavailable"],
] as const)("maps %i %s without exposing raw details", async (status, error, problem) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error, detail: "private" }, { status }));
  expect(await start()).toEqual({ problem });
  expect(fetch).toHaveBeenCalledOnce();
});

test("a lost audit write retains only the safe correlation ID and uncertainty", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({
    error: "Outcome uncertain. Do not retry.", requestId,
  }, { status: 503 }));
  expect(await start()).toEqual({ requestId, problem: "uncertain" });
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([
  [202, { ...receipt, status: "SUCCEEDED" }],
  [202, { ...receipt, requestId: "private" }],
  [202, { ...receipt, action: "EC2_STOP" }],
  [202, { ...receipt, dbInstanceIdentifier: rds.id }],
  [200, { ...receipt, status: "COMPLETED" }],
  [200, { ...receipt, error: "failure" }],
  [409, { ...receipt, error: "Operation rejected" }],
  [503, { error: "private provider details" }],
  [503, { error: "Outcome uncertain. Do not retry." }],
  [200, null],
] as const)("does not trust inconsistent receipt %#", async (status, data) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(data, { status }));
  expect(await start()).toEqual({ problem: "malformed" });
  expect(fetch).toHaveBeenCalledOnce();
});

test("a deadline during body consumption discards a late success without retry", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const response = Response.json(receipt, { status: 202 });
  vi.spyOn(response, "json").mockImplementation(async () => {
    deadline.abort(new DOMException("Timed out", "TimeoutError"));
    return receipt;
  });
  vi.mocked(fetch).mockResolvedValueOnce(response);
  expect(await start()).toEqual({ problem: "interrupted" });
  expect(timeout).toHaveBeenCalledWith(210_000);
  expect(fetch).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
});
