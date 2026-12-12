"use client";

import type { Database } from "@gtr/supabase-client";
import { useEffect, useState } from "react";
import { downloadQuotationPdf } from "@/lib/quotation-pdf";
import { createWebClient } from "@/lib/supabase";
import styles from "./account.module.css";

type SharedQuotation = Database["public"]["Functions"]["list_my_gtr_shared_quotations"]["Returns"][number];

export function SharedQuotations() {
  const [quotes, setQuotes] = useState<SharedQuotation[]>();
  const [loadingError, setLoadingError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const [pending, setPending] = useState<string>();

  useEffect(() => {
    let active = true;
    const client = createWebClient();
    async function load() {
      try {
        if (!client) throw new Error("Account connection unavailable");
        const { data, error } = await client.rpc("list_my_gtr_shared_quotations");
        if (error || !Array.isArray(data)) throw new Error("Quotations unavailable");
        if (active) setQuotes(data);
      } catch {
        if (active) setLoadingError(true);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function download(quote: SharedQuotation) {
    setPending(quote.id);
    setDownloadError(false);
    try {
      await downloadQuotationPdf(quote.id, quote.number, "customer_quotation");
    } catch {
      setDownloadError(true);
    } finally {
      setPending(undefined);
    }
  }

  if (loadingError) return <p role="alert">Your quotations are unavailable. Try refreshing the page.</p>;
  if (!quotes) return <p role="status">Loading quotations…</p>;
  if (!quotes.length) return <p>The parts counter has yet to share a quotation with your account.</p>;
  return (
    <>
      {downloadError && <p role="alert">This PDF is unavailable. Refresh the list to check whether it is still shared.</p>}
      <ul>
        {quotes.map((quote) => (
          <li key={quote.id} className={styles.panel}>
            <h2>{quote.number}</h2>
            <p>{quote.currency} {quote.total} · {quote.status}</p>
            {quote.valid_until && <p>Valid through <time dateTime={quote.valid_until}>{quote.valid_until}</time></p>}
            <button type="button" disabled={Boolean(pending)} onClick={() => void download(quote)}
              aria-label={`Download quotation ${quote.number}`}>
              {pending === quote.id ? "Downloading…" : "Download PDF"}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
