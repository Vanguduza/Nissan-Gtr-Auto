"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { StaffStorefrontCampaigns } from "./staff-storefront-campaigns";
import styles from "@/components/account.module.css";
import { productImagePublicUrl } from "@/lib/catalog-product";
import {
  listStaffProductPages,
  type StaffProductPageRow,
} from "@/lib/staff-product-pages";
import { createWebClient } from "@/lib/supabase";

type Status =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: StaffProductPageRow[]; thumbs: Record<string, string> };

export function StaffProductPagesPanel() {
  const router = useRouter();
  const insightLoaded = useRef(false);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async (q: string) => {
    const client = createWebClient();
    if (!client) {
      setStatus({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }
    const res = await listStaffProductPages(client, q);
    if (!res.ok) {
      setStatus({ kind: "error", message: res.error });
      return;
    }
    const thumbs: Record<string, string> = {};
    for (const row of res.data) {
      if (row.primary_image_path) {
        thumbs[row.stock_item_id] = productImagePublicUrl(
          client,
          row.primary_image_path,
        );
      }
    }
    setStatus({ kind: "ready", rows: res.data, thumbs });
  }, []);

  useEffect(() => {
    const part = new URLSearchParams(window.location.search)
      .get("insight_oem")
      ?.trim();
    const valid =
      part && /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/.test(part) ? part : "";
    if (valid) setQuery(valid);
    void refresh(valid);
  }, [refresh]);

  useEffect(() => {
    if (status.kind !== "ready" || insightLoaded.current) return;
    insightLoaded.current = true;
    const part = new URLSearchParams(window.location.search)
      .get("insight_oem")
      ?.trim();
    if (!part) return;
    const matches = status.rows.filter(
      (r) => r.oem_part_number.toUpperCase() === part.toUpperCase(),
    );
    if (matches.length === 1) {
      router.replace(
        `/staff/crm/product-pages/${encodeURIComponent(matches[0].oem_part_number)}?insight=1`,
      );
    } else {
      setMessage("Select the exact stock item to review its price and discount.");
    }
  }, [router, status]);

  if (status.kind === "loading") {
    return <p className={styles.muted}>Loading product pages…</p>;
  }
  if (status.kind === "error") {
    return <p className={styles.formStatus}>{status.message}</p>;
  }

  return (
    <div className={styles.pageBody}>
      {message ? <p className={styles.formStatus}>{message}</p> : null}
      <StaffStorefrontCampaigns initialProducts={status.rows} />

      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void refresh(query);
        }}
      >
        <label className={styles.field}>
          Search OEM / catalog title
          <input value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className={styles.formActions}>
          <button type="submit" className={styles.btn}>
            Search
          </button>
        </div>
      </form>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th aria-label="Image" />
              <th>OEM</th>
              <th>Catalog title</th>
              <th>Price</th>
              <th>Qty</th>
              <th>Discount</th>
              <th>Home pins</th>
              <th>Images</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {status.rows.map((r) => (
              <tr key={r.stock_item_id}>
                <td>
                  {status.thumbs[r.stock_item_id] ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={status.thumbs[r.stock_item_id]}
                      alt=""
                      width={36}
                      height={36}
                      style={{
                        display: "block",
                        width: 36,
                        height: 36,
                        objectFit: "contain",
                        background: "#fff",
                        border: "1px solid rgba(18,21,28,0.1)",
                        borderRadius: 4,
                      }}
                    />
                  ) : null}
                </td>
                <td>
                  <code>{r.oem_part_number}</code>
                </td>
                <td>{r.catalog_title}</td>
                <td>
                  {r.unit_price != null
                    ? `${r.currency} ${Number(r.unit_price).toFixed(2)}`
                    : "—"}
                </td>
                <td>{Number(r.qty_saleable)}</td>
                <td>
                  {r.discount_kind === "none"
                    ? "—"
                    : `${r.discount_kind} ${r.discount_value}`}
                </td>
                <td>
                  {[
                    r.pin_featured ? "Featured" : null,
                    r.pin_movers ? "Movers" : null,
                    r.pin_newest ? "Newest" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </td>
                <td>{r.image_count}</td>
                <td>
                  <button
                    type="button"
                    className={styles.btnGhost}
                    onClick={() =>
                      router.push(
                        `/staff/crm/product-pages/${encodeURIComponent(r.stock_item_id)}`,
                      )
                    }
                  >
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
