import Link from "next/link";
import styles from "../../page.module.css";

export const metadata = { title: "Payment return" };

/**
 * ContiPay / Paynow browser return landing.
 * Settlement is confirmed by provider webhook — this page only acknowledges redirect.
 * Provider HMAC / real checkout_url require CONTIPAY_* / PAYNOW_* secrets on the edge
 * (never in NEXT_PUBLIC_*). See docs/storefront-psp-return-urls.md.
 */
export default async function CheckoutReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; invoice?: string; source?: string }>;
}) {
  const sp = await searchParams;
  const orderRef = sp.order?.trim() || sp.invoice?.trim() || null;
  const fromPos = sp.source?.trim() === "pos";

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>{fromPos ? "Payment submitted" : "Checking payment status"}</h1>
      <p className={styles.lede}>
        {fromPos
          ? "You can close this tab and return to the POS counter screen. The sale will complete automatically once Paynow confirms the payment."
          : "Returning from the payment provider does not confirm payment. Your order will show the confirmed status once the provider payment is verified and posted."}
      </p>
      {!fromPos && (
        <p className={styles.muted}>
          Do not refresh the payment provider page. You can safely leave this
          screen and check your order.
        </p>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem" }}>
        {fromPos ? (
          <Link href="/staff/pos" className={styles.button}>
            Return to POS
          </Link>
        ) : orderRef ? (
          <Link
            href={`/account/orders/${encodeURIComponent(orderRef)}`}
            className={styles.button}
          >
            View order
          </Link>
        ) : (
          <Link href="/account/orders" className={styles.button}>
            My orders
          </Link>
        )}
        {!fromPos && (
          <Link
            href="/shop"
            className={styles.button}
            style={{ background: "var(--gtr-steel)" }}
          >
            Continue shopping
          </Link>
        )}
      </div>
    </div>
  );
}
