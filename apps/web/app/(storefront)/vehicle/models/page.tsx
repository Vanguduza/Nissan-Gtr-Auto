import Link from "next/link";
import { StorefrontModelDirectory } from "@/components/storefront-model-directory";
import styles from "../../page.module.css";

export const metadata = { title: "All Nissan models" };

export default function VehicleModelsPage() {
  return (
    <div className={styles.bandPad}>
      <div className={styles.sectionHead}>
        <h1 className={styles.sectionTitle}>Nissan genuine parts</h1>
        <p className={styles.sectionLede}>
          Pick your model, or <Link href="/vehicle">enter a VIN</Link>.
        </p>
      </div>
      <StorefrontModelDirectory />
    </div>
  );
}
