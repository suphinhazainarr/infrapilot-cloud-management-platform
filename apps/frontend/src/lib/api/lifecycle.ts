import type { Resource, Service } from "./resources";
import { ec2RebootApproved } from "../lifecycleAvailability";

export const actions = ["start", "stop", "reboot"] as const;
export type Action = typeof actions[number];
export const statuses = ["REQUESTED", "IN_PROGRESS", "ACCEPTED", "SUCCEEDED", "FAILED", "UNKNOWN"] as const;
type Status = typeof statuses[number];
export type Target = { service: Service; id: string };
export type Outcome = {
  status?: Status;
  requestId?: string;
  problem?: "expired" | "forbidden" | "unassigned" | "invalid" | "disabled" | "ineligible" |
    "busy" | "conflict" | "unavailable" | "rejected" | "interrupted" | "malformed" | "uncertain";
};

export function targetOf(resource: Resource): Target {
  return "instanceId" in resource
    ? { service: "ec2", id: resource.instanceId }
    : { service: "rds", id: resource.dbInstanceIdentifier };
}

export function validTarget({ service, id }: Target) {
  if (typeof id !== "string") return false;
  if (service === "ec2") return /^i-([0-9a-f]{8}|[0-9a-f]{17})$/.test(id);
  return service === "rds" && /^[a-z][a-z0-9-]{0,62}$/.test(id) && !id.endsWith("-") && !id.includes("--");
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uncertain = "Outcome uncertain. Do not retry.";

function parse(code: number, data: unknown, target: Target, action: Action): Outcome {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { problem: "malformed" };
  const body = data as Record<string, unknown>;
  const requestId = typeof body.requestId === "string" && uuid.test(body.requestId) ? body.requestId : undefined;
  // A valid-looking ID on an unrelated receipt cannot identify this request.
  const malformed: Outcome = { problem: "malformed" };
  if ("requestId" in body && !requestId) return malformed;
  const field = target.service === "ec2" ? "instanceId" : "dbInstanceIdentifier";
  const otherField = target.service === "ec2" ? "dbInstanceIdentifier" : "instanceId";
  if (otherField in body) return malformed;
  if (code === 200 || code === 202 || "status" in body || "action" in body || field in body) {
    const status = statuses.find(value => value === body.status);
    if (!requestId || !status || body[field] !== target.id ||
        body.action !== (target.service + "_" + action).toUpperCase()) return malformed;
    if (code === 503 && status === "UNKNOWN" && body.error === uncertain) return { status, requestId };
    if (code === 409 && status === "FAILED" && body.error === "Operation rejected") {
      return { status, requestId, problem: "rejected" };
    }
    if (!("error" in body) && (code === 200 || (code === 202 && status === "ACCEPTED"))) {
      return { status, requestId };
    }
    return malformed;
  }

  // Never render provider, transport or database text from an error response.
  switch (code + " " + (typeof body.error === "string" ? body.error : "")) {
    case "400 Invalid request":
    case "400 Bad request":
    case "413 Request body too large":
    case "415 Unsupported media type": return { problem: "invalid" };
    case "409 Instance ineligible": return { problem: "ineligible", requestId };
    case "409 Operation conflict": return { problem: "busy", requestId };
    case "409 Idempotency conflict": return { problem: "conflict", requestId };
    case "503 Lifecycle disabled": return { problem: "disabled" };
    case "500 Internal server error":
    case "503 Application access unavailable":
    case "503 Authentication unavailable":
    case "503 Operation unavailable": return { problem: "unavailable", requestId };
    case "503 " + uncertain: return requestId ? { problem: "uncertain", requestId } : malformed;
    default: return malformed;
  }
}

// One call per explicit confirmation. Never replay a POST to check progress.
export async function submitLifecycle(target: Target, action: Action, token: string, session: AbortSignal): Promise<Outcome> {
  if (!token || session.aborted) return { problem: "expired" };
  if (!validTarget(target) || (action !== "start" && action !== "stop" &&
      !(ec2RebootApproved() && target.service === "ec2" && action === "reboot"))) return { problem: "invalid" };
  try {
    // Allow credentials, two inspections, audit transactions and the single dispatch.
    const signal = AbortSignal.any([session, AbortSignal.timeout(210_000)]);
    const key = crypto.randomUUID();
    if (!uuid.test(key)) return { problem: "invalid" };
    const response = await fetch("/api/v1/resources/" + target.service + "/" + target.id + "/" + action, {
      method: "POST", mode: "same-origin", redirect: "error", cache: "no-store", signal,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ confirmed: true }),
    });
    signal.throwIfAborted();
    if (response.status === 401) return { problem: "expired" };
    if (response.status === 403) return { problem: "forbidden" };
    if (response.status === 404) return { problem: "unassigned" };
    const body: unknown = await response.json();
    signal.throwIfAborted();
    return parse(response.status, body, target, action);
  } catch (error) {
    return { problem: error instanceof SyntaxError ? "malformed" : "interrupted" };
  }
}
