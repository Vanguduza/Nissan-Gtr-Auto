"use client";

import Link from "next/link";
import {StorefrontGrowthRails} from "./storefront-growth-rails";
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
import { VehicleRecommendations } from "@/components/vehicle-recommendations";
import { DiscoveryCollections } from "@/components/discovery-collections";
import { loadPublicProduct,listPublicProducts } from "@/lib/public-storefront";
import { recentProductIds,recentlyViewedProducts,clearProductHistory } from "@/lib/storefront-discovery";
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
  const [history,setHistory]=useState<string[]>([]);
  const [publicStock,setPublicStock]=useState<CatalogListItem[]>([]);
  const [recentMissing,setRecentMissing]=useState<CatalogListItem[]>([]);
  useEffect(()=>{let active=true;const c=createWebClient();const known=new Set(publicStock.map(p=>p.id));const ids=history.filter(id=>!known.has(id)).slice(0,16);setRecentMissing([]);if(c&&ids.length)void Promise.all(ids.map(id=>loadPublicProduct(c,id))).then(rows=>{if(active)setRecentMissing(rows.flatMap(r=>r.ok&&r.data.id?[{id:r.data.id,oem:"",name:r.data.name,category:r.data.category,usd:r.data.usd,zig:null,stock:r.data.stock,imageUrls:r.data.productImages,listUsd:r.data.listUsd}]:[]))}).catch(()=>{});return()=>{active=false};},[history,publicStock]);
  useEffect(()=>{const update=()=>setHistory(recentProductIds());update();window.addEventListener("gtr:recent-products",update);return()=>window.removeEventListener("gtr:recent-products",update);},[]);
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
      const [result,products] = await Promise.all([listHomeMerchRails(client,12),listPublicProducts(client,{limit:100})]);
      if (cancelled) return;
      if (!result.ok) {
        setRails({ kind: "error", message: result.error });
        return;
      }
      const retail=products.ok?products.data:[];
      setPublicStock(retail);
      const byId=new Map(retail.map(p=>[p.id,p]));
      const enrich=(items:CatalogListItem[])=>items.map(item=>({...item,imageUrls:byId.get(item.id)?.imageUrls,listUsd:byId.get(item.id)?.listUsd}));
      setRails({
        kind: "ready",
        featured: enrich(result.featured),
        movers: enrich(result.movers),
        newest: enrich(result.newest),
      });
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  const recent=recentlyViewedProducts([...publicStock,...recentMissing],history);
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
            <div className={chipStyles.loadingCards} role="status" aria-label="Loading products">{[1,2,3,4].map(i=><span key={i}/>)}</div>
          ) : null}
          {rails.kind === "error" ? (
            <p className={styles.muted} role="alert">
              {friendlyError(rails.message)}
            </p>
          ) : null}
          {rails.kind === "ready" ? (
            <div className={chipStyles.rails}>
              <VehicleRecommendations publicStock={publicStock}/>
              <ProductRail
                title="Featured products"

                seeAllHref="/shop"
                items={rails.featured}
                emptyHint="No featured stock yet."
              />
              {recent.length>0&&<div><button className={chipStyles.clearHistory} type="button" onClick={clearProductHistory}>Clear browsing history</button><ProductRail title="Recently viewed" seeAllHref="/shop" items={recent}/></div>}
              {publicStock.some(p=>p.usd!=null&&p.listUsd!=null&&p.listUsd>p.usd)&&<ProductRail title="Special offers" seeAllHref="/shop" items={publicStock.filter(p=>p.usd!=null&&p.listUsd!=null&&p.listUsd>p.usd)}/>}
              <DiscoveryCollections />
              <StorefrontGrowthRails />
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
