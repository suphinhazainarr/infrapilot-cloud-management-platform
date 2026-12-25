import { Navigate, Outlet, useLocation } from "react-router";
import { dashboardPath } from "./auth.config";
import { useAuthSession } from "./useAuthSession";
import { SessionLoading } from "@/layouts/AuthLayout";

export function RequireAuth() {
  const session = useAuthSession();
  const { pathname } = useLocation();
  if (session?.status === "loading") return <SessionLoading />;
  if (session?.status !== "authenticated") {
    return <Navigate to="/login" replace state={{ returnTo: dashboardPath(pathname) }} />;
  }
  return <Outlet />;
}
