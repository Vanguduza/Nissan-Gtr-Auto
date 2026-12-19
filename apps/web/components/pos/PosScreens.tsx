"use client";

import { ArrowLeft, Building2, Car, FileText, Pause, Pin, Play, Search, Send, User } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { epcBox, sameOem, selectEpcVariant } from "@/lib/pos/epc";
import { formatMoney } from "@/lib/pos/money";
import { createWebClient } from "@/lib/supabase";
import { downloadQuotationPdf } from "@/lib/quotation-pdf";
import { useStaffAuth } from "@/components/staff-auth-context";
import type {
  CustomerInput,
  EpcDiagram,
  EpcDiagramPart,
  EpcDiagramRef,
  EpcSection,
  GarageVehicle,
  ParkedCart,
  PosCustomer,
  Quotation,
  VehicleVariant,
} from "@/lib/pos/types";
import type { PosStore } from "@/lib/pos/use-pos";
import { PickupList, ResolveList } from "./RecoveryScreen";
import { FulfillmentList } from "./FulfillmentPanels";
import styles from "./pos.module.css";
import { EpcGalleryCard } from "./EpcGallery";
import { EpcModelDirectory } from "@/components/epc/epc-model-directory";

const EMPTY_CUSTOMER: CustomerInput = {
  kind: "individual",
  displayName: "",
  businessName: null,
  email: null,
  phoneE164: null,
  whatsappE164: null,
};

