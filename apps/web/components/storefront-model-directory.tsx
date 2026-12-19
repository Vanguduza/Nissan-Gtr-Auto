"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { EpcModelDirectory } from "@/components/epc/epc-model-directory";
import { storefrontDirectoryModels } from "@/lib/storefront-model-directory";
import { createWebClient, friendlyError } from "@/lib/supabase";
import { listVehicleMaster, type VehicleMasterRow } from "@/lib/vehicle-catalog";

export function StorefrontModelDirectory() {
  const router = useRouter();
  const [rows, setRows] = useState<VehicleMasterRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const client = createWebClient();
    if (!client) {
      setError("The shop is being set up. Please check back soon.");
      return;
    }
    void listVehicleMaster(client)
      .then((res) => {
        if (!active) return;
        if (res.ok) setRows(res.data);
        else setError(friendlyError(res.error));
      })
      .catch(() => {
        if (active) setError("Vehicle list unavailable. Please try again shortly.");
      });
    return () => {
      active = false;
    };
  }, []);

  const { models, variantBySlug } = useMemo(
    () => storefrontDirectoryModels(rows ?? []),
    [rows],
  );

  if (error) {
    return <p role="alert">{error}</p>;
  }

  return (
    <EpcModelDirectory
      models={models}
      loading={rows == null}
      idPrefix="shop-models"
      onSelectModel={(slug) => {
        const variant = variantBySlug.get(slug);
        if (variant) router.push("/vehicle?model=" + encodeURIComponent(variant));
      }}
    />
  );
}
