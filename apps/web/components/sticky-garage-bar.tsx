"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { garageLabel, listGarageVehicles, type GarageVehicleRow } from "@/lib/customer-storefront";
import { clearCustomerVehicle, loadCustomerVehicle, saveCustomerVehicle, CUSTOMER_SELECTED_VEHICLE_KEY } from "@/lib/customer-vehicle-session";
import { listVehicleMaster, VehicleCascade, type SelectedFitmentVehicle } from "@/lib/vehicle-catalog";
import { createWebClient } from "@/lib/supabase";
import { Search } from "@/components/icons";
import styles from "./sticky-garage-bar.module.css";

export function StickyGarageBar() {
  const router = useRouter();
  const [selected, setSelected] = useState<SelectedFitmentVehicle | null>(null);
  const [vehicles, setVehicles] = useState<GarageVehicleRow[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const refresh = () => setSelected(loadCustomerVehicle());
    refresh();
    const storage = (e: StorageEvent) => { if (e.key === CUSTOMER_SELECTED_VEHICLE_KEY) refresh(); };
    window.addEventListener("gtr:selected-vehicle", refresh);
    window.addEventListener("storage", storage);
    const client = createWebClient();
    let cancelled = false;
    let epoch = 0;
    async function refreshGarage() {
      const current = ++epoch;
      if (!client) return;
      const { data } = await client.auth.getSession();
      if (cancelled || current !== epoch) return;
      if (!data.session) { setVehicles([]); return; }
      const result = await listGarageVehicles(client);
      if (!cancelled && current === epoch) setVehicles(result.ok ? result.data : []);
    }
    void refreshGarage();
    const subscription = client?.auth.onAuthStateChange(() => { window.setTimeout(() => void refreshGarage(), 0); }).data.subscription;
    return () => {
      cancelled = true;
      subscription?.unsubscribe();
      window.removeEventListener("gtr:selected-vehicle", refresh);
      window.removeEventListener("storage", storage);
    };
  }, []);
  async function choose(v: GarageVehicleRow) {
    const client = createWebClient();
    if (!client) return;
    setBusy(true); setMessage("");
    try {
      const rows = await listVehicleMaster(client);
      if (!rows.ok) { setMessage("Vehicle list unavailable. Try again."); return; }
      const match = (v.vin ? VehicleCascade.resolveVin(rows.data, v.vin) : null)
        ?? (v.make && v.model && v.generation ? VehicleCascade.fromCascade(v.make, v.model, v.generation, v.engine, rows.data) : null);
      if (!match) { setMessage("Please select the exact vehicle from the published vehicle list."); return; }
      saveCustomerVehicle(match); setOpen(false); router.push("/shop");
    } finally { setBusy(false); }
  }
  const label = selected ? [selected.make, selected.model, selected.generation, selected.engine].filter(Boolean).join(" · ") : "Select vehicle";
  return (
    <div className={styles.bar}>
      <div className={styles.inner}>
        <span className={styles.label}>Shopping for</span>
        <div className={styles.picker}>
          <button className={styles.vehicle} type="button" aria-expanded={open} onClick={() => { setOpen(!open); setMessage(""); }}>{label} ▾</button>
          {open && <div className={styles.dropdown}>
            {vehicles.map(v => <button type="button" key={v.id} disabled={busy} onClick={() => void choose(v)}>{garageLabel(v)}</button>)}
            <Link href="/vehicle" onClick={() => setOpen(false)}>Select a vehicle</Link>
            {vehicles.length > 0 && <Link href="/account/garage" onClick={() => setOpen(false)}>Manage My Garage</Link>}
            {selected && <button type="button" onClick={() => { clearCustomerVehicle(); setOpen(false); }}>Clear vehicle</button>}
            {message && <p role="status">{message}</p>}
          </div>}
        </div>
        <form className={styles.search} action="/shop" method="get" role="search">
          <input name="q" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search parts" aria-label="Search parts" />
          <button type="submit" aria-label="Search"><Search size={21} aria-hidden /></button>
        </form>
      </div>
    </div>
  );
}
