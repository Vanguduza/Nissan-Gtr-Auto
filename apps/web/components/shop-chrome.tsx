"use client";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { HomeShowcaseCarousel } from "@/components/home-showcase-carousel";
import { StorefrontCustomerContext } from "@/components/storefront-customer-context";
import { StorefrontBottomNav } from "@/components/storefront-bottom-nav";
import { ChatFab } from "@/components/chat-fab";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { StickyGarageBar } from "@/components/sticky-garage-bar";
import styles from "./shop-chrome.module.css";

export function ShopChrome({ children }: { children: ReactNode }) {
  const home = usePathname() === "/";
  return (
    <StorefrontCustomerContext><div className={styles.shell} data-home={home}>
      {home ? <div className={styles.hero}><SiteHeader /><StickyGarageBar /><HomeShowcaseCarousel /></div> : <><SiteHeader /><StickyGarageBar /></>}
      <main className={styles.main}>{children}</main>
      <div className={home ? styles.homeFooter : undefined}><SiteFooter /></div>
      <ChatFab />
      <StorefrontBottomNav />
    </div></StorefrontCustomerContext>
  );
}
