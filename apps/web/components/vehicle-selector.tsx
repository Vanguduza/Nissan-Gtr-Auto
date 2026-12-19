"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import {
  VehicleCascadeFields,
  vehicleCascadeCanSubmit,
  type VehicleCascadeFormValue,
} from "@/components/vehicle-cascade-fields";
import {
  listVehicleMaster,
  VehicleCascade,
  type VehicleMasterRow,
} from "@/lib/vehicle-catalog";
import { saveCustomerVehicle } from "@/lib/customer-vehicle-session";
import { modelArtworkDirectUrl } from "@/lib/storefront-model-art";
import { createWebClient, friendlyError } from "@/lib/supabase";
import styles from "./vehicle-selector.module.css";

type VehicleSelectorProps = {
  /** Hide the helper under VIN (homepage). Default: show. */
  showNote?: boolean;
  initialModel?: string;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: VehicleMasterRow[] };

const emptyForm: VehicleCascadeFormValue = {
  maker: "",
  model: "",
  generation: "",
  engine: "",
  vin: "",
};

/**
 * Customer vehicle selector.
 *
 * It reads the master derived from the approved catalog_v2 release. Selecting a vehicle stores the
 * canonical vehicle-master id plus chassis/engine context for shop filtering and EPC-backed
 * customer fitment checks. It never exposes or navigates the customer into EPC browsing.
 */
export function VehicleSelector({ showNote = true, initialModel }: VehicleSelectorProps) {
  const router = useRouter();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [form, setForm] = useState<VehicleCascadeFormValue>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadRows() {
      const client = createWebClient();
      if (!client) {
        if (!cancelled) {
          setLoad({
            kind: "error",
            message: "The shop is being set up. Please check back soon.",
          });
        }
        return;
      }

      const result = await listVehicleMaster(client);
      if (cancelled) return;
      if (!result.ok) {
        setLoad({ kind: "error", message: friendlyError(result.error) });
        return;
      }
      setLoad({ kind: "ready", rows: result.data });
      if(initialModel && VehicleCascade.models(result.data,"Nissan").includes(initialModel))setForm({...emptyForm,maker:"Nissan",model:initialModel});
    }

    void loadRows();
    return () => {
      cancelled = true;
    };
  }, [initialModel]);

  const rows = load.kind === "ready" ? load.rows : [];
  const controlsDisabled = load.kind !== "ready";
  const selectedHeroUrl = form.model
    ? modelArtworkDirectUrl(form.model, form.generation || null)
    : null;

  function completeSelection(
    selected: NonNullable<ReturnType<typeof VehicleCascade.fromCascade>>,
  ) {
    saveCustomerVehicle(selected);
    // Shop consumes the saved canonical vehicle context and resolves saleable stock through the
    // EPC-derived fitment index. Do not route to model/PNC/OEM technical search.
    router.push("/shop");
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const vinTrim = form.vin.trim();
    if (vinTrim.length >= 11) {
      const resolved = VehicleCascade.resolveVin(rows, vinTrim);
      if (!resolved) {
        setFormError(
          "We couldn't identify that VIN. Please choose your vehicle from the lists instead.",
        );
        return;
      }
      completeSelection(resolved);
      return;
    }

    if (!form.maker || !form.model || !form.generation) return;
    const engines = VehicleCascade.engines(
      rows,
      form.maker,
      form.model,
      form.generation,
    );
    if (engines.length > 0 && !form.engine) return;

    const selected = VehicleCascade.fromCascade(
      form.maker,
      form.model,
      form.generation,
      form.engine || null,
      rows,
    );
    if (!selected) {
      setFormError("That vehicle isn't available. Please check your selection.");
      return;
    }
    completeSelection(selected);
  }

  if (load.kind === "loading") {
    return (
      <div className={styles.form} aria-busy="true" aria-live="polite">
        <p className={styles.note}>Loading vehicles…</p>
      </div>
    );
  }

  if (load.kind === "error") {
    return (
      <div className={styles.form} role="alert">
        <p className={styles.note}>Vehicle list unavailable. {load.message}</p>
      </div>
    );
  }

  return (
    <form
      className={styles.form}
      onSubmit={onSubmit}
      aria-label="Vehicle selector"
    >
      <VehicleCascadeFields
        rows={rows}
        value={form}
        onChange={(next) => {
          setForm(next);
          setFormError(null);
        }}
        disabled={controlsDisabled}
        showNote={showNote}
        error={formError}
      />
      {selectedHeroUrl ? (
        <figure className={styles.heroPreview}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={selectedHeroUrl}
            alt={form.model}
            className={styles.heroPreviewImg}
          />
          <figcaption className={styles.heroPreviewCaption}>
            <strong>{form.model}</strong>
            {form.generation ? <span> · {form.generation}</span> : null}
          </figcaption>
        </figure>
      ) : null}
      <button
        type="submit"
        className={styles.submit}
        disabled={
          controlsDisabled ||
          rows.length === 0 ||
          !vehicleCascadeCanSubmit(form, rows)
        }
      >
        Use this vehicle
      </button>
      <p className={styles.note}>
        We use your vehicle to show only parts that fit it.
      </p>
    </form>
  );
}
