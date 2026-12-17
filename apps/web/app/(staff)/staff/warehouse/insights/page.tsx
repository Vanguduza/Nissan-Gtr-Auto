import { StaffNav } from "@/components/staff-nav";
import { WahaCatalogueActivity } from "@/components/waha-catalogue-activity";
import { StaffStoresInsightsPanel } from "@/components/staff-stores-insights-panel";
import { BarChart3, iconSizeMd, iconStroke } from "@/components/icons";
import styles from "@/components/account.module.css";

export const metadata = { title: "Staff · Warehouse AI insights" };

export default function StaffWarehouseInsightsPage() {
  return (
    <div className={styles.shell}>
      <StaffNav current="/staff/warehouse/insights" />
      <div className={styles.panel}>
        <header className={styles.pageHeader}>
          <h1 className={styles.title}>
            <span className={styles.titleIcon} aria-hidden>
              <BarChart3 size={iconSizeMd} strokeWidth={iconStroke} />
            </span>
            Warehouse AI insights
          </h1>
          <p className={styles.pageSubtitle}>
            ABC classification, forecast suggestions, and structured restock /
            clearance directives. Suggestions never auto-post POs.
          </p>
        </header>
        <div className={styles.pageBody}>
          <StaffStoresInsightsPanel />
          {process.env.WAHA_STAFF_INBOX_ENABLED === "true" && (
            <section aria-label="WhatsApp catalogue demand">
              <h2>WhatsApp catalogue demand</h2>
              <p>Use matched product enquiries alongside sales and stock records when reviewing purchasing. Unmatched enquiries may need catalogue review.</p>
              <WahaCatalogueActivity />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
