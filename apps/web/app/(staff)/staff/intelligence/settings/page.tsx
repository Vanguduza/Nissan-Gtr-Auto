import { StaffNav } from "@/components/staff-nav";
import { AiProviderSettings } from "@/components/staff-intelligence";
import styles from "@/components/account.module.css";
export const metadata = { title: "Staff · AI Provider Settings" };
export default function ProviderSettingsPage() {
  return <div className={styles.shell}><StaffNav current="/staff/intelligence/settings" /><div className={styles.panel}><header className={styles.pageHeader}><h1 className={styles.title}>AI provider settings</h1></header><AiProviderSettings /></div></div>;
}
