"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  addCartLineByOem,
  requireSession,
} from "@/lib/customer-storefront";
import { notifyCartChanged } from "@/lib/cart-count";
import { addGuestCartLine } from "@/lib/guest-cart";
import { createWebClient } from "@/lib/supabase";
import styles from "@/app/(storefront)/parts/[oem]/pdp.module.css";

export function AddToCartButton({ oem, productId }: { oem: string; productId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function onAdd() {
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }

    const session = await requireSession(client);
    if (!session.ok) {
      try { if(!productId) throw new Error("Select a stocked product to continue."); addGuestCartLine(productId); notifyCartChanged(); router.push("/cart"); } catch(e) {setMessage(e instanceof Error ? e.message : "Unable to add item.");} finally {setBusy(false);}
      return;
    }

    const result = await addCartLineByOem(client, oem, 1);
    setBusy(false);
    if (!result.ok) {
      setMessage(
        /customer profile required/i.test(result.error)
          ? "You are signed in with a staff account. Use Counter POS or open Cart to sign out for guest checkout."
          : result.error,
      );
      return;
    }
    notifyCartChanged();
    router.push("/cart");
  }

  return (
    <div>
      <button
        type="button"
        className={styles.add}
        disabled={busy}
        onClick={() => void onAdd()}
      >
        {busy ? "Adding…" : "Add to cart"}
      </button>
      {message ? (
        <p className={styles.muted}>
          {message}
          {/staff account/i.test(message) ? (
            <>
              {" "}
              <Link href="/cart">Open Cart</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
