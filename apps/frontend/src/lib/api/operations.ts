import { actions, statuses, type Action, type Outcome } from "./lifecycle";
import { validRef, type Service } from "./resources";

export type Receipt = {
  requestId: string;
  service: Service;
  resourceRef: string;
  action: Action;
  status: NonNullable<Outcome["status"]>;
  updatedAt: string;
};
type Recovery = { operations: Receipt[]; truncated: boolean };
type Result<T> = { kind: "ok"; value: T } | { kind: "expired" | "denied" | "missing" | "unavailable" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function terminal(status: Outcome["status"]) {
  return status === "SUCCEEDED" || status === "FAILED";
}

function fields(value: unknown, count: number) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== count) {
    throw new Error();
  }
  return value as Record<string, unknown>;
}

function receipt(value: unknown): Receipt {
  const row = fields(value, 6);
  const { requestId, resourceType, resourceRef, updatedAt } = row;
  const status = statuses.find(s => s === row.status);
  if ((resourceType !== "EC2" && resourceType !== "RDS") || !validRef(resourceRef) ||
      typeof requestId !== "string" || !uuid.test(requestId) || !status ||
      typeof updatedAt !== "string" || new Date(updatedAt).toISOString() !== updatedAt) throw new Error();
  const action = actions.find(a => resourceType + "_" + a.toUpperCase() === row.action);
  if (!action) throw new Error();
  return { service: resourceType === "EC2" ? "ec2" : "rds", resourceRef,
    requestId: requestId.toLowerCase(), updatedAt, action, status };
}

async function read<T>(path: string, token: string, session: AbortSignal,
  parse: (body: unknown) => T): Promise<Result<T>> {
  if (!token || session.aborted) return { kind: "expired" };
  try {
    const signal = AbortSignal.any([session, AbortSignal.timeout(12_000)]);
    const response = await fetch("/api/v1/operations/" + path, {
      method: "GET", headers: { Authorization: "Bearer " + token },
      mode: "same-origin", cache: "no-store", redirect: "error", signal,
    });
    signal.throwIfAborted();
    if (response.status === 401) return { kind: "expired" };
    if (response.status === 403) return { kind: "denied" };
    if (response.status === 404) return { kind: "missing" };
    if (response.status !== 200) return { kind: "unavailable" };
    const value = parse(await response.json());
    signal.throwIfAborted();
    return { kind: "ok", value };
  } catch {
    return { kind: "unavailable" };
  }
}

export async function fetchOperation(id: string, token: string, signal: AbortSignal): Promise<Result<Receipt>> {
  if (!uuid.test(id)) return { kind: "unavailable" };
  return read(id, token, signal, body => {
    const result = receipt(body);
    if (result.requestId !== id.toLowerCase()) throw new Error();
    return result;
  });
}

export function fetchUnresolved(token: string, signal: AbortSignal): Promise<Result<Recovery>> {
  return read("unresolved", token, signal, body => {
    const { operations, truncated } = fields(body, 2);
    if (typeof truncated !== "boolean" || !Array.isArray(operations) || operations.length > 50) throw new Error();
    const rows = operations.map(receipt);
    if (rows.some(row => terminal(row.status)) ||
        new Set(rows.map(row => row.requestId)).size !== rows.length ||
        new Set(rows.map(row => row.service + "/" + row.resourceRef)).size !== rows.length) throw new Error();
    return { operations: rows, truncated };
  });
}
