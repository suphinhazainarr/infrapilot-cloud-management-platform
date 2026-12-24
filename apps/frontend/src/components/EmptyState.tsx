import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";

type EmptyStateProps = {
  icon: LucideIcon;
  heading?: "h1" | "h2";
  title: string;
  description: string;
  children?: ReactNode;
};

export function EmptyState({ icon: Icon, heading: Heading = "h2", title, description, children }: EmptyStateProps) {
  return (
    <Card className="min-h-80 items-center justify-center gap-3 px-5 py-14 text-center">
      <div className="mb-2 rounded-2xl bg-blue-50 p-4 text-primary">
        <Icon aria-hidden="true" size={30} />
      </div>
      <Heading className="text-lg font-semibold">{title}</Heading>
      <p className="max-w-md text-sm leading-6 text-muted-foreground">{description}</p>
      {children}
    </Card>
  );
}
