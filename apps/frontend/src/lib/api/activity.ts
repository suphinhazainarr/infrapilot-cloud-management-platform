import { actions, statuses, type Action } from "./lifecycle";

export type ActivityStatus = typeof statuses[number];
export type Activity = {
  requestId: string;
  resourceName: string;
  resourceType: "EC2" | "RDS";
  action: Action;
  status: ActivityStatus;
  actor: "You" | "Another user";
  actorRoles: string[];
  environment: "Development";
  region: "us-west-2";
  previousState: string | null;
  observedState: string | null;
  requestedAt: string;
  acceptedAt: string | null;
  completedAt: string | null;
  errorCategory: "OPERATION_FAILED" | "OUTCOME_UNCERTAIN" | null;
};

export type ActivityQuery = {
  resourceType?: Activity["resourceType"];
  action?: Action;
  status?: ActivityStatus;
  search?: string;
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
};

export type ActivityResult =
  | { kind: "ok"; items: Activity[]; nextCursor: string | null }
  | { kind: "expired" | "denied" | "unavailable" | "invalid" | "network" | "timeout" | "filters" };

const states = new Set(["pending", "running", "stopping", "stopped", "shutting-down", "terminated",
  "available", "starting", "rebooting", "modifying", "backing-up", "failed", "creating", "maintenance"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fields(value: unknown, count: number) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== count) throw Error();
  return value as Record<string, unknown>;
}

function date(value: unknown): value is string {
  return typeof value === "string" && new Date(value).toISOString() === value;
}

function state(value: unknown) {
  if (value === null || (typeof value === "string" && states.has(value))) return value;
  throw Error();
}

function parseItem(value: unknown): Activity {
  const row = fields(value, 15);
  const { requestId, resourceType, resourceName, actor, actorRoles, environment, region,
    requestedAt, acceptedAt, completedAt } = row;
  const status = statuses.find(s => s === row.status);
  const action = actions.find(a => row.action === resourceType + "_" + a.toUpperCase());
  const errorCategory = status === "UNKNOWN" ? "OUTCOME_UNCERTAIN" : status === "FAILED" ? "OPERATION_FAILED" : null;
  if (!status || !action || (resourceType !== "EC2" && resourceType !== "RDS") ||
      typeof requestId !== "string" || !uuid.test(requestId) || typeof resourceName !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(resourceName) || row.errorCategory !== errorCategory ||
      (actor !== "You" && actor !== "Another user") || !Array.isArray(actorRoles) || !actorRoles.length ||
      actorRoles.length > 3 || new Set(actorRoles).size !== actorRoles.length ||
      !actorRoles.every(role => ["ADMIN", "OPERATOR", "VIEWER"].includes(role)) ||
      region !== "us-west-2" || environment !== "Development" || !date(requestedAt) ||
      (acceptedAt !== null && (!date(acceptedAt) || acceptedAt < requestedAt)) ||
      (completedAt !== null && (!date(completedAt) || completedAt < (acceptedAt ?? requestedAt))) ||
      ((status === "SUCCEEDED" || status === "FAILED") !== (completedAt !== null)) ||
      (status === "ACCEPTED" && !acceptedAt) ||
      ((status === "REQUESTED" || status === "IN_PROGRESS") && acceptedAt)) throw Error();
  return { requestId, resourceName, resourceType, action, status, actor, actorRoles, environment, region,
    previousState: state(row.previousState), observedState: state(row.observedState),
    requestedAt, acceptedAt, completedAt, errorCategory };
}

export async function fetchActivity(query: ActivityQuery, token: string, scope: AbortSignal): Promise<ActivityResult> {
  if (!token || scope.aborted) return { kind: "expired" };
  const limit = query.limit ?? 20;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...query, limit })) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const timeout = AbortSignal.timeout(12_000);
  const signal = AbortSignal.any([scope, timeout]);
  let response: Response;
  try {
    response = await fetch("/api/v1/activity?" + params, {
      method: "GET", headers: { Authorization: "Bearer " + token },
      mode: "same-origin", cache: "no-store", redirect: "error", signal,
    });
    signal.throwIfAborted();
  } catch {
    return { kind: timeout.aborted ? "timeout" : "network" };
  }
  if (response.status === 401) return { kind: "expired" };
  if (response.status === 403) return { kind: "denied" };
  if (response.status === 400) return { kind: "filters" };
  if (response.status !== 200) return { kind: "unavailable" };
  try {
    const { items, nextCursor } = fields(await response.json(), 2);
    signal.throwIfAborted();
    if (!Array.isArray(items) || items.length > limit ||
        (nextCursor !== null && (typeof nextCursor !== "string" || !/^[\w-]{82}$/.test(nextCursor) ||
          nextCursor === query.cursor || items.length !== limit))) throw Error();
    const rows = items.map(parseItem);
    if (new Set(rows.map(row => row.requestId)).size !== rows.length) throw Error();
    return { kind: "ok", items: rows, nextCursor };
  } catch {
    return { kind: timeout.aborted ? "timeout" : "invalid" };
  }
}