export function Segment<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className={styles.segment} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          className={`${styles.segmentItem} ${value === o.id ? styles.segmentActive : ""}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("en-ZW", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
}

// ───────── Customer ─────────
export function CustomerScreen({ pos }: { pos: PosStore }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosCustomer[]>([]);
  const [editing, setEditing] = useState<{ id: string | null; input: CustomerInput } | null>(null);
  const [selected, setSelected] = useState<PosCustomer | null>(null);
  const [garage, setGarage] = useState<GarageVehicle[]>([]);

  const search = useCallback(async () => {
    const res = await pos.gateway.searchCustomers(query);
    if (res.ok) setResults(res.data);
  }, [pos.gateway, query]);

  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected) return setGarage([]);
    void pos.gateway.listGarage(selected.id).then((r) => r.ok && setGarage(r.data));
  }, [selected, pos.gateway, pos.notice]);

  const field = (k: keyof CustomerInput, label: string, type = "text") =>
    editing ? (
      <label className={styles.field}>
        <span className={styles.fieldLabel}>{label}</span>
        <input
          className={styles.input}
          type={type}
          value={(editing.input[k] as string | null) ?? ""}
          onChange={(e) => setEditing({ ...editing, input: { ...editing.input, [k]: e.target.value || null } })}
        />
      </label>
    ) : null;

  return (
    <div className={styles.screenGrid}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>Customer</h2>
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <input className={styles.input} style={{ flex: 1 }} placeholder="Name, business, email or phone" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search customers" />
          <button type="submit" className={`${styles.softButton} ${styles.inlineButton}`}>
            <Search size={16} aria-hidden /> Search
          </button>
          <button type="button" className={styles.primaryButton} onClick={() => setEditing({ id: null, input: EMPTY_CUSTOMER })}>
            New customer
          </button>
        </form>
        <div className={styles.list}>
          {results.length === 0 ? <div className={styles.emptyCard}>No customers match.</div> : null}
          {results.map((c) => (
            <div key={c.id} className={`${styles.listRow} ${selected?.id === c.id ? styles.listRowSelected : ""}`}>
              <button type="button" style={{ all: "unset", cursor: "pointer" }} onClick={() => setSelected(c)}>
                <div className={styles.listTitle}>
                  {c.kind === "business" ? <Building2 size={14} aria-hidden /> : <User size={14} aria-hidden />} {c.businessName || c.displayName}
                </div>
                <div className={styles.muted}>{[c.businessName ? c.displayName : null, c.phoneE164, c.email].filter(Boolean).join(" · ")}</div>
              </button>
              <div className={styles.row}>
                <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setEditing({ id: c.id, input: { ...c } })}>
                  Edit
                </button>
                <button type="button" className={styles.primaryButton} onClick={() => { setSelected(c); void pos.selectCustomer(c); }}>
                  Add to sale
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={styles.panel}>
        {editing ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const saved = await pos.saveCustomer(editing.input, editing.id);
              if (saved) {
                setEditing(null);
                setSelected(saved);
                void search();
              }
            }}
          >
            <h2 className={styles.panelTitle}>{editing.id ? "Edit customer" : "New customer"}</h2>
            <Segment
              label="Customer type"
              value={editing.input.kind}
              options={[
                { id: "individual", label: "Individual" },
                { id: "business", label: "Business" },
              ]}
              onChange={(kind) => setEditing({ ...editing, input: { ...editing.input, kind } })}
            />
            <div className={styles.formGrid}>
              {field("displayName", editing.input.kind === "business" ? "Contact name" : "Full name")}
              {editing.input.kind === "business" ? field("businessName", "Business name") : null}
              {field("phoneE164", "Phone (+263…)", "tel")}
              {field("whatsappE164", "WhatsApp (+263…)", "tel")}
              {field("email", "Email", "email")}
            </div>
            <div className={styles.rowEnd}>
              <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="submit" className={styles.primaryButton} disabled={!editing.input.displayName.trim()}>
                Save customer
              </button>
            </div>
          </form>
        ) : (
          <>
            <h2 className={styles.panelTitle}>Garage</h2>
            {selected ? (
              <>
                <p className={styles.muted}>{selected.businessName || selected.displayName}</p>
                <div className={styles.list}>
                  {garage.length === 0 ? <div className={styles.emptyCard}>No vehicles saved yet.</div> : null}
                  {garage.map((g) => (
                    <div key={g.id} className={styles.listRow}>
                      <span>
                        <div className={styles.listTitle}>
                          <Car size={14} aria-hidden /> {g.model} {g.chassisCode}
                        </div>
                        <div className={styles.muted}>{g.engine ?? "Engine not set"}</div>
                      </span>
                      <button
                        type="button"
                        className={`${styles.softButton} ${styles.inlineButton}`}
                        onClick={() => void pos.applyVehicle({ modelSlug: g.modelSlug, chassisCode: g.chassisCode, engineCode: g.engine })}
                      >
                        Shop for this
                      </button>
                    </div>
                  ))}
                </div>
                <div className={styles.rowEnd}>
                  <button
                    type="button"
                    className={`${styles.softButton} ${styles.inlineButton}`}
                    disabled={!pos.vehicle || pos.cart?.customerId !== selected.id}
                    title={!pos.vehicle ? "Choose a vehicle in the header first" : pos.cart?.customerId !== selected.id ? "Add this customer to the sale first" : ""}
                    onClick={() => void pos.addVehicleToGarage()}
                  >
                    Save current vehicle to garage
                  </button>
                </div>
              </>
            ) : (
              <div className={styles.emptyCard}>Select a customer to see their vehicles.</div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

// ───────── Quick Sale ─────────
export function QuickSaleScreen({ pos, onQuote }: { pos: PosStore; onQuote: () => void }) {
  const [percent, setPercent] = useState("");
  const [discountMode, setDiscountMode] = useState<"percent" | "amount">("percent");
  const [overrideLine, setOverrideLine] = useState("");
  const [overridePrice, setOverridePrice] = useState("");
  const lines = pos.cart?.lines ?? [];
  const locked = lines.length > 0;
  const eligible = lines.filter((l) => !l.isCoreCharge).reduce((sum, l) => sum + l.lineTotal, 0);
  const value = Number(percent);
  const validDiscount = Number.isFinite(value) && value > 0 && eligible > 0 && (discountMode === "percent" ? value <= 100 : value <= eligible && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001);

  return (
    <div className={styles.screenGrid}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>Sale setup</h2>
        <p className={styles.muted}>{locked ? "Locked while parts are on the sale." : "Applies to the next part added."}</p>
        <div className={styles.list}>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>Warehouse</span>
            <Segment
              label="Warehouse"
              value={pos.setup.warehouseId ?? ""}
              options={pos.warehouses.map((w) => ({ id: w.id, label: `${w.code} · ${w.name}` }))}
              onChange={(warehouseId) => pos.changeSetup({ warehouseId })}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>Currency</span>
            <Segment
              label="Currency"
              value={pos.setup.currency}
              options={[
                { id: "USD", label: "US$" },
                { id: "ZIG", label: "ZiG" },
              ]}
              onChange={(currency) => pos.changeSetup({ currency })}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>Fulfilment</span>
            <Segment
              label="Fulfilment"
              value={pos.setup.fulfillmentMode}
              options={[
                { id: "immediate", label: "Collect now" },
                { id: "dispatch", label: "Dispatch" },
              ]}
              onChange={(fulfillmentMode) => pos.changeSetup({ fulfillmentMode })}
            />
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>Sale actions</h2>
        <p className={styles.muted}>Discounts, price overrides and voids need a reason. A manager signs in when the shop's approval policy asks for one.</p>
        <Segment label="Discount type" value={discountMode} options={[{ id: "percent", label: "Percentage" }, { id: "amount", label: "Fixed amount" }]} onChange={(mode) => { setDiscountMode(mode); setPercent(""); }} />
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>{discountMode === "percent" ? "Discount %" : `Discount amount (${pos.currency})`}</span>
            <input className={styles.input} type="number" min={0} max={discountMode === "percent" ? 100 : eligible} step="0.01" value={percent} onChange={(e) => setPercent(e.target.value)} />
          </label>
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} style={{ alignSelf: "flex-end" }}
            disabled={!locked || !validDiscount || pos.busy || !pos.online || Boolean(pos.checkout)}
            onClick={() => pos.requestManager({ kind: "discount", percent: discountMode === "percent" ? value : value / eligible * 100, ...(discountMode === "amount" ? { fixedAmount: value } : {}) })}>
            Apply discount
          </button>
        </div>
        <p className={styles.muted}>Discountable subtotal: {formatMoney(eligible, pos.currency)}. Core charges are excluded.</p>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Line</span>
            <select className={styles.input} value={overrideLine} onChange={(e) => setOverrideLine(e.target.value)}>
              <option value="">Choose a line</option>
              {lines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({formatMoney(l.unitPrice, pos.currency)})
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>New unit price</span>
            <input className={styles.input} type="number" min={0} step="0.01" value={overridePrice} onChange={(e) => setOverridePrice(e.target.value)} />
          </label>
        </div>
        <div className={styles.rowEnd}>
          <button
            type="button"
            className={`${styles.softButton} ${styles.inlineButton}`}
            disabled={!overrideLine || !(Number(overridePrice) >= 0) || overridePrice === ""}
            onClick={() => {
              const line = lines.find((l) => l.id === overrideLine);
              if (line) pos.requestManager({ kind: "override", lineId: line.id, lineName: line.name, unitPrice: Number(overridePrice) });
            }}
          >
            Override price
          </button>
        </div>
        <div className={styles.rowEnd}>
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} disabled={!locked} onClick={() => void pos.parkCurrent()}>
            <Pause size={16} aria-hidden /> Park sale
          </button>
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} disabled={!locked} onClick={onQuote}>
            <FileText size={16} aria-hidden /> Create quotation
          </button>
          <button type="button" className={styles.primaryButton} disabled={!locked} onClick={() => pos.requestManager({ kind: "void" })}>
            Void sale
          </button>
        </div>
      </section>
    </div>
  );
}

// ───────── Orders: parked sales + quotations ─────────
export function OrdersScreen({ pos }: { pos: PosStore }) {
  const [tab, setTab] = useState<"parked" | "quotes" | "pickup" | "collections" | "resolve">("parked");
  const [parked, setParked] = useState<ParkedCart[]>([]);
  const [quotes, setQuotes] = useState<Quotation[]>([]);
  const [sending, setSending] = useState<{ id: string; channel: "email" | "sms" | "whatsapp"; contact: string } | null>(null);

  const [downloading, setDownloading] = useState<string>();
  const [quotationError, setQuotationError] = useState<string>();
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessNotice, setAccessNotice] = useState<string>();
  const staff = useStaffAuth();
  const canShare = staff?.roles.some((role) => role === "admin" || role === "sales");

  async function updateAccountAccess(quote: Quotation, share: boolean) {
    const client = createWebClient();
    if (!client) return;
    setAccessBusy(true);
    setAccessNotice(undefined);
    setQuotationError(undefined);
    try {
      const { data, error } = await client.rpc("set_gtr_quotation_account_access", {
        p_quotation_id: quote.id,
        p_share: share,
      });
      if (error || data !== true) throw new Error("Account access update failed");
      setAccessNotice(share
        ? "Quotation available in the verified customer's account."
        : "Customer account access removed.");
    } catch {
      setQuotationError(share
        ? "Could not share this quotation. Check that it is current and assigned to a verified customer."
        : "Could not remove access. Try again.");
    } finally {
      setAccessBusy(false);
    }
  }

  async function downloadQuotation(quotation: Quotation) {
    setDownloading(quotation.id);
    setQuotationError(undefined);
    try {
      await downloadQuotationPdf(quotation.id, quotation.documentNumber, "quotation");
    } catch {
      setQuotationError("The quotation PDF is unavailable. Check your access and try again.");
    } finally {
      setDownloading(undefined);
    }
  }

  const load = useCallback(async () => {
    const [p, q] = await Promise.all([pos.gateway.listParked(), pos.gateway.listQuotations()]);
    if (p.ok) setParked(p.data);
    if (q.ok) setQuotes(q.data);
  }, [pos.gateway]);

  useEffect(() => {
    void load();
  }, [load, pos.notice, pos.cart?.id]);

  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <h2 className={styles.panelTitle}>Orders</h2>
        <Segment
          label="Orders view"
          value={tab}
          options={[
            { id: "parked", label: `Parked (${parked.length})` },
            { id: "quotes", label: `Quotations (${quotes.length})` },
            { id: "pickup", label: "Ready for pickup" },
            { id: "collections", label: "Collections & transfers" },
            { id: "resolve", label: "Payments to resolve" },
          ]}
          onChange={setTab}
        />
      </div>
      {tab === "quotes" && quotationError && <p role="alert">{quotationError}</p>}
      {tab === "quotes" && accessNotice && <p role="status">{accessNotice}</p>}
      <div className={styles.list}>
        {tab === "pickup" ? (
          <PickupList pos={pos} />
        ) : tab === "collections" ? (
          <FulfillmentList pos={pos} />
        ) : tab === "resolve" ? (
          <ResolveList pos={pos} />
        ) : tab === "parked" ? (
          parked.length === 0 ? (
            <div className={styles.emptyCard}>No parked sales.</div>
          ) : (
            parked.map((c) => (
              <div key={c.id} className={styles.listRow}>
                <span>
                  <div className={styles.listTitle}>{c.documentNumber ?? "Parked sale"}</div>
                  <div className={styles.muted}>
                    {c.lineCount} line{c.lineCount === 1 ? "" : "s"} · {formatMoney(c.total, c.currency)} · {when(c.updatedAt)}
                  </div>
                </span>
                <button type="button" className={styles.primaryButton} onClick={() => void pos.resume(c.id)}>
                  <Play size={16} aria-hidden /> Resume
                </button>
              </div>
            ))
          )
        ) : quotes.length === 0 ? (
          <div className={styles.emptyCard}>No quotations yet. Create one from Quick Sale.</div>
        ) : (
          quotes.map((q) => (
            <div key={q.id} className={styles.listRow}>
              <span>
                <div className={styles.listTitle}>
                  {q.documentNumber ?? "Quotation"} <span className={styles.badge}>{q.status}</span>
                </div>
                <div className={styles.muted}>
                  {q.lineCount} line{q.lineCount === 1 ? "" : "s"} · {formatMoney(q.total, q.currency)}
                  {q.validUntil ? ` · valid until ${q.validUntil}` : ""}
                  {q.sentChannel ? ` · dispatch recorded via ${q.sentChannel}` : ""}
                </div>
                {canShare && <details>
                  <summary>Customer account access</summary>
                  <div className={styles.row}>
                    <button type="button" className={styles.softButton}
                      disabled={accessBusy || (q.status !== "issued" && q.status !== "sent")}
                      onClick={() => void updateAccountAccess(q, true)}>
                      Share in customer account
                    </button>
                    <button type="button" className={styles.softButton} disabled={accessBusy}
                      onClick={() => void updateAccountAccess(q, false)}>
                      Remove customer access
                    </button>
                  </div>
                </details>}
                {sending?.id === q.id ? (
                  <form
                    className={styles.row}
                    style={{ marginTop: 8 }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setQuotationError(undefined);
                      const res = await pos.gateway.sendQuotation(q.id, sending.channel, sending.contact.trim() || null);
                      if (res.ok) {
                        setSending(null);
                        void load();
                      } else {
                        setQuotationError(res.error);
                      }
                    }}
                  >
                    <Segment
                      label="Channel"
                      value={sending.channel}
                      options={[
                        { id: "whatsapp", label: "WhatsApp" },
                        { id: "sms", label: "SMS" },
                        { id: "email", label: "Email" },
                      ]}
                      onChange={(channel) => setSending({ ...sending, channel })}
                    />
                    <input className={styles.input} placeholder="Contact used" required value={sending.contact} onChange={(e) => setSending({ ...sending, contact: e.target.value })} />
                    <button type="submit" className={styles.primaryButton}>
                      Record dispatch
                    </button>
                  </form>
                ) : null}
              </span>
              <div className={styles.row}>
                <button
                  type="button"
                  className={`${styles.softButton} ${styles.inlineButton}`}
                  disabled={Boolean(downloading)}
                  aria-label={`Download quotation PDF ${q.documentNumber ?? ""}`.trim()}
                  onClick={() => void downloadQuotation(q)}
                >
                  <FileText size={16} aria-hidden /> {downloading === q.id ? "Downloading…" : "Download PDF"}
                </button>
                <button
                  type="button"
                  className={`${styles.softButton} ${styles.inlineButton}`}
                  disabled={q.status === "converted" || q.status === "cancelled" || q.status === "expired"}
                  onClick={() => setSending({ id: q.id, channel: "whatsapp", contact: "" })}
                >
                  <Send size={16} aria-hidden /> Record dispatch
                </button>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={q.status === "converted" || q.status === "cancelled" || q.status === "expired"}
                  onClick={() => void pos.convertQuote(q.id)}
                >
                  Convert to sale
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

// ───────── EPC Browse (Nissan: model → variant → section → diagram → parts) ─────────
export function EpcScreen({ pos }: { pos: PosStore }) {
  const model = pos.modelSlug;
  const [variants, setVariants] = useState<VehicleVariant[]>([]);
  const [variant, setVariant] = useState<VehicleVariant | null>(null);
  const [sections, setSections] = useState<EpcSection[]>([]);
  const [section, setSection] = useState<EpcSection | null>(null);
  const [diagrams, setDiagrams] = useState<Array<{ section: EpcSection; ref: EpcDiagramRef }>>([]);
  const [diagram, setDiagram] = useState<EpcDiagram | null>(null);
  const [filter, setFilter] = useState("");
  const [diagramQuery, setDiagramQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [stock, setStock] = useState<Record<string, import("@/lib/pos/types").PosPart | null>>({});
  const requestVersion = useRef(0);
  const vehicle = pos.vehicle;
  const [active, setActive] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  /** Why the live catalogue could not show this level (fail closed, never fixture data). */
  const [epcError, setEpcError] = useState<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const boxes = useMemo(() => {
    if (!diagram) return [];
    // Pixel callouts are in source-image pixels: the stored size wins, else the loaded image's.
    const w = diagram.width ?? natural?.w;
    const h = diagram.height ?? natural?.h;
    return diagram.hotspots.flatMap((spot, i) => {
      const box = epcBox(spot, w, h);
      return box ? [{ h: spot, box, n: i + 1 }] : [];
    });
  }, [diagram, natural]);
  const callouts = useMemo(() => {
    const m = new Map<string, number>();
    diagram?.hotspots.forEach((h, i) => {
      const k = h.oem.trim().toUpperCase();
      if (!m.has(k)) m.set(k, i + 1);
    });
    return m;
  }, [diagram]);
  const select = (oem: string, fromDiagram: boolean) => {
    const next = sameOem(active, oem) ? null : oem;
    setActive(next);
    if (next && fromDiagram) rowRefs.current[next.trim().toUpperCase()]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const modelName = pos.models.find((m) => m.slug === model)?.name ?? "";

  // The sale cascade is the single vehicle authority. Keep exact variant identity
  // when a chassis/engine combination has multiple published regional variants.
  useEffect(() => {
    let cancelled = false;
    requestVersion.current++;
    setVariants([]);
    setVariant(null);
    setSections([]);
    setDiagrams([]);
    setDiagram(null);
    setSection(null);
    setFilter("");
    setEpcError(null);
    if (!model) { setLoading(false); return; }
    setLoading(true);
    void pos.gateway.listEpcVariants(model).then((r) => {
      if (cancelled) return;
      setLoading(false);
      if (!r.ok) { setEpcError(r.error); return; }
      setVariants(r.data);
      const selected = selectEpcVariant(r.data, pos.chassisCode, pos.engineCode, pos.epcSelection.variantId);
      if (selected) {
        setVariant(selected);
        if (pos.epcSelection.variantId !== selected.slug) pos.setEpcSelection({ variantId: selected.slug, diagramId: null, sectionId: null, filter: "", query: "" });
      }
      else if (pos.chassisCode && (pos.engineCode || !r.data.some(v => v.chassisCode === pos.chassisCode && v.engineCode))) setEpcError("No exact published variant for the selected sale vehicle. Choose the matching variant below.");
    }).catch(() => { if (!cancelled) { setLoading(false); setEpcError("Could not load vehicle variants."); } });
    return () => { cancelled = true; };
  }, [model, pos.chassisCode, pos.engineCode, pos.gateway, retry, pos.epcSelection.variantId]);

  useEffect(() => {
    let cancelled = false;
    requestVersion.current++;
    setSections([]);
    setDiagrams([]);
    setSection(null);
    setDiagram(null);
    setEpcError(null);
    setFilter("");
    if (!variant) return;
    const current = variant;
    setLoading(true);
    void (async () => {
      const res = await pos.gateway.listEpcSections(model, current.slug);
      if (cancelled) return;
      if (!res.ok) { setEpcError(res.error); setLoading(false); return; }
      setSections(res.data);
      const failures: string[] = [];
      const collected: Array<{ section: EpcSection; ref: EpcDiagramRef }> = [];
      // Use existing section API with bounded parallelism and incremental display.
      for (let offset = 0; offset < res.data.length && !cancelled; offset += 3) {
        const page = await Promise.all(res.data.slice(offset, offset + 3).map(async (s) => ({ section: s, result: await pos.gateway.listEpcDiagrams(model, current.slug, s.slug) })));
        if (cancelled) return;
        for (const entry of page) {
          if (entry.result.ok) collected.push(...entry.result.data.map((ref) => ({ section: entry.section, ref })));
          else failures.push(entry.section.name);
        }
        setDiagrams([...collected]);
      }
      if (!cancelled) {
        setLoading(false);
        if (failures.length) setEpcError("Some categories could not load: " + failures.join(", "));
      }
    })().catch(() => { if (!cancelled) { setLoading(false); setEpcError("Could not load catalogue diagrams."); } });
    return () => { cancelled = true; };
  }, [variant, model, pos.gateway, retry]);

  const openVariant = (v: VehicleVariant) => {
    pos.setEpcSelection({ variantId: v.slug, diagramId: null, sectionId: null, query: "", filter: "" });
    pos.selectGeneration(v.chassisCode);
    pos.selectEngine(v.engineCode ?? "");
    setVariant(v);
  };
  const openDiagram = useCallback(async (d: EpcDiagramRef, s: EpcSection) => {
    if (!variant) return;
    const version = ++requestVersion.current;
    setEpcError(null);
    setStock({});
    setLoading(true);
    setSection(s);
    const r = await pos.gateway.getEpcDiagram(model, variant.slug, s.slug, d).catch(() => ({ ok: false as const, error: "Could not load diagram." }));
    if (version !== requestVersion.current) return;
    setLoading(false);
    if (!r.ok) { setEpcError(r.error); return; }
    setNatural(null);
    setImageFailed(false);
    setActive(null);
    setDiagram(r.data);
    pos.setEpcSelection((old) => ({ ...old, variantId: variant.slug, diagramId: d.slug, sectionId: s.slug }));
  }, [variant, model, pos.gateway, pos.setEpcSelection]);
  // Restore a selected diagram after remount, using fresh signed image URLs.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !variant) return;
    const saved = pos.epcSelection;
    if (saved.variantId !== variant.slug) return;
    setFilter(saved.filter);
    setDiagramQuery(saved.query);
    const found = diagrams.find((entry) => entry.ref.slug === saved.diagramId && entry.section.slug === saved.sectionId);
    if (found) { restored.current = true; void openDiagram(found.ref, found.section); }
    else if (!saved.diagramId || !loading) restored.current = true;
  }, [variant, diagrams, loading, pos.epcSelection, openDiagram]);

  useEffect(() => {
    if (!diagram || !pos.online) return;
    let cancelled = false;
    setStock({});
    const parts = diagram.parts;
    void (async () => {
      for (let i = 0; i < parts.length && !cancelled; i += 4) {
        const batch = await Promise.all(parts.slice(i, i + 4).map(async (part) => {
          try {
            const res = await pos.gateway.searchParts(part.oemPartNumber, vehicle, pos.till?.warehouseId ?? pos.setup.warehouseId);
            const live = res.ok ? res.data.find((p) => sameOem(p.oemPartNumber, part.oemPartNumber) && p.stockItemId && p.price && p.saleableQty != null && p.saleableQty > 0) : undefined;
            if (!live?.stockItemId || !pos.till?.warehouseId) return [part.oemPartNumber, null] as const;
            const availability = await pos.gateway.listStockAvailability(live.stockItemId);
            const available = availability.ok ? availability.data.find((w) => w.warehouseId === pos.till?.warehouseId)?.available ?? 0 : 0;
            return [part.oemPartNumber, available > 0 ? { ...live, saleableQty: available } : null] as const;
          } catch { return [part.oemPartNumber, null] as const; }
        }));
        if (!cancelled) setStock((old) => ({ ...old, ...Object.fromEntries(batch) }));
      }
    })();
    return () => { cancelled = true; };
  }, [diagram, pos.gateway, pos.online, pos.till?.warehouseId, vehicle, pos.cart?.lines]);

  const addOem = async (part: EpcDiagramPart) => {
    const live = stock[part.oemPartNumber];
    if (live) await pos.addPart(live);
  };
  const shown = diagrams.filter(({ section: s, ref }) => (!filter || s.slug === filter) && (!diagramQuery.trim() || (ref.title + " " + s.name).toLowerCase().includes(diagramQuery.trim().toLowerCase())));

  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <h2 className={styles.panelTitle}>EPC Browse</h2>
        <select className={styles.input} value={model} onChange={(e) => void pos.selectModel(e.target.value)} aria-label="Model">
          <option value="">Choose model</option>
          {pos.models.map((m) => (
            <option key={m.slug} value={m.slug}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.epcCrumbs}>
        {model ? (
          <button
            type="button"
            className={styles.epcCrumbLink}
            onClick={() => {
              requestVersion.current++;
              setDiagram(null);
              setSection(null);
              setActive(null);
              setVariant(null);
              pos.clearVehicle();
            }}
          >
            Nissan
          </button>
        ) : (
          <span>Nissan</span>
        )}
        {modelName ? <span>› {modelName}</span> : null}
        {variant ? <span>› {variant.chassisCode} {variant.engineCode}</span> : null}
        {diagram ? <span>› {section?.name} › {diagram.title}</span> : null}
        {model ? <button type="button" className={`${styles.textLink} ${styles.statusDismiss}`} onClick={() => {
          requestVersion.current++;
          if (diagram) {
            setDiagram(null);
            setSection(null);
            setActive(null);
            pos.setEpcSelection((old) => ({ ...old, diagramId: null, sectionId: null }));
          } else if (variant) {
            setVariant(null);
            pos.selectGeneration("");
            pos.selectEngine("");
            pos.setEpcSelection({ variantId: null, diagramId: null, sectionId: null, filter: "", query: "" });
          } else {
            pos.clearVehicle();
            pos.setEpcSelection({ variantId: null, diagramId: null, sectionId: null, filter: "", query: "" });
          }
        }}><ArrowLeft size={14} aria-hidden /> Back</button> : null}
      </div>
      {epcError ? <div className={styles.emptyCard} role="alert">{epcError} <button type="button" className={styles.softButton} onClick={() => setRetry((n) => n + 1)}>Retry</button></div> : null}
      {loading ? <p role="status" className={styles.muted}>Loading catalogue…</p> : null}
      {!model ? (
        <EpcModelDirectory
          models={pos.models.map((m) => ({
            slug: m.slug,
            name: m.name,
            yearStart: m.yearStart,
            yearEnd: m.yearEnd,
            regions: m.regions ?? [],
            searchTokens: m.searchTokens,
          }))}
          loading={loading && pos.models.length === 0}
          scheme="light"
          idPrefix="pos-epc"
          onSelectModel={(slug) => void pos.selectModel(slug)}
        />
      ) : !variant ? (
        <div className={styles.tileGrid}>
          {variants.map((v) => <button key={v.slug} type="button" className={styles.category} onClick={() => openVariant(v)}>
            <Car size={26} strokeWidth={1.5} aria-hidden /><strong>{v.chassisCode}</strong><span className={styles.muted}>{v.engineCode} {v.yearLabel ? `· ${v.yearLabel}` : ""}</span>
          </button>)}
          {!loading && !epcError && !variants.length ? <p className={styles.emptyCard}>No published variants.</p> : null}
        </div>
      ) : !diagram ? (
        <>
          <div className={styles.epcVehicleSpecs}>
            <span><small>Model</small><strong>{modelName}</strong></span>
            <span><small>Chassis</small><strong>{variant.chassisCode}</strong></span>
            <span><small>Engine</small><strong>{variant.engineCode || "Not specified"}</strong></span>
            <span><small>Production / market</small><strong>{variant.yearLabel || "Not specified"}</strong></span>
          </div>
          <div className={styles.epcGalleryHeading}><h3>All diagrams <small>{diagrams.length}</small></h3>
            <input className={styles.input} aria-label="Search diagrams" placeholder="Search diagrams" value={diagramQuery} onChange={(e) => { setDiagramQuery(e.target.value); pos.setEpcSelection((old) => ({ ...old, query: e.target.value, variantId: variant.slug })); }} />
          </div>
          <div className={styles.epcFilterBar} aria-label="Diagram categories">
            <button type="button" aria-pressed={!filter} onClick={() => { setFilter(""); pos.setEpcSelection((old) => ({ ...old, filter: "" })); }}>All diagrams</button>
            {sections.map((s) => <button key={s.slug} type="button" aria-pressed={filter === s.slug} onClick={() => { setFilter(s.slug); pos.setEpcSelection((old) => ({ ...old, filter: s.slug, variantId: variant.slug })); }}>{s.name}</button>)}
          </div>
          {filter ? <button type="button" className={styles.textLink} onClick={() => { const s = sections.find((x) => x.slug === filter); if (s) void pos.pinCategory(s.name, s.name, "subcategory"); }}><Pin size={14} /> Pin category to Popular</button> : null}
          <div className={styles.epcGalleryGrid}>{shown.map(({section: s, ref}) => <EpcGalleryCard key={s.slug + ":" + ref.slug} gateway={pos.gateway} diagram={ref} category={s.name} onOpen={() => void openDiagram(ref, s)} />)}</div>
          {!loading && !shown.length ? <div className={styles.emptyCard}>{epcError ? "Catalogue could not be loaded." : "No diagrams match this selection."}</div> : null}
        </>
      ) : (
        <div className={styles.screenGrid} style={{ marginTop: 14 }}>
          <div className={styles.diagramWrap}>
            {diagram.imageUrl && !imageFailed ? (
              <>
                <div className={styles.diagramStage}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={diagram.imageUrl}
                    alt={diagram.title}
                    onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                    onError={() => setImageFailed(true)}
                  />
                  {boxes.map(({ h, box, n }) => (
                    <button
                      key={`${h.oem}-${n}`}
                      type="button"
                      aria-label={`Callout ${n}, part ${h.oem}`}
                      aria-pressed={sameOem(active, h.oem)}
                      className={`${styles.hotspot} ${sameOem(active, h.oem) ? styles.hotspotActive : ""}`}
                      style={{
                        left: `${box.left * 100}%`,
                        top: `${box.top * 100}%`,
                        width: `${box.width * 100}%`,
                        height: `${box.height * 100}%`,
                      }}
                      onClick={() => select(h.oem, true)}
                    >
                      <span className={styles.hotspotLabel}>{String(n).padStart(2, "0")}</span>
                    </button>
                  ))}
                </div>
                <p className={styles.diagramCaption}>
                  {boxes.length ? `${boxes.length} callout${boxes.length === 1 ? "" : "s"}. Tap one to find its part.` : "Match the reference numbers on the diagram to the Ref in the parts list."}
                </p>
              </>
            ) : (
              <div className={styles.diagramEmpty}>{diagram.notice ?? "Diagram image not available. The parts list still works."}</div>
            )}
          </div>
          <div className={styles.list} style={{ marginTop: 0 }}>
            {diagram.parts.length === 0 ? <div className={styles.emptyCard}>{diagram.notice ?? "No parts listed on this diagram."}</div> : null}
            {diagram.parts.map((p) => (
              <div
                key={p.oemPartNumber}
                ref={(el) => {
                  rowRefs.current[p.oemPartNumber.trim().toUpperCase()] = el;
                }}
                className={`${styles.listRow} ${styles.epcPartRow} ${sameOem(active, p.oemPartNumber) ? styles.listRowSelected : ""}`}
                onClick={() => select(p.oemPartNumber, false)}
                style={{ cursor: "pointer" }}
              >
                <span className={styles.calloutNo}>{callouts.get(p.oemPartNumber.trim().toUpperCase())?.toString().padStart(2, "0") ?? "–"}</span>
                <span style={{ minWidth: 0 }}>
                  <div className={styles.listTitle}>{p.name}</div>
                  <div className={styles.muted}>
                    {p.ref ? `Ref ${p.ref} · ` : ""}
                    {p.oemPartNumber}
                    {p.pnc ? ` · PNC ${p.pnc}` : ""}
                  </div>
                </span>
                <div className={styles.row}>
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label={`Pin ${p.name} to Popular`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void pos.pinPart({ stockItemId: null, oemPartNumber: p.oemPartNumber, name: p.name, price: null, saleableQty: null, imageUrl: null });
                    }}
                  >
                    <Pin size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={!pos.online || pos.busy || !stock[p.oemPartNumber]}
                    title={stock[p.oemPartNumber] ? "Add in-stock item" : "No verified stock at this till"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActive(p.oemPartNumber);
                      void addOem(p);
                    }}
                  >
                    Add
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
