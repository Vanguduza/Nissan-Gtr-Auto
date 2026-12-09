export { epcBox, type EpcBox } from "@/lib/epc-box";

export const sameOem = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();


import type { VehicleVariant } from "./types";

/** Match the sale's exact chassis/engine. Preserve an explicitly chosen regional
 * variant, otherwise choose the stable master ID used by live fitment search. */
export function selectEpcVariant(
  variants: VehicleVariant[], chassisCode: string, engineCode: string, savedId: string | null,
): VehicleVariant | null {
  const norm = (v: string | null) => (v ?? "").trim().toUpperCase();
  if (!norm(chassisCode)) return null;
  const matches = variants.filter(v => norm(v.chassisCode) === norm(chassisCode) && norm(v.engineCode) === norm(engineCode));
  return matches.find(v => v.slug === savedId)
    ?? matches.sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)[0]
    ?? null;
}
