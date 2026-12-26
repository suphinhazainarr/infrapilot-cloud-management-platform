import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "react-oidc-context";
import type { AccessResult } from "@/auth/applicationAccess";
import { useAuthSession } from "@/auth/useAuthSession";
import { actions, submitLifecycle, targetOf, validTarget, type Action, type Outcome } from "@/lib/api/lifecycle";
import type { Resource, Service } from "@/lib/api/resources";
import { verifiedActions } from "@/lib/lifecycleAvailability";

type Access = Extract<AccessResult, object>;
type Operation = Outcome & { action: Action; pending?: boolean };
type Lifecycle = {
  access: Access;
  operations: ReadonlyMap<string, Operation>;
  submit(item: Resource, action: Action): void;
  revisions: Record<Service, number>;
};

const Context = createContext<Lifecycle | null>(null);

function resourceKey(item: Resource) {
  const { service, id } = targetOf(item);
  return service + "/" + id;
}

function allowed(item: Resource, access: Access) {
  const target = targetOf(item);
  if (!access.operator || !validTarget(target) || item.environment !== "Development" ||
      item.region !== "us-west-2" || !access.permissions.includes(target.service + ":read")) return [];
  if (!("instanceId" in item) && (item.multiAz !== false || item.engine !== "postgres")) return [];
  const state = "instanceId" in item ? item.state : item.status;
  const active = target.service === "ec2" ? "running" : "available";
  const capabilities = verifiedActions(item);
  return actions.filter(action => capabilities.includes(action) &&
    access.permissions.includes(target.service + ":" + action) &&
    state === (action === "start" ? "stopped" : active));
}

function locked(operation?: Operation) {
  if (!operation) return false;
  if (operation.pending) return true;
  if (operation.status) return !["FAILED", "SUCCEEDED"].includes(operation.status);
  // No verified terminal outcome. Keep the card read-only for this session.
  return true;
}

// RequireAuth unmounts this boundary before a new identity, token or
// application access decision can render. Navigation keeps receipts alive.
export function LifecycleProvider({ access, children }: { access: Access; children: ReactNode }) {
  const { user } = useAuth();
  const session = useAuthSession();
  const current = useRef(new Map<string, Operation>());
  const [operations, publish] = useState<ReadonlyMap<string, Operation>>(new Map());
  const [revisions, setRevisions] = useState({ ec2: 0, rds: 0 });
  const scope = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => {
      controller.abort();
      current.current.clear();
      scope.current = null;
    };
  }, []);

  async function submit(item: Resource, action: Action) {
    const signal = scope.current?.signal;
    const key = resourceKey(item);
    if (!signal || signal.aborted || session?.status !== "authenticated" ||
        locked(current.current.get(key)) || !allowed(item, access).includes(action)) return;
    if (user?.expired !== false || !user.access_token) return session.expire();

    // Reserve synchronously before the first await, including rapid keyboard events.
    current.current.set(key, { action, pending: true });
    publish(new Map(current.current));
    const target = targetOf(item);
    const result = await submitLifecycle(target, action, user.access_token, signal);
    if (signal.aborted) return;
    if (user.expired !== false || result.problem === "expired") return session.expire();
    current.current.set(key, { action, ...result });
    publish(new Map(current.current));
    if (result.status === "ACCEPTED" || result.status === "SUCCEEDED") {
      setRevisions(prev => ({ ...prev, [target.service]: prev[target.service] + 1 }));
    }
  }

  return <Context.Provider value={{ access, operations, submit, revisions }}>{children}</Context.Provider>;
}

export function useLifecycle(item: Resource) {
  const context = useContext(Context);
  const operation = context?.operations.get(resourceKey(item));
  return {
    operation,
    permitted: !!context?.access.operator,
    available: context && !locked(operation) ? allowed(item, context.access) : [],
    confirm: (action: Action) => context?.submit(item, action),
  };
}

export function useInventoryRevision(service: Service) {
  return useContext(Context)?.revisions[service] ?? 0;
}
