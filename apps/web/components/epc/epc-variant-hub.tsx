"use client";

import { useEffect, useState } from "react";
import { EpcAuthGate, EpcEmptyState } from "@/components/epc/epc-auth-gate";
import { EpcBreadcrumb } from "@/components/epc/epc-breadcrumb";
import { EpcBrowseLayout, EpcSkeleton } from "@/components/epc/epc-browse-layout";
import { EpcVariantList } from "@/components/epc/epc-variant-list";
import {
  catalogPath,
  listCatalogVariants,
  type CatalogVariant,
} from "@/lib/catalog-hierarchy";
import { modelArtworkDirectUrl } from "@/lib/storefront-model-art";
import { createWebClient } from "@/lib/supabase";

type Status =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | { kind: "ready"; variants: CatalogVariant[] };

export function EpcVariantHub({
  maker,
  model,
}: {
  maker: string;
  model: string;
}) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const path = catalogPath({ maker, model });

  useEffect(() => {
    let cancelled = false;
    async function run() {
      const client = createWebClient();
      if (!client) {
        if (!cancelled) {
          setStatus({
            kind: "error",
            message: "Supabase is not configured on this environment.",
          });
        }
        return;
      }
      const { data: session } = await client.auth.getSession();
      if (!session.session) {
        if (!cancelled) setStatus({ kind: "auth" });
        return;
      }
      const result = await listCatalogVariants(client, maker, model);
      if (cancelled) return;
      if (!result.ok) {
        setStatus({ kind: "error", message: result.error });
        return;
      }
      setStatus({ kind: "ready", variants: result.data });
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [maker, model]);

  if (status.kind === "loading") {
    return (
      <EpcBrowseLayout title={model}>
        <EpcSkeleton />
      </EpcBrowseLayout>
    );
  }
  if (status.kind === "auth") return <EpcAuthGate nextPath={path} />;
  if (status.kind === "error") {
    return (
      <EpcBrowseLayout title={model}>
        <EpcEmptyState message={status.message} />
      </EpcBrowseLayout>
    );
  }

  const heroUrl = modelArtworkDirectUrl(model);

  return (
    <EpcBrowseLayout title={model} lede="Pick a chassis / variant.">
      <EpcBreadcrumb
        ctx={{ maker, model }}
        labels={{ maker, model }}
      />
      {heroUrl ? (
        <div style={{ margin: "0 0 1rem", maxWidth: "28rem" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={heroUrl}
            alt={model}
            style={{
              display: "block",
              width: "100%",
              aspectRatio: "16 / 10",
              objectFit: "cover",
              objectPosition: "center 56%",
              borderRadius: "8px",
              border: "1px solid rgba(148, 163, 184, 0.22)",
            }}
          />
        </div>
      ) : null}
      {status.variants.length === 0 ? (
        <EpcEmptyState message="No variants for this model." />
      ) : (
        <EpcVariantList maker={maker} model={model} variants={status.variants} />
      )}
    </EpcBrowseLayout>
  );
}
