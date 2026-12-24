import { Box } from "lucide-react";
import { NavLink } from "react-router";
import { version } from "../../package.json";
import { navigation } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type SidebarProps = {
  collapsed?: boolean;
  onNavigate?: () => void;
};

export function Sidebar({ collapsed = false, onNavigate }: SidebarProps) {
  return (
    <div className={cn(
      "flex h-full flex-col overflow-y-auto bg-sidebar text-white",
      collapsed ? "w-20" : "w-full lg:w-56 xl:w-62",
    )}>
      <div className="flex h-18 shrink-0 items-center gap-3 border-b border-white/10 px-6 text-[22px] font-bold tracking-tight">
        <img src="/mark.svg" alt="" width="32" height="32" className="brightness-130" />
        <span className={cn(collapsed && "sr-only")}>InfraPilot</span>
      </div>
      <nav aria-label="Dashboard" className="space-y-7 px-4 py-7">
        {["Workspace", "Administration"].map((group) => (
          <div key={group}>
            <h2 className={cn("mb-3 px-3 text-[11px] font-semibold tracking-[0.13em] text-slate-400 uppercase", collapsed && "sr-only")}>
              {group}
            </h2>
            <ul className="space-y-1.5">
              {navigation.filter((item) => item.group === group).map(({ path, title, icon: Icon }) => (
                <li key={path}>
                  <NavLink
                    to={path}
                    end
                    title={collapsed ? title : undefined}
                    onClick={onNavigate}
                    className={({ isActive }) => cn(
                      "flex min-h-11 items-center gap-3 rounded-lg px-3.5 text-sm font-medium focus-visible:outline-white",
                      isActive ? "bg-primary text-white" : "text-slate-300 hover:bg-white/10 hover:text-white",
                    )}
                  >
                    <Icon aria-hidden="true" size={19} />
                    <span className={cn(collapsed && "sr-only")}>{title}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="mt-auto flex items-center gap-2.5 border-t border-white/10 px-7 py-5 text-xs text-slate-400" title={`InfraPilot v${version}`}>
        <Box aria-hidden="true" size={16} />
        <span className={cn(collapsed && "sr-only")}>InfraPilot v{version}</span>
      </div>
    </div>
  );
}
