import { ArrowLeft, MapPinOff } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";

export function NotFoundPage() {
  return (
    <EmptyState
      heading="h1"
      icon={MapPinOff}
      title="404 — Page not found"
      description="This page doesn’t exist. Check the address or return to the overview."
    >
      <Button asChild className="mt-3">
        <Link to="/"><ArrowLeft aria-hidden="true" />Back to overview</Link>
      </Button>
    </EmptyState>
  );
}
