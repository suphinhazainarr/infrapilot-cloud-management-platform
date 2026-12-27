import type { Action } from "./lifecycle";
import { ec2RebootApproved } from "../lifecycleAvailability";

export type Service = "ec2" | "rds";

export function validRef(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}

function text(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error();
  return value;
}

function optional(value: unknown) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  return text(value);
}

function timestamp(value: unknown) {
  const iso = text(value);
  if (new Date(iso).toISOString() !== iso) throw new Error();
  return iso;
}

function flag(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "boolean") throw new Error();
  return value;
}

type Capability = { enabled: boolean; busy: boolean | null; allowedActions: Action[] };

function capability(service: Service, value: unknown): Capability | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) return null;
  const { enabled, busy, allowedActions } = record(value);
  if (typeof enabled !== "boolean" || (busy !== null && typeof busy !== "boolean") ||
      !Array.isArray(allowedActions) || new Set(allowedActions).size !== allowedActions.length ||
      (allowedActions.includes("start") && allowedActions.length !== 1) ||
      !allowedActions.every(action => action === "start" || action === "stop" ||
        (ec2RebootApproved() && service === "ec2" && action === "reboot"))) return null;
  return { enabled, busy, allowedActions };
}

function parseResource(service: Service, value: unknown, expiresAt: number) {
  const row = record(value);
  const common = {
    resourceRef: validRef(row.resourceRef) ? row.resourceRef : null,
    lifecycle: expiresAt > Date.now() ? capability(service, row.lifecycle) : null,
    expiresAt,
    region: text(row.region), environment: text(row.environment), availabilityZone: optional(row.availabilityZone),
  };
  if (service === "ec2") {
    return {
      ...common, instanceId: text(row.instanceId), name: optional(row.name),
      instanceType: optional(row.instanceType), state: optional(row.state),
      privateIpAddress: optional(row.privateIpAddress),
      launchTime: row.launchTime == null ? null : timestamp(row.launchTime),
    };
  }
  const storage = row.allocatedStorageGiB ?? null;
  if (storage !== null && (typeof storage !== "number" || !Number.isSafeInteger(storage) || storage < 0)) {
    throw new Error();
  }
  return {
    ...common, dbInstanceIdentifier: text(row.dbInstanceIdentifier), engine: text(row.engine),
    engineVersion: optional(row.engineVersion), dbInstanceClass: optional(row.dbInstanceClass),
    status: optional(row.status), allocatedStorageGiB: storage,
    multiAz: flag(row.multiAz), publiclyAccessible: flag(row.publiclyAccessible),
    instanceCreateTime: row.instanceCreateTime == null ? null : timestamp(row.instanceCreateTime),
  };
}

export type Resource = ReturnType<typeof parseResource>;
export type InventoryResult =
  | { status: "success"; resources: Resource[]; fetchedAt: string | null }
  | { status: "expired" | "denied" | "unavailable" | "network" | "failed" };

export async function fetchResources(service: Service, token: string, signal: AbortSignal): Promise<InventoryResult> {
  if (!token) return { status: "expired" };
  // Allow for token verification, two database reads and the 30-second discovery deadline.
  const request = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  let response: Response;
  try {
    response = await fetch("/api/v1/resources/" + service, {
      method: "GET", headers: { Authorization: "Bearer " + token },
      mode: "same-origin", cache: "no-store", redirect: "error", signal: request,
    });
  } catch {
    return { status: "network" };
  }
  try {
    if (response.status === 401) return { status: "expired" };
    if (response.status === 403) return { status: "denied" };
    if (response.status === 503) return { status: "unavailable" };
    if (response.status !== 200) return { status: "failed" };
    const body = record(await response.json());
    request.throwIfAborted();
    if (!Array.isArray(body.resources) || body.count !== body.resources.length) throw new Error();
    const fetchedAt = body.fetchedAt === null && !body.count ? null : timestamp(body.fetchedAt);
    // Discovery timestamps precede capability inspection. Allow one request deadline
    // for processing and clock skew. Older snapshots remain useful for display.
    const observed = fetchedAt ? Date.parse(fetchedAt) : 0;
    const expiresAt = observed > Date.now() + 60_000 ? 0 : Math.min(observed, Date.now()) + 60_000;
    const resources = body.resources.map(row => parseResource(service, row, expiresAt));
    const ids = resources.map(row => "instanceId" in row ? row.instanceId : row.dbInstanceIdentifier);
    const refs = resources.map(row => row.resourceRef).filter(validRef);
    if (new Set(ids).size !== ids.length || new Set(refs).size !== refs.length) throw new Error();
    return { status: "success", resources, fetchedAt };
  } catch {
    return { status: "failed" };
  }
}
