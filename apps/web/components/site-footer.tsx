import Link from "next/link";
import styles from "./site-footer.module.css";

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.trust}>
        <div className={styles.trustInner}>
          <p>
            <strong>Nissan specialists</strong>
          </p>
          <p>
            <strong>Precision fitment</strong>
          </p>
          <p>
            <strong>Performance &amp; reliability</strong>
          </p>
          <p>
            <strong>Genuine quality spares</strong>
          </p>
        </div>
      </div>
      <div className={styles.bottom}>
        <div className={styles.bottomInner}>
          <p className={styles.mark}>Nissan GTR Auto · nissangtrauto.co.zw</p>
          <nav className={styles.links} aria-label="Footer">
            <Link href="/shop">Shop stock</Link>
            <Link href="/account">My Account</Link>
            <Link href="/account/garage">My Garage</Link>
            <Link href="/kits">Kits</Link>
            <Link href="/b2b">B2B</Link>
            <Link href="/contact">Contact us</Link>
            <Link href="/privacy-policy">Privacy policy</Link>
            <Link href="/terms-of-service">Terms of service</Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}
