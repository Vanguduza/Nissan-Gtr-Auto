import type { ReactNode } from "react";
import { StorefrontCustomerContext } from "@/components/storefront-customer-context";
import { StorefrontBottomNav } from "@/components/storefront-bottom-nav";
import { ChatFab } from "@/components/chat-fab";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { StickyGarageBar } from "@/components/sticky-garage-bar";
import styles from "./shop-chrome.module.css";

export function ShopChrome({ children }: { children: ReactNode }) {
  return (
    <StorefrontCustomerContext><div className={styles.shell}>
      <SiteHeader />
      <StickyGarageBar />
      <main className={styles.main}>{children}</main>
      <SiteFooter />
      <ChatFab />
      <StorefrontBottomNav />
    </div></StorefrontCustomerContext>
  );
}
