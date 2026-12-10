import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import styles from "@/app/(auth)/login/auth.module.css";

export function AuthSplitShell({ children }: { children: ReactNode }) {
  return <main className={styles.shell}>
    <div className={styles.split}>
      <aside className={styles.visual}>
        <Image src="/pos/pos_hero_car.webp" alt="Nissan GT-R" fill sizes="(max-width: 700px) 100vw, 50vw" priority className={styles.car} />
        <div className={styles.visualCopy}><span>NISSAN GTR AUTO</span><strong>Performance. Precision. Parts.</strong></div>
      </aside>
      <div className={styles.authPanel}>
        <Link href="/" className={styles.brand} aria-label="Return to shop"><Image src="/brand/logo-transparent.png" alt="Nissan GTR Auto" width={88} height={88} className={styles.brandLogo} priority /></Link>
        {children}
        <Link className={styles.backShop} href="/shop">Continue browsing the shop</Link>
      </div>
    </div>
  </main>;
}
