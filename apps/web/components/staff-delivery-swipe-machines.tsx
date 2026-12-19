"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import styles from "@/components/account.module.css";
import { createWebClient } from "@/lib/supabase";
import { ZW_SWIPE_PRESETS } from "@/lib/zw-swipe-presets";
import type { CardTerminalAdapterKey } from "@/lib/pos/types";

type DeliveryTerminalRow = {
  id: string;
  code: string;
  label: string;
  acquirer_name: string | null;
  external_terminal_id: string | null;
  adapter_key: string;
  adapter_config: Record<string, string> | null;
  device_id: string | null;
  is_active: boolean;
  allow_delivery: boolean;
};

type DynamicRpcClient = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
};

export function StaffDeliverySwipeMachines() {
  const [rows, setRows] = useState<DeliveryTerminalRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [presetId, setPresetId] = useState(ZW_SWIPE_PRESETS[0].id);
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [acquirerName, setAcquirerName] = useState(ZW_SWIPE_PRESETS[0].acquirerName);
  const [terminalId, setTerminalId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [adapterKey, setAdapterKey] = useState<CardTerminalAdapterKey>(ZW_SWIPE_PRESETS[0].adapterKey);
  const [terminalModel, setTerminalModel] = useState(ZW_SWIPE_PRESETS[0].terminalModel);
  const [packageName, setPackageName] = useState("");
  const [purchaseAction, setPurchaseAction] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setLoading(false);
      return;
    }
    const { data, error } = await (client as unknown as DynamicRpcClient).rpc(
      "list_pos_card_terminals",
      { p_warehouse_id: null, p_device_id: null },
    );
    if (!error && Array.isArray(data)) {
      setRows(data as DeliveryTerminalRow[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function onPresetChange(nextId: string) {
    setPresetId(nextId);
    const preset = ZW_SWIPE_PRESETS.find((p) => p.id === nextId);
    if (!preset) return;
    setAcquirerName(preset.acquirerName);
    setAdapterKey(preset.adapterKey);
    setTerminalModel(preset.terminalModel);
    if (!label.trim()) setLabel(`${preset.acquirerName} Swipe`);
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const rpcClient = client as unknown as DynamicRpcClient;
    const config: Record<string, string> =
      adapterKey === "android_intent_v1"
        ? {
            package_name: packageName.trim(),
            purchase_action: purchaseAction.trim(),
            connection_mode: "android_intent",
            supported_schemes: "ZimSwitch,Visa,Mastercard",
          }
        : {
            connection_mode: "bluetooth_or_standalone",
            terminal_model: terminalModel.trim(),
            supported_schemes: "ZimSwitch,Visa,Mastercard",
          };
    const res = await rpcClient.rpc("upsert_pos_card_terminal", {
      p_id: null,
      p_code: code.trim(),
      p_label: label.trim(),
      p_acquirer_name: acquirerName.trim() || null,
      p_external_terminal_id: terminalId.trim() || null,
      p_adapter_key: adapterKey,
      p_adapter_config: config,
      p_warehouse_id: null,
      p_device_id: deviceId.trim() || null,
      p_is_active: true,
    });
    if (res.error || typeof res.data !== "string") {
      setBusy(false);
      setMessage(
        res.error?.message.includes("admin")
          ? "Only an admin can add or pair delivery swipe machines."
          : res.error?.message ?? "Could not save swipe machine.",
      );
      return;
    }
    const enableRes = await rpcClient.rpc("set_pos_card_terminal_delivery_enabled", {
      p_terminal_id: res.data,
      p_enabled: true,
    });
    setBusy(false);
    if (enableRes.error) {
      setMessage(`Saved, but could not enable for delivery: ${enableRes.error.message}`);
      return;
    }
    setCode("");
    setLabel("");
    setTerminalId("");
    setDeviceId("");
    setMessage("Swipe machine saved and enabled for Pay on Delivery. Pair it on the driver phone under Proof of delivery -> Payment.");
    await load();
  }

  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>6 · Delivery swipe machines (Zimbabwe Cash &amp; Card on Delivery)</legend>
      <p className={styles.muted} style={{ marginBottom: "0.75rem" }}>
        Pair portable ZimSwitch / Visa / Mastercard bank swipe machines (CBZ, Stanbic, Steward, FBC, Nedbank, Ecobank, ZB, BancABC, NMB, POSB) with driver Android phones for Card on Delivery.
      </p>
      {loading ? (
        <p className={styles.muted}>Loading swipe machines…</p>
      ) : rows.length === 0 ? (
        <p className={styles.muted}>No swipe machines configured yet.</p>
      ) : (
        <ul className={styles.list} style={{ marginBottom: "1rem" }}>
          {rows.map((r) => (
            <li key={r.id}>
              <strong>{r.label}</strong> ({r.code}) · {r.acquirer_name ?? "ZimSwitch"}
              {" · "}
              {r.adapter_key === "zw_paired_terminal_v1" ? "Standalone / Bluetooth swipe" : "Android SmartPOS Intent"}
              {r.allow_delivery ? " · delivery enabled" : " · counter only"}
              {r.device_id ? ` · driver phone ${r.device_id}` : ""}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void onSave(e)}>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            Bank / swipe machine preset
            <select value={presetId} onChange={(e) => onPresetChange(e.target.value)} disabled={busy}>
              {ZW_SWIPE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Unique code
            <input type="text" required value={code} onChange={(e) => setCode(e.target.value)} placeholder="ZW-CBZ-01" disabled={busy} />
          </label>
          <label className={styles.field}>
            Label shown to driver
            <input type="text" required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="CBZ Delivery Swipe 1" disabled={busy} />
          </label>
          <label className={styles.field}>
            Bank / acquirer
            <input type="text" value={acquirerName} onChange={(e) => setAcquirerName(e.target.value)} disabled={busy} />
          </label>
          <label className={styles.field}>
            Bank Terminal ID (TID)
            <input type="text" value={terminalId} onChange={(e) => setTerminalId(e.target.value)} placeholder="Optional TID from bank" disabled={busy} />
          </label>
          <label className={styles.field}>
            Driver phone ID (shown in Driver app)
            <input type="text" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} placeholder="Android device ID" disabled={busy} />
          </label>
          {adapterKey === "android_intent_v1" ? (
            <>
              <label className={styles.field}>
                SmartPOS app package
                <input type="text" required value={packageName} onChange={(e) => setPackageName(e.target.value)} placeholder="zw.co.bank.pos" disabled={busy} />
              </label>
              <label className={styles.field}>
                Purchase intent action
                <input type="text" required value={purchaseAction} onChange={(e) => setPurchaseAction(e.target.value)} placeholder="zw.co.bank.pos.SALE" disabled={busy} />
              </label>
            </>
          ) : (
            <label className={styles.field}>
              Terminal model
              <input type="text" value={terminalModel} onChange={(e) => setTerminalModel(e.target.value)} disabled={busy} />
            </label>
          )}
        </div>
        <div className={styles.formActions} style={{ marginTop: "0.85rem" }}>
          <button type="submit" className={styles.btn} disabled={busy}>
            {busy ? "Saving…" : "Save & enable delivery swipe machine"}
          </button>
        </div>
      </form>
      {message ? (
        <p className={styles.formStatus} role="status">
          {message}
        </p>
      ) : null}
    </fieldset>
  );
}
