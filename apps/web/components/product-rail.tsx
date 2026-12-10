"use client";

import Link from "next/link";
import { ProductMedia,RetailCardActions } from "@/components/retail-card-actions";
import { PriceDual } from "@/components/price-dual";
import { StockBadge } from "@/components/stock-badge";
import { ArrowRight, iconSizeSm, iconStroke } from "@/components/icons";
import { partHref, type CatalogListItem } from "@/lib/catalog-product";
import styles from "./product-rail.module.css";

export function ProductRail({
  title,
  lede,
  seeAllHref,
  items,
  emptyHint,
}: {
  title: string;
  lede?: string;
  seeAllHref: string;
  items: CatalogListItem[];
  emptyHint?: string;
}) {
  return (
    <section className={styles.rail} aria-label={title}>
      <div className={styles.head}>
        <div>
          <h2 className={styles.title}>{title}</h2>
          {lede ? <p className={styles.lede}>{lede}</p> : null}
        </div>
        <Link href={seeAllHref} className={styles.seeAll}>
          See all
          <ArrowRight size={iconSizeSm} strokeWidth={iconStroke} aria-hidden />
        </Link>
      </div>
      {items.length === 0 ? (
        <p className={styles.empty}>{emptyHint ?? "No parts to show yet."}</p>
      ) : (
        <ul className={styles.track}>
          {items.map((item) => (
            <li key={item.id ?? item.oem}>
              <Link href={partHref(item)} className={styles.card}>
                <ProductMedia item={item} />
                {title === "Newest arrivals" && <span className={styles.newLabel}>New arrival</span>}
                <p className={styles.name}>{item.name}</p>
                <StockBadge state={item.stock} />
                <div className={styles.price}>
                  {item.usd != null ? (
                    <PriceDual usd={item.usd} zig={item.zig} />
                  ) : (
                    <span className={styles.onRequest}>On request</span>
                  )}
                </div>
              </Link>
              <RetailCardActions item={item} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
