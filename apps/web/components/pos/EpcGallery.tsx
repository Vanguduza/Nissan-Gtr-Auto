"use client";

import { useEffect, useRef, useState } from "react";
import { Package } from "lucide-react";
import type { PosGateway } from "@/lib/pos/gateway";
import type { EpcDiagramRef } from "@/lib/pos/types";
import styles from "./pos.module.css";

// Limit concurrent signature/image lookups on slow till connections.
let running = 0;
const waiting: Array<() => void> = [];
async function thumbnail(gateway: PosGateway, ref: EpcDiagramRef) {
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await gateway.getEpcThumbnail(ref);
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export function EpcGalleryCard({ gateway, diagram, category, onOpen }: {
  gateway: PosGateway;
  diagram: EpcDiagramRef;
  category: string;
  onOpen: () => void;
}) {
  const el = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    }, { rootMargin: "160px" });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let owned: string | null = null;
    setFailed(false);
    setSrc(null);
    void thumbnail(gateway, diagram).then((res) => {
      if (res.ok && res.data?.startsWith("blob:")) owned = res.data;
      if (cancelled) { if (owned) URL.revokeObjectURL(owned); return; }
      if (res.ok) setSrc(res.data);
      else setFailed(true);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (owned) URL.revokeObjectURL(owned); };
  }, [visible, gateway, diagram]);
  return <button ref={el} type="button" className={styles.epcGalleryCard} onClick={onOpen}>
    <span className={styles.epcGalleryImage}>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={diagram.title} loading="lazy" onError={() => setFailed(true)} />
      ) : <span className={styles.epcGalleryPlaceholder}><Package size={28} aria-hidden />{failed ? "Image unavailable" : visible ? "Loading illustration…" : "Illustration"}</span>}
    </span>
    <strong>{diagram.title}</strong><small>{category}</small>
  </button>;
}
