import Link from "next/link";
import { VehicleSelector } from "@/components/vehicle-selector";
import styles from "../page.module.css";

export const metadata = { title: "Select vehicle" };

export default async function VehiclePage({searchParams}:{searchParams:Promise<{model?:string}>}) {
  const {model}=await searchParams;
  return (
    <div className={styles.bandPad}>
      <div className={styles.sectionHead}>
        <h1 className={styles.sectionTitle}>Select your vehicle</h1>
        <p className={styles.sectionLede}>
          Make / model / engine or VIN, or{" "}
          <Link href="/vehicle/models">browse all models</Link>. Saved vehicles live in{" "}
          <Link href="/account/garage">My Account → My Garage</Link>.
        </p>
      </div>
      <VehicleSelector initialModel={model} />
    </div>
  );
}
