"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUpDown,
  CircleDot,
  Cog,
  Droplets,
  Filter,
  iconSizeLg,
  iconSizeMd,
  iconStroke,
  LayoutGrid,
  Zap,
  type LucideIcon,
} from "@/components/icons";
import { ProductRail } from "@/components/product-rail";
import {
  listHomeMerchRails,
  type CatalogListItem,
} from "@/lib/catalog-product";
import { createWebClient, friendlyError } from "@/lib/supabase";
import styles from "@/app/(storefront)/page.module.css";
import chipStyles from "./home-merch.module.css";

const categoryTiles: {
  href: string;
  label: string;
  Icon: LucideIcon;
}[] = [
  {
    href: "/shop?cat=brakes",
    label: "Brakes",
    Icon: CircleDot,
  },
  {
    href: "/shop?cat=filters",
    label: "Filters",
    Icon: Filter,
  },
  {
    href: "/shop?cat=engine",
    label: "Engine",
    Icon: Cog,
  },
  {
    href: "/shop?cat=suspension",
    label: "Suspension",
    Icon: ArrowUpDown,
  },
  {
    href: "/shop?cat=electrical",
    label: "Electrical",
    Icon: Zap,
  },
  {
    href: "/shop?cat=cooling",
    label: "Cooling",
    Icon: Droplets,
  },
];

type RailStatus =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      featured: CatalogListItem[];
      movers: CatalogListItem[];
      newest: CatalogListItem[];
    };

/** KMP home merchandising block under the hero — Supabase-backed rails. */
export function HomeMerch() {
  const [rails, setRails] = useState<RailStatus>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;

    async function run() {
      const client = createWebClient();
      if (!client) {
        if (!cancelled) {
          setRails({
            kind: "error",
            message: "Supabase is not configured on this environment.",
          });
        }
        return;
      }

      // Anon-safe via list_storefront_home_rails (no session gate).
      const result = await listHomeMerchRails(client, 12);
      if (cancelled) return;
      if (!result.ok) {
        setRails({ kind: "error", message: result.error });
        return;
      }
      setRails({
        kind: "ready",
        featured: result.featured,
        movers: result.movers,
        newest: result.newest,
      });
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <section className={chipStyles.categories} aria-label="Categories">
        <div className={styles.band}>
          <div className={chipStyles.catsBlock}>
            <div className={chipStyles.catsHead}>
              <h2 className={styles.sectionTitle}>
                <span className={styles.sectionIcon} aria-hidden>
                  <LayoutGrid size={iconSizeLg} strokeWidth={iconStroke} />
                </span>
                Categories
              </h2>
              <Link href="/shop" className={chipStyles.seeAll}>
                See all
                <ArrowRight size={iconSizeMd} strokeWidth={iconStroke} aria-hidden />
              </Link>
            </div>
            <ul className={chipStyles.categoryTrack}>
              {categoryTiles.map((c) => (
                <li key={`tile-${c.href}`}>
                  <Link href={c.href} className={chipStyles.categoryChip}>
                    <span className={chipStyles.categoryIcon} aria-hidden>
                      <c.Icon size={20} strokeWidth={iconStroke} />
                    </span>
                    <span>{c.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className={chipStyles.discovery} aria-label="Featured parts">
        <div className={styles.band}>
          {rails.kind === "loading" ? (
            <p className={styles.muted}>Loading stock rails…</p>
          ) : null}
          {rails.kind === "error" ? (
            <p className={styles.muted} role="alert">
              {friendlyError(rails.message)}
            </p>
          ) : null}
          {rails.kind === "ready" ? (
            <div className={chipStyles.rails}>
              <ProductRail
                title="Featured products"

                seeAllHref="/shop"
                items={rails.featured}
                emptyHint="No featured stock yet."
              />
              <ProductRail
                title="Newest arrivals"

                seeAllHref="/shop?sort=newest"
                items={rails.newest}
                emptyHint="No recent arrivals yet."
              />
              <ProductRail
                title="Top movers"

                seeAllHref="/shop?sort=movers"
                items={rails.movers}
                emptyHint="No top movers yet."
              />
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
