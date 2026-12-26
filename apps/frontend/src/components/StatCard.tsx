import { Layers } from "lucide-react";
import { Card } from "@/components/ui/card";

type StatCardProps = {
  label: string;
  count: number | undefined;
  illustration: "ec2" | "rds" | "running" | "stopped" | "other";
};

export function StatCard({ label, count, illustration }: StatCardProps) {
  return (
    <Card className="@container relative justify-center p-4 sm:min-h-29 sm:p-5">
      <h2 className="text-xs font-medium text-muted-foreground sm:text-sm">{label}</h2>
      <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{count ?? <span aria-label="Unavailable">&mdash;</span>}</p>
      {illustration === "other" ? (
        <Layers aria-hidden="true" className="absolute right-4 bottom-4 size-8 text-slate-400 sm:size-10" />
      ) : <img
        src={`/stats/${illustration}.svg`}
        alt=""
        width="84"
        height="84"
        className="absolute right-2 bottom-2 size-11 sm:right-3 sm:bottom-3 sm:size-14 @min-[174px]:right-4 @min-[174px]:bottom-auto @min-[174px]:size-20"
      />}
    </Card>
  );
}
