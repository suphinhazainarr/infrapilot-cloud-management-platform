import { useEffect, useRef, useState } from "react";
import { matchPath, Outlet, useLocation, useOutletContext } from "react-router";
import { Header } from "@/components/Header";
import { Sidebar } from "@/components/Sidebar";
import { activity, navigation } from "@/lib/navigation";

export function DashboardLayout() {
  const permissions = useOutletContext<string[]>();
  const [collapsed, setCollapsed] = useState(false);
  const { pathname } = useLocation();
  const page = navigation.find(({ path }) => matchPath(path, pathname));
  const title = page?.title ?? "Page not found";
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  useEffect(() => {
    document.title = `${title} | InfraPilot`;
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [pathname, title]);

  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded bg-card focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:p-3">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh shrink-0 lg:block">
        <Sidebar collapsed={collapsed} />
      </aside>
      <div className="min-w-0 flex-1">
        <Header
          inventory={page?.path === "/" || page === activity || (!!page && "service" in page)}
          title={title}
          group={page?.group}
          collapsed={collapsed}
          onToggle={() => setCollapsed(!collapsed)}
        />
        <main id="main" tabIndex={-1} ref={main} className="mx-auto max-w-[1480px] space-y-6 p-4 outline-none sm:p-6 xl:p-8">
          <Outlet context={permissions} />
        </main>
      </div>
    </div>
  );
}
