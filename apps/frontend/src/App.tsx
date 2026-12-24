import { BrowserRouter, Route, Routes } from "react-router";
import { DashboardLayout } from "@/layouts/DashboardLayout";
import { placeholders } from "@/lib/navigation";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { PlaceholderPage } from "@/pages/PlaceholderPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<DashboardLayout />}>
          <Route index element={<OverviewPage />} />
          {placeholders.map((page) => (
            <Route key={page.path} path={page.path} element={<PlaceholderPage page={page} />} />
          ))}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
