import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import type { placeholders } from "@/lib/navigation";

export function PlaceholderPage({ page }: { page: (typeof placeholders)[number] }) {
  return (
    <>
      <PageHeader title={page.title} description={page.description} />
      <EmptyState icon={page.icon} title="Not available yet" description={page.unavailable} />
    </>
  );
}
