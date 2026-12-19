import { EpcEmptyState } from "@/components/epc/epc-auth-gate";
import { EpcBrowseLayout } from "@/components/epc/epc-browse-layout";
import { StaffCatalogBrowser } from "@/components/staff-catalog-browser";

export const metadata = { title: "Models · EPC" };

export default async function CatalogMakerPage({
  params,
}: {
  params: Promise<{ maker: string }>;
}) {
  const { maker } = await params;
  const decoded = decodeURIComponent(maker);
  if (decoded.trim().toLowerCase() === "nissan") {
    return <StaffCatalogBrowser scheme="light" />;
  }
  return (
    <EpcBrowseLayout title={decoded}>
      <EpcEmptyState message="No models published for this maker." />
    </EpcBrowseLayout>
  );
}
