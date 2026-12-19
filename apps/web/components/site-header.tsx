"use client";

import Image from "next/image";
import Link from "next/link";
import { useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import {
  Car,
  CircleDot,
  Cog,
  Droplets,
  Filter,
  iconSizeSm,
  iconStroke,
  LayoutGrid,
  Package,
  Search,
  ShoppingCart,
  ArrowUpDown,
  UserRound,
  Wrench,
  Zap,
  type LucideIcon,
} from "@/components/icons";
import { useStorefrontCustomer } from "@/components/storefront-customer-context";
import { SiteMenu } from "@/components/site-menu";
import { formatCartBadgeCount } from "@/lib/cart-count";
import styles from "./site-header.module.css";

const categories: {
  href: string;
  label: string;
  Icon: LucideIcon;
}[] = [
  { href: "/shop?cat=brakes", label: "Brakes", Icon: CircleDot },
  { href: "/shop?cat=filters", label: "Filters", Icon: Filter },
  { href: "/shop?cat=engine", label: "Engine", Icon: Cog },
  { href: "/shop?cat=suspension", label: "Suspension", Icon: ArrowUpDown },
  { href: "/shop?cat=electrical", label: "Electrical", Icon: Zap },
  { href: "/shop?cat=cooling", label: "Cooling", Icon: Droplets },
  { href: "/shop?cat=body", label: "Body", Icon: Car },
  { href: "/shop?cat=transmission", label: "Drivetrain", Icon: Wrench },
  { href: "/kits", label: "Service kits", Icon: Package },
];

function ActionIcon({
  Icon,
  label,
  badge,
}: {
  Icon: ComponentType<{
    size?: number;
    strokeWidth?: number;
    "aria-hidden"?: boolean;
  }>;
  label: string;
  badge?: string | null;
}) {
  return (
    <>
      <span className={styles.iconWrap}>
        <Icon size={26} strokeWidth={iconStroke} aria-hidden />
        {badge ? (
          <span className={styles.cartBadge} aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </span>
      <span className={styles.actionLabel}>{label}</span>
    </>
  );
}

export function SiteHeader() {
  const pathname = usePathname();
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const { cartCount } = useStorefrontCustomer();
  const badge = formatCartBadgeCount(cartCount);
  const cartLabel =
    cartCount > 0 ? `Cart (${cartCount} ${cartCount === 1 ? "item" : "items"})` : "Cart";
  return (
    <header className={styles.chrome} data-home={pathname === "/"}>
      <div className={styles.main}>
        <div className={styles.mainInner}>
          <Link href="/" className={styles.logoLink} aria-label="Nissan GTR Auto home">
            <Image
              src="/brand/logo-transparent.png"
              alt="Nissan GTR Auto"
              width={110}
              height={110}
              className={styles.logo}
              priority
            />
            <span className={styles.logoWord}>
              Nissan
              <strong>GTR Auto</strong>
            </span>
          </Link>

          <nav className={styles.actions} aria-label="Shop actions">
            <SiteMenu />
            <Link href="/account" aria-label="Account" className={styles.action}>
              <ActionIcon Icon={UserRound} label="Account" />
            </Link>
            <Link href="/cart" aria-label={cartLabel} className={styles.action}>
              <ActionIcon Icon={ShoppingCart} label="Cart" badge={badge} />
            </Link>
          </nav>
        </div>
      </div>

      <nav className={styles.categories} aria-label="Parts categories">
        <button type="button" className={styles.mobileCategories} aria-expanded={categoriesOpen} aria-controls="parts-category-links" onClick={() => setCategoriesOpen(v => !v)}><LayoutGrid size={19} aria-hidden /> Browse categories <span aria-hidden>{categoriesOpen ? "−" : "+"}</span></button>
        <div id="parts-category-links" className={styles.categoriesInner} data-open={categoriesOpen}>
          <Link href="/shop" className={styles.catAll} onClick={() => setCategoriesOpen(false)}>
            <LayoutGrid size={iconSizeSm} strokeWidth={iconStroke} aria-hidden />
            {pathname === "/" ? "See all" : "Shop stock"}
          </Link>
          {categories.map((c) => (
            <Link key={c.href} href={c.href} className={styles.cat} onClick={() => setCategoriesOpen(false)}>
              <c.Icon size={iconSizeSm} strokeWidth={iconStroke} aria-hidden />
              {c.label}
            </Link>
          ))}
          <Link href="/search" className={styles.catSearch} onClick={() => setCategoriesOpen(false)}>
            <Search size={iconSizeSm} strokeWidth={iconStroke} aria-hidden />
            Search
          </Link>
        </div>
      </nav>
    </header>
  );
}
