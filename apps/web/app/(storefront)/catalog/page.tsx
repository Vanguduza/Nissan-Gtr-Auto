import { StaffCatalogBrowser } from "@/components/staff-catalog-browser";

export const metadata = { title: "Parts catalog (EPC)" };

/** Staff-only MegaZip-style Nissan EPC directory. Stock PLP lives at /shop. */
export default function CatalogPage() {
  return <StaffCatalogBrowser scheme="light" />;
}
