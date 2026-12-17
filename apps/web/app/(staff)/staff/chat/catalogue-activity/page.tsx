import Link from "next/link";
import { notFound } from "next/navigation";
import { StaffNav } from "@/components/staff-nav";
import { WahaCatalogueActivity } from "@/components/waha-catalogue-activity";
import styles from "@/components/account.module.css";

export const metadata = { title: "Staff · WhatsApp product matches" };

export default function CatalogueActivityPage() {
  if (process.env.WAHA_STAFF_INBOX_ENABLED !== "true") notFound();
  return (
    <div className={styles.shell}>
      <StaffNav current="/staff/chat" />
      <div className={styles.panel}>
        <header className={styles.pageHeader}>
          <h1 className={styles.title}>WhatsApp product matches</h1>
          <p className={styles.pageSubtitle}>
            Products matched to enquiries, with repeated messages counted
            separately from conversations.
          </p>
        </header>
        <div className={styles.pageBody}>
          <Link href="/staff/chat">Back to live chat</Link>
          <WahaCatalogueActivity />
        </div>
      </div>
    </div>
  );
}
