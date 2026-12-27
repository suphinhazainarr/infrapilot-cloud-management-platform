import { useInventoryLifecycle } from "./useLifecycle";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "react-oidc-context";
import { useOutletContext } from "react-router";
import { useAuthSession } from "@/auth/useAuthSession";
import { fetchResources, type InventoryResult, type Service } from "@/lib/api/resources";

export const RESOURCE_REFRESH_MS = 30_000;
const maxRetries = 3;

type Snapshot = {
  scope: symbol;
  result?: InventoryResult;
  busy: boolean;
  delay?: number;
  lastRetrieved?: string;
  revision?: number;
};

export function useResources(service: Service) {
  const permissions = useOutletContext<string[]>();
  const session = useAuthSession();
  const { user } = useAuth();
  const permitted = permissions.includes(service + ":read");
  const token = permitted && session?.status === "authenticated" && user?.expired === false
    ? user.access_token : undefined;
  const expire = session?.expire;
  const scope = useMemo(() => Symbol(), [service, user, user?.profile.sub, token, permitted]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const { revision, revoke, checkInventory } = useInventoryLifecycle(service);
  const previous = useRef(revision);
  const latest = useRef(revision);
  useLayoutEffect(() => { latest.current = revision; }, [revision]);
  const afterOperation = useRef<(() => void) | null>(null);
  const manual = useRef<(() => void) | null>(null);

  // Each mounted service owns one request and one completion-based timer.
  useLayoutEffect(() => {
    if (!token || !user || !expire) {
      setSnapshot(undefined);
      return;
    }
    let current: AbortController | undefined;
    let timer: number | undefined;
    let expiry: number | undefined;
    let failures = 0;
    let retryAt = 0;
    let stopped = false;
    let queued = false;
    let state: Snapshot = { scope, busy: false };

    function publish(update: Partial<Snapshot>) {
      state = { ...state, ...update };
      setSnapshot(state);
    }

    const suspended = () => document.hidden || !navigator.onLine;
    const load = async () => {
      if (stopped || current || suspended()) return;
      window.clearTimeout(timer);
      if (user.expired !== false) return expire();
      const controller = new AbortController();
      current = controller;
      const startedAtRevision = latest.current;
      publish({ busy: true });
      const result = await fetchResources(service, token, controller.signal);
      // An aborted request can still resolve after a new read or session.
      if (controller.signal.aborted) return;
      current = undefined;
      if (user.expired !== false || result.status === "expired") {
        stopped = true;
        return expire();
      }
      if (result.status === "denied") {
        revoke?.();
        stopped = true;
        publish({ result, busy: false, lastRetrieved: undefined, delay: undefined });
        return;
      }
      window.clearTimeout(expiry);
      if (result.status === "success") {
        checkInventory?.(service, result.resources);
        const until = result.resources[0]?.expiresAt;
        if (until && until > Date.now()) {
          expiry = window.setTimeout(() => publish({ revision: undefined }), until - Date.now());
        }
      }
      failures = result.status === "success" ? 0 : failures + 1;
      const delay = failures > maxRetries ? undefined : RESOURCE_REFRESH_MS * 2 ** failures;
      retryAt = failures && delay ? Date.now() + delay : 0;
      publish({
        result, busy: false, delay, revision: startedAtRevision,
        lastRetrieved: result.status === "success" ? result.fetchedAt ?? undefined : state.lastRetrieved,
      });
      if (queued) {
        queued = false;
        void load();
      } else if (delay) timer = window.setTimeout(load, delay);
    };

    function cancel() {
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      queued = false;
      current?.abort();
      current = undefined;
    }

    function visibilityChanged() {
      if (suspended()) {
        cancel();
        publish({ busy: false, revision: undefined });
      } else if (!stopped && !current && failures <= maxRetries) {
        window.clearTimeout(timer);
        if (retryAt > Date.now()) timer = window.setTimeout(load, retryAt - Date.now());
        else void load();
      }
    }

    manual.current = () => {
      if (current || stopped || suspended()) return;
      failures = 0;
      void load();
    };
    afterOperation.current = () => {
      if (current) queued = true;
      else manual.current?.();
    };
    window.addEventListener("offline", visibilityChanged);
    window.addEventListener("online", visibilityChanged);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      stopped = true;
      manual.current = null;
      afterOperation.current = null;
      window.removeEventListener("offline", visibilityChanged);
      window.removeEventListener("online", visibilityChanged);
      document.removeEventListener("visibilitychange", visibilityChanged);
      cancel();
    };
  }, [scope, service, token, user, expire, revoke, checkInventory]);

  // Wait for passive effects so StrictMode can discard the first mount.
  useEffect(() => {
    const start = manual.current;
    if (start) queueMicrotask(start);
  }, [scope, expire]);

  useEffect(() => {
    if (previous.current !== revision) afterOperation.current?.();
    previous.current = revision;
  }, [revision]);

  // Never paint data from a previous identity or permission scope.
  const state = snapshot?.scope === scope ? snapshot : undefined;
  const result = permitted ? state?.result : { status: "denied" } as const;
  return {
    service, result, busy: !result || !!state?.busy, delay: state?.delay,
    fresh: state?.revision === revision && !state.busy,
    lastRetrieved: state?.lastRetrieved,
    refresh: () => manual.current?.(),
  };
}

export type Inventory = ReturnType<typeof useResources>;
