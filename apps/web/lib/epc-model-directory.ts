export type EpcDirectoryModel = {
  slug: string;
  name: string;
  yearStart: number | null;
  yearEnd: number | null;
  regions: string[];
  searchTokens?: string[];
};

export type EpcYearBucket = {
  key: string;
  label: string;
  start: number;
  end: number;
};

export type EpcModelGroup = {
  initial: string;
  models: EpcDirectoryModel[];
};

export type EpcVehicleMasterLike = {
  model_family: string;
  year_start: number | null;
  year_end: number | null;
  sales_region: string | null;
  chassis_code?: string | null;
  engine_code?: string | null;
};

const KNOWN_REGION_ORDER = [
  "U.S.A.",
  "Japan",
  "Europe",
  "Middle East",
  "Canada",
  "Australia",
  "General",
] as const;

export function epcFamilySlug(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function cleanEpcModelName(displayName: string): string {
  return displayName.trim().replace(/^Nissan\s+/i, "");
}

export function normalizeEpcRegion(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  return trimmed || "General";
}

export function orderEpcRegions(regions: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const raw of regions) {
    const cleaned = raw.trim();
    if (cleaned) unique.add(cleaned);
  }
  return [...unique].sort((a, b) => {
    const ai = KNOWN_REGION_ORDER.indexOf(
      a as (typeof KNOWN_REGION_ORDER)[number],
    );
    const bi = KNOWN_REGION_ORDER.indexOf(
      b as (typeof KNOWN_REGION_ORDER)[number],
    );
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

function minYear(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : Math.min(a, b);
}

function maxYear(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : Math.max(a, b);
}

function compareModels(a: EpcDirectoryModel, b: EpcDirectoryModel): number {
  return a.name.localeCompare(b.name, "en", {
    numeric: true,
    sensitivity: "base",
  });
}

export function aggregateEpcModelsFromVehicles(
  rows: readonly EpcVehicleMasterLike[],
): EpcDirectoryModel[] {
  const groups = new Map<
    string,
    {
      slug: string;
      name: string;
      yearStart: number | null;
      yearEnd: number | null;
      regions: Set<string>;
      searchTokens: Set<string>;
    }
  >();

  for (const row of rows) {
    const rawName = row.model_family?.trim();
    if (!rawName) continue;
    const slug = epcFamilySlug(rawName);
    if (!slug) continue;
    let entry = groups.get(slug);
    if (!entry) {
      entry = {
        slug,
        name: rawName,
        yearStart: null,
        yearEnd: null,
        regions: new Set<string>(),
        searchTokens: new Set<string>(),
      };
      groups.set(slug, entry);
    }
    entry.yearStart = minYear(entry.yearStart, row.year_start ?? null);
    entry.yearEnd = maxYear(entry.yearEnd, row.year_end ?? null);
    entry.regions.add(normalizeEpcRegion(row.sales_region));
    const chassis = (row.chassis_code ?? "").trim().toUpperCase();
    if (chassis) entry.searchTokens.add(chassis);
    const engine = (row.engine_code ?? "").trim().toUpperCase();
    if (engine) entry.searchTokens.add(engine);
  }

  return [...groups.values()]
    .map((entry) => ({
      slug: entry.slug,
      name: entry.name,
      yearStart: entry.yearStart,
      yearEnd: entry.yearEnd,
      regions: orderEpcRegions(entry.regions),
      searchTokens: [...entry.searchTokens].sort(),
    }))
    .sort(compareModels);
}

export function deriveEpcRegions(
  models: readonly EpcDirectoryModel[],
): string[] {
  const all: string[] = [];
  for (const model of models) {
    for (const region of model.regions) all.push(region);
  }
  return orderEpcRegions(all);
}

function modelOverlapsRange(
  model: EpcDirectoryModel,
  start: number,
  end: number,
): boolean {
  if (model.yearStart == null && model.yearEnd == null) return false;
  const lo = model.yearStart ?? model.yearEnd ?? start;
  const hi = model.yearEnd ?? model.yearStart ?? end;
  return lo <= end && hi >= start;
}

export function deriveEpcYearBuckets(
  models: readonly EpcDirectoryModel[],
): EpcYearBucket[] {
  let minY: number | null = null;
  let maxY: number | null = null;
  for (const model of models) {
    if (model.yearStart != null) minY = minYear(minY, model.yearStart);
    if (model.yearEnd != null) maxY = maxYear(maxY, model.yearEnd);
    if (model.yearStart != null) maxY = maxYear(maxY, model.yearStart);
    if (model.yearEnd != null) minY = minYear(minY, model.yearEnd);
  }
  if (minY == null || maxY == null) return [];

  const firstDecade = Math.floor(minY / 10) * 10;
  const lastDecade = Math.floor(maxY / 10) * 10;
  const buckets: EpcYearBucket[] = [];
  for (let decade = lastDecade; decade >= firstDecade; decade -= 10) {
    const start = decade;
    const end = decade + 9;
    if (models.some((model) => modelOverlapsRange(model, start, end))) {
      buckets.push({
        key: `${start}-${end}`,
        label: `${start} - ${end}`,
        start,
        end,
      });
    }
  }
  return buckets;
}

export function formatEpcModelYears(
  yearStart: number | null,
  yearEnd: number | null,
): string {
  if (yearStart == null && yearEnd == null) return "";
  if (yearStart != null && yearEnd != null) {
    return yearStart === yearEnd
      ? String(yearStart)
      : `${yearStart} - ${yearEnd}`;
  }
  if (yearStart != null) return `${yearStart} -`;
  return `- ${yearEnd}`;
}

export function modelInitial(name: string): string {
  const match = name.trim().match(/[0-9A-Za-z]/);
  return match ? match[0].toUpperCase() : "#";
}

function compareInitials(a: string, b: string): number {
  const rank = (ch: string) =>
    /^[0-9]$/.test(ch) ? 0 : /^[A-Z]$/.test(ch) ? 1 : 2;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  return a.localeCompare(b);
}

export function filterAndGroupEpcModels(
  models: readonly EpcDirectoryModel[],
  filters: {
    region?: string | null;
    yearBucket?: EpcYearBucket | null;
    query?: string;
  } = {},
): EpcModelGroup[] {
  const region = filters.region?.trim() || null;
  const yearBucket = filters.yearBucket ?? null;
  const terms = (filters.query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const matched = models.filter((model) => {
    if (region && !model.regions.includes(region)) return false;
    if (yearBucket && !modelOverlapsRange(model, yearBucket.start, yearBucket.end)) {
      return false;
    }
    if (terms.length > 0) {
      const haystack = [
        model.name,
        model.slug,
        ...(model.searchTokens ?? []),
      ]
        .join(" ")
        .toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });

  const byInitial = new Map<string, EpcDirectoryModel[]>();
  for (const model of [...matched].sort(compareModels)) {
    const initial = modelInitial(model.name);
    const list = byInitial.get(initial);
    if (list) list.push(model);
    else byInitial.set(initial, [model]);
  }

  return [...byInitial.entries()]
    .sort(([a], [b]) => compareInitials(a, b))
    .map(([initial, groupModels]) => ({ initial, models: groupModels }));
}
