import { useState } from "react";
import { useOperator } from "@/hooks/useLifecycle";
import { ChevronRight, Eye, FlaskConical, Menu, PanelLeft } from "lucide-react";
import { BackendStatus } from "@/components/BackendStatus";
import { Sidebar } from "@/components/Sidebar";
import { UserMenu } from "@/components/UserMenu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

function MobileNavigation() {
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="-ml-2 lg:hidden" aria-label="Open navigation">
          <Menu className="size-5" aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent className="bg-sidebar text-white" aria-describedby={undefined}>
        <SheetTitle className="sr-only">Dashboard navigation</SheetTitle>
        <Sidebar onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}

type HeaderProps = {
  inventory: boolean;
  title: string;
  group?: string;
  collapsed: boolean;
  onToggle: () => void;
};

export function Header({ inventory, title, group, collapsed, onToggle }: HeaderProps) {
  const operator = useOperator();
  return (
    <header className="sticky top-0 z-20 flex flex-wrap items-center gap-x-2 border-b bg-card px-4 sm:h-18 sm:flex-nowrap sm:px-6 xl:px-8">
      <div className="flex min-h-14 min-w-0 flex-1 items-center gap-1.5 text-sm font-medium sm:gap-3">
        <MobileNavigation key={title} />
        <Button
          variant="ghost"
          size="icon"
          className="-ml-2 hidden text-muted-foreground lg:inline-flex"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          <PanelLeft className="size-5" aria-hidden="true" />
        </Button>
        {group && (
          <span className="hidden items-center gap-3 font-normal text-muted-foreground md:flex">
            {group} <ChevronRight size={15} aria-hidden="true" />
          </span>
        )}
        <span className="truncate">{title}</span>
      </div>
      {inventory ? (
        <Badge className="bg-blue-50 text-blue-800 sm:order-1 sm:mx-1">
          <Eye size={14} aria-hidden="true" /> {operator ? "Assigned resources" : "Read only"}
        </Badge>
      ) : (
        <Badge variant="demo" className="max-[360px]:px-2 sm:order-1 sm:mx-1">
          <FlaskConical size={14} className="max-[360px]:hidden" aria-hidden="true" />
          Demo mode
        </Badge>
      )}
      <UserMenu />
      <BackendStatus />
    </header>
  );
}
