import { ArrowRight, CalendarClock, Clock3, Gauge, HardDrive, History } from "lucide-react";
import { Link } from "react-router";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { demoActivity, type DemoResource } from "@/lib/demo";
import { cn } from "@/lib/utils";

const events = {
  cpu: { label: "CPU usage above 80%", icon: Gauge, color: "bg-orange-50 text-orange-700" },
  backup: { label: "Backup window due", icon: History, color: "bg-violet-50 text-violet-600" },
  idle: { label: "Idle instance detected", icon: Clock3, color: "bg-blue-50 text-primary" },
  storage: { label: "Storage usage above 75%", icon: HardDrive, color: "bg-orange-50 text-orange-700" },
  maintenance: { label: "Upcoming maintenance", icon: CalendarClock, color: "bg-blue-50 text-primary" },
};

export function RecentActivity({ resources }: { resources: DemoResource[] }) {
  const activity = demoActivity.filter((event) => resources.some((r) => r.name === event.resource));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <Link to="/activity" className="flex items-center gap-1.5 rounded text-[13px] font-medium text-primary hover:underline">
          View logs <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </CardHeader>
      <ol aria-label="Demo activity" className="px-5 py-6">
        {activity.map(({ resource, kind, age }) => {
          const { label, icon: Icon, color } = events[kind];
          return (
            <li key={resource} className="relative flex gap-3 pb-6 last:pb-0 not-last:before:absolute not-last:before:inset-y-0 not-last:before:left-4 not-last:before:border-l not-last:before:border-border">
              <span className={cn("relative grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-white", color)}>
                <Icon aria-hidden="true" size={17} />
              </span>
              <div>
                <p className="text-sm font-medium">{label}</p>
                <p className="mt-1 text-sm text-muted-foreground">{resource}</p>
                <p className="mt-1 text-xs text-muted-foreground">{age}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
