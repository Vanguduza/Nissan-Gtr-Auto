"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import styles from "@/components/account.module.css";
import {
  fetchStoresInsights,
  listActiveWarehouses,
  type StoresInsightsResult,
} from "@/lib/staff-stores-insights";
import { requireSession } from "@/lib/customer-storefront";
import { createWebClient } from "@/lib/supabase";
import { SpecialistFollowup } from "./specialist-followup";
import { WarehouseAiReport } from "./warehouse-ai-report";
import { BiExplorer } from "./bi-explorer";

type Boot =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | { kind: "ready" };

export function StaffStoresInsightsPanel() {
  const [boot, setBoot] = useState<Boot>({ kind: "loading" });
  const [warehouses, setWarehouses] = useState<
    { id: string; code: string; name: string }[]
  >([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [includeDirectives, setIncludeDirectives] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<StoresInsightsResult | null>(null);

  const bootSession = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setBoot({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }
    const session = await requireSession(client);
    if (!session.ok) {
      setBoot({ kind: "auth" });
      return;
    }
    const wh = await listActiveWarehouses(client);
    if (!wh.ok) {
      setBoot({ kind: "error", message: wh.error });
      return;
    }
    setWarehouses(wh.data);
    if (wh.data[0]) setWarehouseId(wh.data[0].id);
    setBoot({ kind: "ready" });
  }, []);

  useEffect(() => {
    void bootSession();
  }, [bootSession]);

  async function onLoad(e?: FormEvent) {
    e?.preventDefault();
    const client = createWebClient();
    if (!client || !warehouseId) return;

    setBusy(true);
    setResult(null);
    setMessage(null);
    const res = await fetchStoresInsights(client, {
      warehouseId,
      includeDirectives,
    });
    setBusy(false);

    if (!res.ok) {
      setResult(null);
      setMessage(res.error);
      return;
    }

    setResult(res.data);
    if (res.data.numericOnly && includeDirectives) {
      setMessage(
        res.data.error === "gemini_unavailable"
          ? "AI advice is unavailable. The stock review is still available."
          : res.data.error
            ? `Directives unavailable: ${res.data.error}`
            : "AI advice was not returned. The stock review is still available.",
      );
    } else {
      setMessage(null);
    }
  }

  if (boot.kind === "loading") {
    return <p className={styles.muted}>Loading warehouse insights…</p>;
  }
  if (boot.kind === "auth") {
    return (
      <p className={styles.lede}>
        <Link href="/login">Sign in</Link> with warehouse, finance, or admin
        staff.
      </p>
    );
  }
  if (boot.kind === "error") {
    return <p className={styles.lede}>{boot.message}</p>;
  }

  return (
    <div className={styles.form}>
      <p className={styles.muted}>
        Review stock availability, sales-value groups and replenishment or promotion candidates. Purchase orders and discounts require staff confirmation.
      </p>

      <form onSubmit={onLoad}>
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Warehouse · run</legend>
          <div className={styles.formGrid}>
            <label className={styles.field}>
              Warehouse
              <select
                value={warehouseId}
                onChange={(e) => { setWarehouseId(e.target.value); setResult(null); }}
                disabled={busy || warehouses.length === 0}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.checkField}>
              <input
                type="checkbox"
                checked={includeDirectives}
                onChange={(e) => setIncludeDirectives(e.target.checked)}
                disabled={busy}
              />
              Include AI directives
            </label>
          </div>
          <div className={styles.formActions}>
            <button type="submit" className={styles.btn} disabled={busy}>
              {busy ? "Running…" : "Run insights"}
            </button>
            {message ? <p className={styles.formStatus}>{message}</p> : null}
          </div>
        </fieldset>
      </form>

      {result?.numericOnly && includeDirectives ? (
        <p className={styles.banner} role="status">
          Numeric only — AI directives unavailable
          {result.error ? ` (${result.error})` : ""}.
        </p>
      ) : null}

      {warehouseId?<BiExplorer key={warehouseId} scope="warehouse" warehouseId={warehouseId}/>:null}
      {result ? <WarehouseAiReport result={result} warehouseId={warehouseId} /> : null}
      {result?.kpis && typeof result.kpis.period_from === "string" && typeof result.kpis.period_to === "string" ? <SpecialistFollowup key={`${warehouseId}-${result.kpis.period_from}-${result.kpis.period_to}`} scope="warehouse" showExplorer={false} warehouseId={warehouseId} from={result.kpis.period_from} to={result.kpis.period_to}/> : null}
    </div>
  );
}
