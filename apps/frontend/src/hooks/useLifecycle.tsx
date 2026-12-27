import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "react-oidc-context";
import type { AccessResult } from "@/auth/applicationAccess";
import { useAuthSession } from "@/auth/useAuthSession";
import { actions, submitLifecycle, targetOf, validTarget, type Action } from "@/lib/api/lifecycle";
import type { Resource, Service } from "@/lib/api/resources";
import { ec2RebootApproved, verifiedActions } from "@/lib/lifecycleAvailability";

import { createTracker, operationKey, type Operation, type RecoveryState } from "@/lib/operationTracker";
import { terminal } from "@/lib/api/operations";

type Access = Extract<AccessResult, object>;
type Lifecycle = {
  access: Access;
  recovery: RecoveryState;
  revoke(): void;
  checkInventory(service: Service, resources: Resource[]): void;
  operations: ReadonlyMap<string, Operation>;
  submit(item: Resource, action: Action): void;
  revisions: Record<Service, number>;
};

const Context = createContext<Lifecycle | null>(null);

function allowed(item: Resource, access: Access) {
  const target = targetOf(item);
  if (!access.operator || !validTarget(target) || item.environment !== "Development" ||
      item.region !== "us-west-2" || !access.permissions.includes(target.service + ":read")) return [];
  if (!("instanceId" in item) && (item.multiAz !== false || item.engine !== "postgres")) return [];
  const state = "instanceId" in item ? item.state : item.status;
  const active = target.service === "ec2" ? "running" : "available";
  const capabilities = verifiedActions(item);
  return actions.filter(action => capabilities.includes(action) &&
    (action !== "reboot" || (target.service === "ec2" && ec2RebootApproved())) &&
    access.permissions.includes(target.service + ":" + action) &&
    state === (action === "start" ? "stopped" : active));
}

// RequireAuth unmounts this boundary before a new identity, token or
// application access decision can render. Navigation keeps receipts alive.
export function LifecycleProvider({ access, children }: { access: Access; children: ReactNode }) {
  const { user } = useAuth();
  const session = useAuthSession();
  const [operations, publish] = useState<ReadonlyMap<string, Operation>>(new Map());
  const [recovery, setRecovery] = useState<RecoveryState>("checking");
  const [revisions, setRevisions] = useState({ ec2: 0, rds: 0 });
  const scope = useRef<AbortController | null>(null);
  const tracker = useRef<ReturnType<typeof createTracker> | null>(null);
  const expire = session?.expire;
  const revoke = useCallback(() => {
    scope.current?.abort();
    publish(new Map());
    setRecovery("revoked");
  }, []);
  const checkInventory = useCallback((service: Service, resources: Resource[]) => {
    tracker.current?.checkInventory(service, resources);
  }, []);

  useLayoutEffect(() => {
    if (!user || !expire) return;
    const controller = new AbortController();
    scope.current = controller;
    tracker.current = createTracker({
      token: user.access_token, permissions: access.permissions, signal: controller.signal,
      expired: () => user.expired !== false, expire, revoke,
      refresh: service => setRevisions(prev => ({ ...prev, [service]: prev[service] + 1 })),
      publish: (next, state) => { publish(next); setRecovery(state); },
    });
    return () => {
      controller.abort();
      tracker.current = null;
      scope.current = null;
    };
  }, [user, access, expire, revoke]);

  async function submit(item: Resource, action: Action) {
    const signal = scope.current?.signal;
    const owner = tracker.current;
    if (!signal || signal.aborted || !owner || session?.status !== "authenticated" ||
        !item.resourceRef || !allowed(item, access).includes(action)) return;
    if (user?.expired !== false || !user.access_token) return session.expire();
    const target = targetOf(item);
    if (!owner.reserve(operationKey(target.service, item.resourceRef), action)) return;
    const result = await submitLifecycle(target, action, user.access_token, signal);
    owner.finish(target.service, item.resourceRef, { action, ...result });
  }

  return <Context.Provider value={{ access, operations, submit, revisions, recovery, revoke, checkInventory }}>
    {children}
  </Context.Provider>;
}

export function useLifecycle(item: Resource, fresh: boolean) {
  const context = useContext(Context);
  const key = operationKey(targetOf(item).service, item.resourceRef ?? "");
  const operation = context?.operations.get(key);
  const ready = fresh && context?.recovery === "ready" && (!operation || terminal(operation.status));
  const available = ready ? allowed(item, context.access) : [];
  return {
    operation, available, recovery: context?.recovery,
    permitted: !!context?.access.operator,
    confirm: (action: Action) => {
      if (available.includes(action)) context?.submit(item, action);
    },
  };
}

export function useInventoryLifecycle(service: Service) {
  const context = useContext(Context);
  return { revision: context?.revisions[service] ?? 0, revoke: context?.revoke, checkInventory: context?.checkInventory };
}

export function useOperator() {
  return useContext(Context)?.access.operator;
}

// Only operation events change these revisions. Inventory polling does not.
export function useActivityRevision() {
  const context = useContext(Context);
  if (context?.recovery === "revoked") return null;
  return (context?.revisions.ec2 ?? 0) + (context?.revisions.rds ?? 0);
}
