"use client";

import { useEffect, useMemo, useState } from "react";
import { createWebClient } from "@/lib/supabase";
import {
  catalogGatewayGet,
  type DiagramImageResponse,
  type StaffPartsResponse,
} from "@/lib/catalog-live-gateway";
import { EpcDiagramCanvas } from "@/components/epc/epc-diagram-canvas";
import { EpcModelDirectory } from "@/components/epc/epc-model-directory";
import type { CatalogDiagramHotspot } from "@/lib/catalog-hierarchy";
import {
  aggregateEpcModelsFromVehicles,
  cleanEpcModelName,
  type EpcDirectoryModel,
  type EpcVehicleMasterLike,
} from "@/lib/epc-model-directory";
import styles from "./staff-catalog-browser.module.css";

type Family = {
  family_id: string;
  family_slug: string;
  display_name: string;
  generation_label: string | null;
  body_type: string | null;
  year_start: number | null;
  year_end: number | null;
};
type Variant = {
  variant_id: string;
  variant_slug: string;
  display_name: string;
  body_style: string | null;
  drive_type: string | null;
  transmission_code: string | null;
  market: string | null;
};
type Section = {
  section_id: string;
  section_slug: string;
  display_name: string;
  sort_order: number;
  diagram_count: number;
};
type Diagram = {
  diagram_id: string;
  title: string | null;
  name_en: string | null;
  diagram_kind: string | null;
  applicability: string | null;
  expected_part_count: number | null;
  expected_hotspot_count: number | null;
  image_ready: boolean;
  image_sha256: string | null;
};

type LoadState = "idle" | "loading" | "ready" | "error";

