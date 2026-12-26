import { History } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";

export function RecentActivity() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <History aria-hidden="true" size={18} className="text-muted-foreground" />
      </CardHeader>
      <p className="p-5 text-sm leading-6 text-muted-foreground">
        Activity history will be available once audit logging is implemented.
      </p>
    </Card>
  );
}
