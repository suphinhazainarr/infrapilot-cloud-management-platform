import { fetchOperation, fetchUnresolved, terminal, type Receipt } from "./api/operations";
import type { Action, Outcome } from "./api/lifecycle";
import type { Resource, Service } from "./api/resources";

export type Operation = Outcome & { action: Action; pending?: boolean; paused?: boolean };
export type RecoveryState = "checking" | "ready" | "incomplete" | "revoked";
export const operationKey = (service: Service, ref: string) => service + "/" + ref;

type Options = {
  token: string;
  signal: AbortSignal;
  permissions: string[];
  expired(): boolean;
  expire(): void;
  revoke(): void;
  refresh(service: Service): void;
  publish(operations: Map<string, Operation>, recovery: RecoveryState): void;
};

// One queue per authenticated route tree. Only GETs enter this queue.
export function createTracker(options: Options) {
  const { token, signal, permissions, refresh, revoke } = options;
  const operations = new Map<string, Operation>();
  let recovery: RecoveryState = "checking";
  const publish = () => options.publish(new Map(operations), recovery);
  type Read = (request: AbortSignal) => Promise<void>;
  const queue: Array<{ due: number; run: Read }> = [];
  let timer: number | undefined;
  let reading: AbortController | undefined;
  const suspended = () => document.hidden || !navigator.onLine;

  function active() {
    if (signal.aborted) return false;
    if (!options.expired()) return true;
    options.expire();
    return false;
  }

  function wake() {
    if (reading || suspended() || signal.aborted || !queue.length) return;
    window.clearTimeout(timer);
    queue.sort((a, b) => a.due - b.due);
    const delay = queue[0].due - Date.now();
    if (delay <= 0) void runNext();
    else timer = window.setTimeout(runNext, delay);
  }

  async function runNext() {
    if (!active() || reading || suspended()) return;
    const job = queue.shift();
    if (!job) return;
    const controller = new AbortController();
    reading = controller;
    try {
      await job.run(controller.signal);
    } finally {
      reading = undefined;
      if (controller.signal.aborted && !signal.aborted) queue.unshift(job);
      wake();
    }
  }

  function schedule(run: Read, delay: number) {
    if (signal.aborted) return;
    queue.push({ due: Date.now() + delay, run });
    wake();
  }

  function connectivityChanged() {
    window.clearTimeout(timer);
    if (suspended()) reading?.abort();
    else wake();
  }
  window.addEventListener("offline", connectivityChanged);
  window.addEventListener("online", connectivityChanged);
  document.addEventListener("visibilitychange", connectivityChanged);
  signal.addEventListener("abort", () => {
    window.removeEventListener("offline", connectivityChanged);
    window.removeEventListener("online", connectivityChanged);
    document.removeEventListener("visibilitychange", connectivityChanged);
    reading?.abort();
    window.clearTimeout(timer);
    queue.length = 0;
    operations.clear();
  }, { once: true });

  function track(service: Service, ref: string, initial: Operation, updatedAt?: string) {
    const key = operationKey(service, ref);
    let current = initial;
    operations.set(key, current);
    const id = initial.requestId;
    if (!id || initial.status === "UNKNOWN" || terminal(initial.status) || (!initial.status && initial.problem !== "uncertain")) return;
    let attempts = 0;
    let failures = 0;
    const deadline = Date.now() + 10 * 60_000;

    async function poll(request: AbortSignal) {
      if (operations.get(key) !== current || !id) return;
      if (attempts >= 120 || Date.now() >= deadline) return pause();
      attempts++;
      const result = await fetchOperation(id, token, request);
      if (request.aborted) return;
      if (!active() || operations.get(key) !== current) return;
      if (result.kind === "expired") return options.expire();
      if (result.kind === "denied" || result.kind === "missing") return revoke();
      if (result.kind === "ok") {
        const row = result.value;
        if (row.service !== service || row.resourceRef !== ref || row.action !== initial.action) return revoke();
        if (!updatedAt || row.updatedAt >= updatedAt) {
          const changed = row.status !== current.status;
          updatedAt = row.updatedAt;
          failures = 0;
          current = row;
          operations.set(key, current);
          publish();
          if (changed && (row.status === "ACCEPTED" || terminal(row.status))) refresh(service);
          if (terminal(row.status) || row.status === "UNKNOWN") return;
        } else failures++;
      } else failures++;
      if (attempts >= 120 || failures >= 4) return pause();
      schedule(poll, 5000 * 2 ** failures);
    }

    function pause() {
      operations.set(key, { ...current, paused: true });
      publish();
    }
    schedule(poll, 5000);
  }

  function authorized(row: Receipt) {
    return permissions.includes(row.service + ":read");
  }

  async function recover(request: AbortSignal) {
    if (!active()) return;
    const result = await fetchUnresolved(token, request);
    if (request.aborted) return;
    if (!active()) return;
    if (result.kind === "expired") return options.expire();
    if (result.kind === "denied") return revoke();
    recovery = "incomplete";
    if (result.kind === "ok") {
      if (!result.value.operations.every(authorized)) return revoke();
      for (const row of result.value.operations) track(row.service, row.resourceRef, row, row.updatedAt);
      if (!result.value.truncated) recovery = "ready";
    }
    publish();
  }
  if (permissions.some(p => p === "ec2:read" || p === "rds:read")) queueMicrotask(() => schedule(recover, 0));

  return {
    checkInventory(service: Service, resources: Resource[]) {
      // A successful list can silently drop an assignment. Discard private
      // feedback and invalidate the session's action decisions on loss of scope.
      const visible = new Set(resources.map(item => operationKey(service, item.resourceRef ?? "")));
      for (const key of operations.keys()) {
        if (key.startsWith(service + "/") && !visible.has(key)) return revoke();
      }
    },
    reserve(key: string, action: Action) {
      const prior = operations.get(key);
      if (!active() || suspended() || recovery !== "ready" || (prior && !terminal(prior.status))) return false;
      operations.set(key, { action, pending: true });
      publish();
      return true;
    },
    finish(service: Service, ref: string, operation: Operation) {
      if (!active()) return;
      if (operation.problem === "expired") return options.expire();
      if (operation.problem === "forbidden" || operation.problem === "unassigned") return revoke();
      const key = operationKey(service, ref);
      if (!operations.get(key)?.pending) return;
      track(service, ref, operation);
      publish();
      if (operation.status === "ACCEPTED" || terminal(operation.status)) refresh(service);
      // A lost POST may have committed. A matching reservation is trackable,
      // but an empty list cannot establish failure or release the local lock.
      if (operation.problem === "interrupted" || operation.problem === "malformed" ||
          operation.problem === "unavailable") {
        schedule(async request => {
          const result = await fetchUnresolved(token, request);
          if (request.aborted) return;
          if (!active() || operations.get(key) !== operation) return;
          if (result.kind === "expired") return options.expire();
          if (result.kind === "denied") return revoke();
          refresh(service);
          if (result.kind === "ok") {
            if (!result.value.operations.every(authorized)) return revoke();
            const row = result.value.operations.find(r => r.service === service && r.resourceRef === ref);
            if (row && row.action === operation.action && (!operation.requestId || row.requestId === operation.requestId)) {
              track(service, ref, row, row.updatedAt);
            }
          }
          if (result.kind !== "ok" || result.value.truncated) recovery = "incomplete";
          publish();
        }, 5000);
      }
    },
  };
}