export function StaffCatalogBrowser({
  onChoosePart,
  scheme = "dark",
}: {
  onChoosePart?: (part: { oem: string; description: string }) => void;
  scheme?: "dark" | "light";
} = {}) {
  const client = useMemo(() => createWebClient(), []);
  const [families, setFamilies] = useState<Family[]>([]);
  const [vehicleRows, setVehicleRows] = useState<EpcVehicleMasterLike[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [diagrams, setDiagrams] = useState<Diagram[]>([]);
  const [familyId, setFamilyId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [selectedDiagram, setSelectedDiagram] = useState<Diagram | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [activeOem, setActiveOem] = useState<string | null>(null);
  const [parts, setParts] = useState<StaffPartsResponse["parts"]>([]);
  const directoryModels = useMemo<EpcDirectoryModel[]>(() => {
    if (vehicleRows.length > 0) {
      return aggregateEpcModelsFromVehicles(vehicleRows);
    }
    return families.map((row) => ({
      slug: row.family_slug,
      name: cleanEpcModelName(row.display_name),
      yearStart: row.year_start,
      yearEnd: row.year_end,
      regions: [],
    }));
  }, [vehicleRows, families]);
  // Callout boxes travel on the part rows (fractions of the image).
  const hotspots = useMemo<CatalogDiagramHotspot[]>(
    () =>
      parts.flatMap((p) => {
        const oem = p.display_oem_number || p.normalized_oem_number;
        if (!oem || p.bbox_x == null || p.bbox_y == null || !p.bbox_width || !p.bbox_height) return [];
        return [{ oem, pnc_code: p.pnc_code ?? null, bbox_x: p.bbox_x, bbox_y: p.bbox_y, bbox_width: p.bbox_width, bbox_height: p.bbox_height }];
      }),
    [parts],
  );
  const [state, setState] = useState<LoadState>("loading");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!client) {
      setState("error");
      setMessage("Catalog service is not configured.");
      return;
    }
    let cancelled = false;
    void (async () => {
      setState("loading");
      try {
        const [familyData, vehicleData] = await Promise.all([
          catalogGatewayGet<{ families: Family[] }>(client, "staff-families", { maker: "nissan" }),
          catalogGatewayGet<{ vehicles: EpcVehicleMasterLike[] }>(client, "vehicle-master", { maker: "nissan" }).catch(() => null),
        ]);
        if (cancelled) return;
        setFamilies(familyData.families ?? []);
        setVehicleRows(vehicleData?.vehicles ?? []);
        setState("ready");
      } catch {
        if (cancelled) return;
        setState("error");
        setMessage("Catalog hierarchy is temporarily unavailable.");
      }
    })();
    return () => { cancelled = true; };
  }, [client]);

  async function chooseFamily(next: string) {
    setFamilyId(next);
    setVariantId("");
    setSectionId("");
    setVariants([]);
    setSections([]);
    setDiagrams([]);
    setSelectedDiagram(null);
    setImageUrl(null);
    setParts([]);
    setMessage(null);
    if (!next || !client) return;
    setState("loading");
    try {
      const data = await catalogGatewayGet<{ variants: Variant[] }>(client, "staff-variants", {
        maker: "nissan",
        family_id: next,
      });
      setVariants(data.variants ?? []);
      setState("ready");
    } catch {
      setState("error");
      setMessage("Catalog variants are temporarily unavailable.");
    }
  }

  async function chooseVariant(next: string) {
    setVariantId(next);
    setSectionId("");
    setSections([]);
    setDiagrams([]);
    setSelectedDiagram(null);
    setImageUrl(null);
    setParts([]);
    setMessage(null);
    if (!next || !client) return;
    setState("loading");
    try {
      const data = await catalogGatewayGet<{ sections: Section[] }>(client, "staff-sections", {
        maker: "nissan",
        variant_id: next,
      });
      setSections(data.sections ?? []);
      setState("ready");
    } catch {
      setState("error");
      setMessage("Catalog sections are temporarily unavailable.");
    }
  }

  async function chooseSection(next: string) {
    setSectionId(next);
    setDiagrams([]);
    setSelectedDiagram(null);
    setImageUrl(null);
    setParts([]);
    setMessage(null);
    if (!next || !client) return;
    const family = families.find((x) => x.family_id === familyId);
    const variant = variants.find((x) => x.variant_id === variantId);
    const section = sections.find((x) => x.section_id === next);
    if (!family || !variant || !section) return;
    setState("loading");
    const collected: Diagram[] = [];
    let offset = 0;
    const page = 200;
    try {
      while (true) {
        const data = await catalogGatewayGet<{ diagrams: Diagram[] }>(client, "staff-diagrams", {
          maker: "nissan",
          family_slug: family.family_slug,
          variant_slug: variant.variant_slug,
          section_slug: section.section_slug,
          variant_id: variant.variant_id,
          section_id: section.section_id,
          limit: page,
          offset,
        });
        const rows = data.diagrams ?? [];
        collected.push(...rows);
        if (rows.length < page) break;
        offset += rows.length;
      }
      setDiagrams(collected);
      setState("ready");
    } catch {
      setState("error");
      setMessage("Catalog diagrams are temporarily unavailable.");
    }
  }

  async function openDiagram(diagram: Diagram) {
    if (!client) return;
    setSelectedDiagram(diagram);
    setImageUrl(null);
    setParts([]);
    setMessage(null);
    setState("loading");
    try {
      const [image, partData] = await Promise.all([
        catalogGatewayGet<DiagramImageResponse>(client, "diagram-image", {
          maker: "nissan",
          diagram_id: diagram.diagram_id,
        }),
        catalogGatewayGet<StaffPartsResponse>(client, "staff-diagram-parts", {
          maker: "nissan",
          diagram_id: diagram.diagram_id,
        }),
      ]);
      setImageUrl(image.signed_url);
      setParts(partData.parts ?? []);
      setState("ready");
    } catch {
      setState("error");
      setMessage("Diagram content is temporarily unavailable.");
    }
  }

  return (
    <div className={`${styles.shell} ${scheme === "light" ? styles.shellLight : ""}`}>
      <div className={styles.intro}>
        <div>
          <p className={styles.eyebrow}>STAFF · LIVE EPC</p>
          <h1>Nissan Catalog</h1>
          <p>
            Browse the hosted catalog live. Hierarchy and authorization come from Supabase;
            part shards and diagrams are fetched from Cloudflare R2 only when selected.
          </p>
        </div>
        <div className={styles.liveBadge}>NO CATALOG DOWNLOAD</div>
      </div>

      {familyId ? (
        <div className={styles.toolbar}>
          <button
            type="button"
            className={styles.backBtn}
            onClick={() => void chooseFamily("")}
          >
            ← All models
          </button>
        </div>
      ) : null}

      <div className={styles.cascade}>
        <label>
          <span>Model family</span>
          <select value={familyId} onChange={(e) => void chooseFamily(e.target.value)}>
            <option value="">Choose family</option>
            {families.map((row) => (
              <option key={row.family_id} value={row.family_id}>
                {row.display_name}{row.generation_label ? ` · ${row.generation_label}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Variant</span>
          <select value={variantId} disabled={!familyId} onChange={(e) => void chooseVariant(e.target.value)}>
            <option value="">Choose variant</option>
            {variants.map((row) => (
              <option key={row.variant_id} value={row.variant_id}>{row.display_name}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Section</span>
          <select value={sectionId} disabled={!variantId} onChange={(e) => void chooseSection(e.target.value)}>
            <option value="">Choose section</option>
            {sections.map((row) => (
              <option key={row.section_id} value={row.section_id}>
                {row.display_name} ({row.diagram_count})
              </option>
            ))}
          </select>
        </label>
      </div>

      {message ? <div className={styles.message}>{message}</div> : null}
      {state === "loading" ? <div className={styles.loading}>Loading live catalog…</div> : null}

      {!familyId ? (
        <EpcModelDirectory
          models={directoryModels}
          loading={state === "loading" && directoryModels.length === 0}
          scheme={scheme}
          idPrefix="staff-epc"
          onSelectModel={(slug) => void chooseFamily(slug)}
        />
      ) : !variantId && variants.length > 0 ? (
        <section className={styles.pickerSection} aria-label="Variants">
          <h2 className={styles.pickerHeading}>Choose variant ({variants.length})</h2>
          <div className={styles.pickerGrid}>
            {variants.map((row) => (
              <button
                key={row.variant_id}
                type="button"
                className={styles.pickerCard}
                onClick={() => void chooseVariant(row.variant_id)}
              >
                <strong>{row.display_name}</strong>
                {row.market ? <span>{row.market}</span> : null}
              </button>
            ))}
          </div>
        </section>
      ) : variantId && !sectionId && sections.length > 0 ? (
        <section className={styles.pickerSection} aria-label="Sections">
          <h2 className={styles.pickerHeading}>Choose section ({sections.length})</h2>
          <div className={styles.pickerGrid}>
            {sections.map((row) => (
              <button
                key={row.section_id}
                type="button"
                className={styles.pickerCard}
                onClick={() => void chooseSection(row.section_id)}
              >
                <strong>{row.display_name}</strong>
                <span>{row.diagram_count} diagrams</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {diagrams.length ? (
        <div className={styles.diagramGrid}>
          {diagrams.map((diagram) => (
            <button
              key={diagram.diagram_id}
              type="button"
              className={`${styles.diagramCard} ${selectedDiagram?.diagram_id === diagram.diagram_id ? styles.active : ""}`}
              onClick={() => void openDiagram(diagram)}
            >
              <strong>{diagram.name_en || diagram.title || "Catalog diagram"}</strong>
              <span>{diagram.diagram_kind || "diagram"}</span>
              <span>{diagram.expected_part_count ?? 0} expected parts</span>
            </button>
          ))}
        </div>
      ) : null}

      {selectedDiagram ? (
        <div className={styles.workspace}>
          <section className={styles.diagramPane}>
            <div className={styles.paneHead}>
              <div>
                <p className={styles.eyebrow}>DIAGRAM</p>
                <h2>{selectedDiagram.name_en || selectedDiagram.title || selectedDiagram.diagram_id}</h2>
              </div>
              <span>R2 signed image</span>
            </div>
            {imageUrl ? (
              <EpcDiagramCanvas
                imageUrl={imageUrl}
                title={selectedDiagram.name_en || selectedDiagram.title || undefined}
                hotspots={hotspots}
                activeOem={activeOem}
                onHoverOem={setActiveOem}
              />
            ) : (
              <div className={styles.imagePlaceholder}>Diagram image is not yet mapped into the current R2 serving manifest.</div>
            )}
          </section>

          <section className={styles.partsPane}>
            <div className={styles.paneHead}>
              <div>
                <p className={styles.eyebrow}>PART RECORDS</p>
                <h2>{parts.length} live records</h2>
              </div>
              <span>R2 serving shard</span>
            </div>
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Ref</th>
                    <th>PNC</th>
                    <th>Part</th>
                    <th>Description</th>
                    <th>Fitment</th>{onChoosePart ? <th>Purchase list</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {parts.map((part, index) => (
                    <tr
                      key={`${part.normalized_oem_number ?? part.display_oem_number ?? "part"}-${index}`}
                      className={activeOem && activeOem === (part.display_oem_number || part.normalized_oem_number) ? styles.activeRow : undefined}
                    >
                      <td>{part.callout_ref || "—"}</td>
                      <td>{part.pnc_code || "—"}</td>
                      <td>{part.display_oem_number || part.normalized_oem_number || "—"}</td>
                      <td>{part.name || part.description || part.subcategory_name || part.category_name || "Nissan catalog part"}</td>
                      <td>{[part.chassis_code, part.engine_code].filter(Boolean).join(" · ") || "Catalog applicability"}</td>{onChoosePart ? <td><button type="button" disabled={!(part.display_oem_number || part.normalized_oem_number)} onClick={() => onChoosePart({ oem: part.display_oem_number || part.normalized_oem_number || "", description: part.name || part.description || "Nissan catalog part" })}>Select part</button></td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
