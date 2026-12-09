import Link from "next/link";
import { StaffNav } from "@/components/staff-nav";
import { iconSizeMd, iconStroke, Warehouse } from "@/components/icons";
import styles from "@/components/account.module.css";

export const metadata = { title: "Staff · Warehouse" };

export default function StaffWarehouseHubPage() {
  return (
    <div className={styles.shell}>
      <StaffNav current="/staff/warehouse" />
      <div className={styles.panel}>
        <header className={styles.pageHeader}>
          <h1 className={styles.title}>
            <span className={styles.titleIcon} aria-hidden>
              <Warehouse size={iconSizeMd} strokeWidth={iconStroke} />
            </span>
            Warehouse
          </h1>
          <p className={styles.pageSubtitle}>
            Choose receiving, inventory, transfers, or create a supplier stock order list.
          </p>
        </header>
        <div className={styles.formActions}><Link href="/procurement/orders/new" className={styles.btn}>New stock order list</Link><Link href="/procurement/rfqs" className={styles.btnGhost}>Supplier quotations</Link></div>
      </div>
    </div>
  );
}
