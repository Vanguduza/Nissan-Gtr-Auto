"use client";

import { useEffect, useMemo, useState } from "react";
import { productImagePublicUrl } from "@/lib/catalog-product";
import {
  listStaffProductPages,
  type StaffProductPageRow,
} from "@/lib/staff-product-pages";
import {
  CATALOG_NISSAN_MODELS,
  modelArtworkDirectUrl,
} from "@/lib/storefront-model-art";
import { growthClient, type Campaign } from "@/lib/storefront-growth";
import { createWebClient } from "@/lib/supabase";
import { listVehicleMaster, VehicleCascade } from "@/lib/vehicle-catalog";
import styles from "./account.module.css";
import picker from "./staff-storefront-campaigns.module.css";

function localDate(s?: string) {
  if (!s) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

export function StaffStorefrontCampaigns({
  initialProducts = [],
}: {
  initialProducts?: StaffProductPageRow[];
}) {
  const [rows, setRows] = useState<Campaign[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [id, setId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [model, setModel] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [order, setOrder] = useState(0);
  const [enabled, setEnabled] = useState(true);

  // Product on promotion searchable selector.
  const [selectedProduct, setSelectedProduct] =
    useState<StaffProductPageRow | null>(null);
  const [productQuery, setProductQuery] = useState("");
  const [productResults, setProductResults] = useState<StaffProductPageRow[]>(
    initialProducts,
  );
  const [productOpen, setProductOpen] = useState(false);
  const [productThumbMap, setProductThumbMap] = useState<Record<string, string>>(
    {},
  );

  // Target model catalog suggestions.
  const [catalogModels, setCatalogModels] = useState<string[]>(() => [
    ...CATALOG_NISSAN_MODELS,
  ]);
  const [modelOpen, setModelOpen] = useState(false);

  async function refresh() {
    const c = createWebClient();
    if (!c) return;
    const r = await growthClient(c).rpc("list_staff_storefront_campaigns");
    if (r.error) setMessage(r.error.message);
    else setRows(Array.isArray(r.data) ? (r.data as Campaign[]) : []);
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    let active = true;
    const c = createWebClient();
    if (!c) return;
    const map: Record<string, string> = {};
    for (const row of initialProducts) {
      if (row.primary_image_path) {
        map[row.stock_item_id] = productImagePublicUrl(
          c,
          row.primary_image_path,
        );
      }
    }
    setProductThumbMap((prev) => ({ ...prev, ...map }));
    if (!productQuery.trim()) {
      setProductResults(initialProducts);
    }
    void listVehicleMaster(c)
      .then((res) => {
        if (!active || !res.ok) return;
        const fromDb = VehicleCascade.models(res.data, "Nissan");
        const merged = [...new Set([...CATALOG_NISSAN_MODELS, ...fromDb])].sort();
        setCatalogModels(merged);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [initialProducts, productQuery]);

  // Debounced product search against live catalog.
  useEffect(() => {
    const needle = productQuery.trim();
    const localFiltered = !needle
      ? initialProducts
      : initialProducts.filter(
          (r) =>
            r.catalog_title.toLowerCase().includes(needle.toLowerCase()) ||
            r.oem_part_number.toLowerCase().includes(needle.toLowerCase()),
        );
    setProductResults(localFiltered);
    if (!needle) return;
    let active = true;
    const timer = setTimeout(() => {
      const c = createWebClient();
      if (!c) return;
      void listStaffProductPages(c, needle)
        .then((res) => {
          if (!active || !res.ok) return;
          setProductResults(res.data);
          const nextThumbs: Record<string, string> = {};
          for (const row of res.data) {
            if (row.primary_image_path) {
              nextThumbs[row.stock_item_id] = productImagePublicUrl(
                c,
                row.primary_image_path,
              );
            }
          }
          setProductThumbMap((prev) => ({ ...prev, ...nextThumbs }));
        })
        .catch(() => {});
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [productQuery, initialProducts]);

  const modelSuggestions = useMemo(() => {
    const needle = model.trim().toLowerCase().replace(/^nissan\s+/, "");
    if (!needle) return catalogModels.slice(0, 12);
    return catalogModels
      .filter((m) => {
        const lower = m.toLowerCase();
        return (
          lower.includes(needle) ||
          lower.replace(/^nissan\s+/, "").includes(needle)
        );
      })
      .slice(0, 14);
  }, [catalogModels, model]);

  function resetForm() {
    setId(null);
    setSelectedProduct(null);
    setProductQuery("");
    setTitle("");
    setSubtitle("");
    setModel("");
    setStart("");
    setEnd("");
    setOrder(0);
    setEnabled(true);
    setMessage("");
  }

  function edit(c: Campaign) {
    setId(c.id);
    setTitle(c.title);
    setSubtitle(c.subtitle);
    setModel(c.target_model ?? "");
    setStart(localDate(c.starts_at));
    setEnd(localDate(c.ends_at));
    setOrder(c.display_order ?? 0);
    setEnabled(c.enabled ?? true);
    const match =
      initialProducts.find((p) => p.stock_item_id === c.stock_item_id) ?? null;
    setSelectedProduct(
      match ?? {
        stock_item_id: c.stock_item_id,
        oem_part_number: c.stock_item_id.slice(0, 8),
        catalog_title: "Selected product",
        unit_price: null,
        currency: "USD",
        qty_saleable: 0,
        discount_kind: "none",
        discount_value: 0,
        discount_description: null,
        primary_image_path: null,
        image_count: 0,
        pin_featured: false,
        pin_movers: false,
        pin_newest: false,
        pin_sort: 0,
      },
    );
    setProductQuery("");
    setProductOpen(false);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProduct) {
      setMessage("Search and select a product to put on promotion.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const c = createWebClient();
      if (!c) throw new Error("Unavailable");
      const r = await growthClient(c).rpc("save_staff_storefront_campaign", {
        p_id: id,
        p_title: title,
        p_subtitle: subtitle,
        p_stock_item_id: selectedProduct.stock_item_id,
        p_model: model.trim() || null,
        p_start: new Date(start).toISOString(),
        p_end: new Date(end).toISOString(),
        p_order: order,
        p_enabled: enabled,
      });
      if (r.error) throw new Error(r.error.message);
      await refresh();
      setMessage("Campaign saved");
    } catch (err) {
      setMessage(
        err instanceof Error ? err.message : "Unable to save campaign",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={picker.section}>
      <h2 className={picker.heading}>Scheduled storefront campaigns</h2>
      {rows.length > 0 ? (
        <ul className={picker.campaignList}>
          {rows.map((row) => (
            <li key={row.id} className={picker.campaignRow}>
              <span>
                <strong>{row.title}</strong>
                {row.target_model ? ` · ${row.target_model}` : ""}
                {" · "}
                {row.enabled ? "Enabled" : "Disabled"}
              </span>
              <button
                type="button"
                className={styles.btnGhost}
                onClick={() => edit(row)}
              >
                Edit
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <form className={styles.form} onSubmit={save}>
        <div className={styles.formActions}>
          <button type="button" className={styles.btnGhost} onClick={resetForm}>
            New campaign
          </button>
        </div>

        <div className={picker.pickerWrap}>
          <label className={styles.field}>
            Product on promotion
            <input
              type="search"
              placeholder="Search by product name or OEM part number…"
              value={productQuery}
              onFocus={() => setProductOpen(true)}
              onBlur={() => setTimeout(() => setProductOpen(false), 180)}
              onChange={(e) => {
                setProductQuery(e.target.value);
                setProductOpen(true);
              }}
            />
          </label>

          {selectedProduct ? (
            <div className={picker.selectedPill}>
              <div className={picker.selectedInfo}>
                {productThumbMap[selectedProduct.stock_item_id] ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={productThumbMap[selectedProduct.stock_item_id]}
                    alt=""
                    className={picker.optionThumb}
                  />
                ) : null}
                <span>
                  <strong>{selectedProduct.catalog_title}</strong>
                  {" · "}
                  <code>{selectedProduct.oem_part_number}</code>
                  {selectedProduct.unit_price != null
                    ? ` · ${selectedProduct.currency} ${Number(selectedProduct.unit_price).toFixed(2)}`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                className={picker.clearBtn}
                onClick={() => setSelectedProduct(null)}
              >
                Clear
              </button>
            </div>
          ) : null}

          {productOpen ? (
            <ul
              className={picker.dropdown}
              role="listbox"
              aria-label="Product suggestions"
            >
              {productResults.length === 0 ? (
                <li className={picker.emptyDrop}>No matching products found.</li>
              ) : (
                productResults.slice(0, 12).map((item) => (
                  <li key={item.stock_item_id} role="option" aria-selected={selectedProduct?.stock_item_id === item.stock_item_id}>
                    <button
                      type="button"
                      className={picker.optionBtn}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSelectedProduct(item);
                        setProductQuery("");
                        setProductOpen(false);
                      }}
                    >
                      {productThumbMap[item.stock_item_id] ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={productThumbMap[item.stock_item_id]}
                          alt=""
                          className={picker.optionThumb}
                        />
                      ) : null}
                      <span className={picker.optionMeta}>
                        <span className={picker.optionTitle}>
                          {item.catalog_title}
                        </span>
                        <span className={picker.optionSub}>
                          {item.oem_part_number}
                          {item.unit_price != null
                            ? ` · ${item.currency} ${Number(item.unit_price).toFixed(2)}`
                            : ""}
                          {` · Qty ${Number(item.qty_saleable)}`}
                        </span>
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>

        <label className={styles.field}>
          Title
          <input
            required
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className={styles.field}>
          Subtitle
          <input
            maxLength={160}
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
          />
        </label>

        <div className={picker.pickerWrap}>
          <label className={styles.field}>
            Target model (optional)
            <input
              maxLength={80}
              autoComplete="off"
              placeholder="Start typing e.g. Navara, X-Trail, March…"
              value={model}
              onFocus={() => setModelOpen(true)}
              onBlur={() => setTimeout(() => setModelOpen(false), 180)}
              onChange={(e) => {
                setModel(e.target.value);
                setModelOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setModelOpen(false);
                if (e.key === "Enter" && modelOpen && modelSuggestions.length === 1) {
                  e.preventDefault();
                  setModel(modelSuggestions[0]);
                  setModelOpen(false);
                }
              }}
            />
          </label>
          {modelOpen && modelSuggestions.length > 0 ? (
            <ul
              className={picker.dropdown}
              role="listbox"
              aria-label="Model suggestions"
            >
              {modelSuggestions.map((m) => {
                const hero = modelArtworkDirectUrl(m);
                return (
                  <li key={m} role="option" aria-selected={model === m}>
                    <button
                      type="button"
                      className={picker.optionBtn}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setModel(m);
                        setModelOpen(false);
                      }}
                    >
                      {hero ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img src={hero} alt="" className={picker.modelThumb} />
                      ) : null}
                      <span className={picker.optionTitle}>{m}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>

        <label className={styles.field}>
          Starts
          <input
            type="datetime-local"
            required
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className={styles.field}>
          Ends
          <input
            type="datetime-local"
            required
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
        <label className={styles.field}>
          Display order
          <input
            type="number"
            min={0}
            max={999}
            value={order}
            onChange={(e) => setOrder(Number(e.target.value))}
          />
        </label>
        <label className={styles.checkField}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />{" "}
          Enabled
        </label>
        <button className={styles.btn} disabled={busy || !selectedProduct}>
          Save campaign
        </button>
      </form>
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
