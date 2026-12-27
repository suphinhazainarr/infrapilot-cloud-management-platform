import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "react-oidc-context";
import { useAuthSession } from "@/auth/useAuthSession";
import { fetchActivity, type ActivityQuery, type ActivityResult } from "@/lib/api/activity";

export type Filters = {
  resourceType: NonNullable<ActivityQuery["resourceType"]> | "";
  action: NonNullable<ActivityQuery["action"]> | "";
  status: NonNullable<ActivityQuery["status"]> | "";
  search: string;
  from: string;
  to: string;
};

export const emptyFilters: Filters = { resourceType: "", action: "", status: "", search: "", from: "", to: "" };

// Advance the local calendar day, including on days with a daylight saving transition.
export function boundary(day: string, end = false) {
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(day)) throw Error();
  const date = new Date(day + "T00:00:00");
  if (end) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

function queryFor(filters: Filters): ActivityQuery | string {
  const { resourceType, action, status, from, to } = filters;
  const search = filters.search.trim();
  if (search && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(search)) {
    return "Start with a letter or number. Use up to 64 letters, numbers, spaces, dots, underscores or hyphens.";
  }
  if (from && to && to < from) return "Choose an end date on or after the start date.";
  try {
    return { resourceType: resourceType || undefined, action: action || undefined, status: status || undefined,
      search: search || undefined, from: from ? boundary(from) : undefined, to: to ? boundary(to, true) : undefined };
  } catch {
    return "Choose a valid date range.";
  }
}

type Page = { request: symbol; result: ActivityResult; time: Date };
type Navigation = { filters: Filters; cursors: string[]; delay: number };

export function useActivity(permissions: string[], initialLimit = 20) {
  const { user } = useAuth();
  const session = useAuthSession();
  const token = user?.access_token;
  const expire = session?.expire;
  const authorized = session?.status === "authenticated" && user?.expired === false && !!token &&
    (permissions.includes("activity:readall") || permissions.includes("activity:readown")) &&
    (permissions.includes("ec2:read") || permissions.includes("rds:read"));
  const [nav, setNav] = useState<Navigation>({ filters: emptyFilters, cursors: [], delay: 0 });
  const [limit, setLimit] = useState(initialLimit);
  const [visible, setVisible] = useState(!document.hidden);
  useLayoutEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const [page, setPage] = useState<Page>();
  const { filters, cursors, delay } = nav;
  const query = useMemo(() => queryFor(filters), [filters]);
  const request = useMemo(() => Symbol(), [nav, limit, visible, user, token, user?.profile.sub, authorized, permissions.join("|")]);
  const active = useRef<AbortController | null>(null);

  // Invalidate before paint, but let Strict Mode discard its first mount before dispatch.
  useLayoutEffect(() => {
    setPage(undefined);
    return () => active.current?.abort();
  }, [request]);

  useEffect(() => {
    if (!authorized || !visible || typeof query === "string") return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      if (user.expired !== false) return expire?.();
      const result = await fetchActivity({ ...query, limit, cursor: cursors.at(-1) }, token, controller.signal);
      if (controller.signal.aborted) return;
      if (result.kind === "expired" || user.expired !== false) {
        expire?.();
        return;
      }
      setPage({ request, result, time: new Date() });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, authorized, visible, user, token, expire, query, cursors, delay, limit]);

  const current = page?.request === request ? page : undefined;
  const result = current?.result;
  const next = result?.kind === "ok" ? result.nextCursor : null;
  function change(filters: Filters, delay = 0) {
    setNav({ filters, cursors: [], delay });
  }
  return {
    filters, change, result, pageNumber: cursors.length + 1,
    limit, resize: (size: number) => { setLimit(size); change(filters); },
    denied: !authorized || result?.kind === "denied",
    validation: typeof query === "string" ? query : null,
    refreshed: result?.kind === "ok" ? current?.time : undefined,
    refresh: () => change(filters),
    previous: cursors.length ? () => setNav({ filters, cursors: cursors.slice(0, -1), delay: 0 }) : undefined,
    next: next ? () => setNav({ filters, cursors: [...cursors, next], delay: 0 }) : undefined,
  };
}
