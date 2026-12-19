import { StaffCustomerPdpEditor } from "@/components/staff-customer-pdp-editor";
import { StaffNav } from "@/components/staff-nav";
import styles from "@/components/account.module.css";

export const metadata = { title: "Staff · Edit product page" };

export default async function StaffProductPageEditRoute({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ insight?: string }>;
}) {
  const { id } = await params;
  const { insight } = await searchParams;
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    /* keep raw */
  }
  return (
    <div className={styles.shell}>
      <StaffNav current="/staff/crm/product-pages" />
      <div className={styles.panel}>
        <StaffCustomerPdpEditor
          itemRef={decoded}
          insightNotice={insight === "1"}
        />
      </div>
    </div>
  );
}
