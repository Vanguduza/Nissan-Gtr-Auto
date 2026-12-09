import { StaffNav } from "@/components/staff-nav";
import { StaffIntelligence } from "@/components/staff-intelligence";
import styles from "@/components/account.module.css";
export const metadata = { title: "Staff · AI Intelligence" };
export default function IntelligencePage() {
  return <div className={styles.shell}><StaffNav current="/staff/intelligence" /><div className={styles.panel}><header className={styles.pageHeader}><h1 className={styles.title}>AI Intelligence Centre</h1></header><StaffIntelligence /></div></div>;
}
