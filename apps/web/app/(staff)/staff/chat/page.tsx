import { StaffNav } from "@/components/staff-nav";
import { CustomerServiceHealth } from "@/components/customer-service-health";
import { StaffChatPanel } from "@/components/staff-chat-panel";
import { WahaStaffInbox } from "@/components/waha-staff-inbox";
import { iconSizeMd, iconStroke, MessageCircle } from "@/components/icons";
import styles from "@/components/account.module.css";

export const metadata = { title: "Staff · Chat" };

export default async function StaffChatPage({
  searchParams,
}: {
  searchParams: Promise<{ thread?: string }>;
}) {
  const { thread } = await searchParams;
  const initialThread = typeof thread === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread) ? thread : undefined;
  return (
    <div className={styles.shell}>
      <StaffNav current="/staff/chat" />
      <div className={styles.panel}>
        <header className={styles.pageHeader}>
          <h1 className={styles.title}>
            <span className={styles.titleIcon} aria-hidden>
              <MessageCircle size={iconSizeMd} strokeWidth={iconStroke} />
            </span>
            Live chat inbox
          </h1>
          <p className={styles.pageSubtitle}>
            Open customer threads and reply from the staff queue.
          </p>
        </header>
        <div className={styles.pageBody}>
          <CustomerServiceHealth includeWhatsapp={process.env.WAHA_STAFF_INBOX_ENABLED === "true"} />
          <StaffChatPanel key={initialThread ?? ""} initialThread={initialThread} />
          {process.env.WAHA_STAFF_INBOX_ENABLED === "true" && <WahaStaffInbox repliesEnabled={process.env.WAHA_STAFF_REPLIES_ENABLED === "true"} />}
        </div>
      </div>
    </div>
  );
}
