import { BrowserRouter, Route, Routes } from "react-router";
import { AuthProvider } from "@/auth/AuthProvider";
import { RequireAuth } from "@/auth/RequireAuth";
import { DashboardLayout } from "@/layouts/DashboardLayout";
import { ResourcePage } from "@/pages/ResourcePage";
import { activity, inventories, placeholders } from "@/lib/navigation";
import { ActivityPage } from "@/pages/ActivityPage";
import { AuthCallbackPage } from "@/pages/AuthCallbackPage";
import { LoginPage } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { PlaceholderPage } from "@/pages/PlaceholderPage";

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/auth/callback" element={<AuthCallbackPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<DashboardLayout />}>
              <Route index element={<OverviewPage />} />
              <Route path={activity.path} element={<ActivityPage />} />
              {inventories.map(page => (
                <Route key={page.path} path={page.path} element={<ResourcePage key={page.service} page={page} />} />
              ))}
              {placeholders.map((page) => (
                <Route key={page.path} path={page.path} element={<PlaceholderPage page={page} />} />
              ))}
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
