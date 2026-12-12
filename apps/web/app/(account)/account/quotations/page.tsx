import { AccountNav } from "@/components/account-nav";
import styles from "@/components/account.module.css";
import { SharedQuotations } from "@/components/shared-quotations";

export const metadata = { title: "Quotations" };

export default function AccountQuotationsPage() {
  return (
    <div className={styles.shell}>
      <AccountNav current="/account/quotations" />
      <div className={styles.panel}>
        <h1 className={styles.title}>Quotations</h1>
        <SharedQuotations />
      </div>
    </div>
  );
}
