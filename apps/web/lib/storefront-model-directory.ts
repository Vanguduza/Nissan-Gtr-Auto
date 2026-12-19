import {
  cleanEpcModelName,
  epcFamilySlug,
  type EpcDirectoryModel,
} from "./epc-model-directory.ts";
import type { VehicleMasterRow } from "./vehicle-catalog.ts";

/** Build one directory entry per catalog model from the customer vehicle master. */
export function storefrontDirectoryModels(rows: readonly VehicleMasterRow[]): {
  models: EpcDirectoryModel[];
  variantBySlug: Map<string, string>;
} {
  const groups = new Map<
    string,
    { name: string; variant: string; yearStart: number | null; yearEnd: number | null; tokens: Set<string> }
  >();
  for (const row of rows) {
    const variant = row.modelVariant.trim();
    if (!variant) continue;
    const name = cleanEpcModelName(variant);
    const slug = epcFamilySlug(name);
    if (!slug) continue;
    let entry = groups.get(slug);
    if (!entry) {
      entry = { name, variant, yearStart: null, yearEnd: null, tokens: new Set() };
      groups.set(slug, entry);
    }
    const y = row.productionYear;
    if (y != null) {
      entry.yearStart = entry.yearStart == null ? y : Math.min(entry.yearStart, y);
      entry.yearEnd = entry.yearEnd == null ? y : Math.max(entry.yearEnd, y);
    }
    if (row.chassisCode) entry.tokens.add(row.chassisCode.trim().toUpperCase());
    if (row.engineCode) entry.tokens.add(row.engineCode.trim().toUpperCase());
  }
  const variantBySlug = new Map<string, string>();
  const models = [...groups.entries()]
    .map(([slug, e]) => {
      variantBySlug.set(slug, e.variant);
      return {
        slug,
        name: e.name,
        yearStart: e.yearStart,
        yearEnd: e.yearEnd,
        regions: [],
        searchTokens: [...e.tokens].sort(),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
  return { models, variantBySlug };
}
