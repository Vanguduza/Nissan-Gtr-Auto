import {CustomerServiceAlerts} from "@/components/customer-service-alerts";
import { AccountNav } from "@/components/account-nav";
import { NotificationsPanel } from "@/components/notifications-panel";
import { Bell, iconSizeMd, iconStroke } from "@/components/icons";
import styles from "@/components/account.module.css";

export const metadata = { title: "Notifications" };

export default function NotificationsPage() {
  return (
    <div className={styles.shell}>
      <AccountNav current="/account/notifications" />
      <div className={styles.panel}>
        <h1 className={styles.title}>
          <span className={styles.titleIcon} aria-hidden>
            <Bell size={iconSizeMd} strokeWidth={iconStroke} />
          </span>
          Notifications
        </h1>
        <p className={styles.lede}>
          Review unread support and parts conversations from your account.
        </p>
        <CustomerServiceAlerts/>
        <NotificationsPanel />
      </div>
    </div>
  );
}
