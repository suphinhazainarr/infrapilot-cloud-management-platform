import { useInventoryRevision } from "./useLifecycle";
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
  const revision = useInventoryRevision(service);
  const previous = useRef(revision);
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
    let failures = 0;
    let retryAt = 0;
    let stopped = false;
    let queued = false;
    let state: Snapshot = { scope, busy: false };

    function publish(update: Partial<Snapshot>) {
      state = { ...state, ...update };
      setSnapshot(state);
    }

    const load = async () => {
      if (stopped || current || document.hidden) return;
      window.clearTimeout(timer);
      if (user.expired !== false) return expire();
      const controller = new AbortController();
      current = controller;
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
        stopped = true;
        publish({ result, busy: false, lastRetrieved: undefined, delay: undefined });
        return;
      }
      failures = result.status === "success" ? 0 : failures + 1;
      const delay = failures > maxRetries ? undefined : RESOURCE_REFRESH_MS * 2 ** failures;
      retryAt = failures && delay ? Date.now() + delay : 0;
      publish({
        result, busy: false, delay,
        lastRetrieved: result.status === "success" ? result.fetchedAt ?? undefined : state.lastRetrieved,
      });
      if (queued) {
        queued = false;
        void load();
      } else if (delay) timer = window.setTimeout(load, delay);
    };

    function cancel() {
      window.clearTimeout(timer);
      queued = false;
      current?.abort();
      current = undefined;
    }

    function visibilityChanged() {
      if (document.hidden) {
        cancel();
        publish({ busy: false });
      } else if (!stopped && !current && failures <= maxRetries) {
        window.clearTimeout(timer);
        if (retryAt > Date.now()) timer = window.setTimeout(load, retryAt - Date.now());
        else void load();
      }
    }

    manual.current = () => {
      if (current || stopped || document.hidden) return;
      failures = 0;
      void load();
    };
    afterOperation.current = () => {
      if (current) queued = true;
      else manual.current?.();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      stopped = true;
      manual.current = null;
      afterOperation.current = null;
      document.removeEventListener("visibilitychange", visibilityChanged);
      cancel();
    };
  }, [scope, service, token, user, expire]);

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
    lastRetrieved: state?.lastRetrieved,
    refresh: () => manual.current?.(),
  };
}

export type Inventory = ReturnType<typeof useResources>;
