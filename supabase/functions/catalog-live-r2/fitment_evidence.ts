export const MAX_CATALOGUE_ROWS = 200_000;
type Row = Record<string, unknown>;

export function normalizePart(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function checkPublishedFitment(
  rows: readonly Row[],
  partNumber: string,
  coverage: { complete: unknown; rowCount: number },
) {
  const partOf = (row: Row) => {
    const value = row?.normalized_oem_number ?? row?.display_oem_number;
    return typeof value === "string" || typeof value === "number"
      ? normalizePart(value)
      : "";
  };
  const match = partNumber && rows.find((row) => partOf(row) === partNumber);
  if (match) return { status: "VERIFIED_FIT" as const, match };

  // The reader caps each request. Missing, incomplete, or truncated coverage
  // cannot establish that the part is incompatible.
  const complete = partNumber && coverage.complete === true &&
    rows.length === coverage.rowCount && rows.length < MAX_CATALOGUE_ROWS &&
    rows.every((row) => partOf(row).length > 0);
  return {
    status: complete
      ? "VERIFIED_NOT_FIT" as const
      : "FITMENT_UNRESOLVED" as const,
  };
}
