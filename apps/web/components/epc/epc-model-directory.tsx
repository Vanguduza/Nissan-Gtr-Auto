"use client";

import "@gtr/ui/tokens.css";
import { useMemo, useState } from "react";
import { Calendar, ChevronRight, Globe, Search, X } from "lucide-react";
import {
  deriveEpcRegions,
  deriveEpcYearBuckets,
  filterAndGroupEpcModels,
  formatEpcModelYears,
  type EpcDirectoryModel,
} from "@/lib/epc-model-directory";
import { modelArtworkDirectUrl } from "@/lib/storefront-model-art";
import styles from "./epc-model-directory.module.css";

export function EpcModelDirectory({
  models,
  loading = false,
  scheme = "light",
  idPrefix = "epc-models",
  onSelectModel,
}: {
  models: readonly EpcDirectoryModel[];
  loading?: boolean;
  scheme?: "light" | "dark";
  idPrefix?: string;
  onSelectModel: (slug: string) => void;
}) {
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [selectedYearKey, setSelectedYearKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const regions = useMemo(() => deriveEpcRegions(models), [models]);
  const yearBuckets = useMemo(() => deriveEpcYearBuckets(models), [models]);
  const selectedYearBucket = useMemo(
    () => yearBuckets.find((bucket) => bucket.key === selectedYearKey) ?? null,
    [yearBuckets, selectedYearKey],
  );

  const groups = useMemo(
    () =>
      filterAndGroupEpcModels(models, {
        region: selectedRegion,
        yearBucket: selectedYearBucket,
        query,
      }),
    [models, selectedRegion, selectedYearBucket, query],
  );

  const visibleCount = useMemo(
    () => groups.reduce((sum, group) => sum + group.models.length, 0),
    [groups],
  );
  const hasActiveFilter = Boolean(
    selectedRegion || selectedYearKey || query.trim(),
  );

  function resetFilters() {
    setSelectedRegion(null);
    setSelectedYearKey(null);
    setQuery("");
  }

  function jumpToGroup(initial: string) {
    const target = document.getElementById(`${idPrefix}-group-${initial}`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <section
      className={`${styles.root} ${scheme === "dark" ? styles.dark : styles.light}`}
      aria-label="Choose model"
    >
      <div className={styles.header}>
        <div className={styles.headingGroup}>
          <h2 className={styles.heading}>Choose model</h2>
          <span className={styles.count} aria-live="polite">
            {visibleCount}
          </span>
        </div>
        {hasActiveFilter ? (
          <button
            type="button"
            className={styles.resetBtn}
            onClick={resetFilters}
          >
            Reset filters
          </button>
        ) : null}
      </div>

      {regions.length > 0 || yearBuckets.length > 0 ? (
        <div className={styles.filters}>
          {regions.length > 0 ? (
            <div className={styles.filterRow}>
              <span className={styles.filterLabel}>
                <Globe size={14} aria-hidden />
                <span>Sales Region</span>
              </span>
              <div
                className={styles.pillList}
                role="group"
                aria-label="Sales Region"
              >
                {regions.map((region) => {
                  const active = selectedRegion === region;
                  return (
                    <button
                      key={region}
                      type="button"
                      className={`${styles.pill} ${active ? styles.pillActive : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedRegion((cur) =>
                          cur === region ? null : region,
                        )
                      }
                    >
                      {region}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {yearBuckets.length > 0 ? (
            <div className={styles.filterRow}>
              <span className={styles.filterLabel}>
                <Calendar size={14} aria-hidden />
                <span>Years</span>
              </span>
              <div className={styles.pillList} role="group" aria-label="Years">
                {yearBuckets.map((bucket) => {
                  const active = selectedYearKey === bucket.key;
                  return (
                    <button
                      key={bucket.key}
                      type="button"
                      className={`${styles.pill} ${active ? styles.pillActive : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedYearKey((cur) =>
                          cur === bucket.key ? null : bucket.key,
                        )
                      }
                    >
                      {bucket.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={styles.searchWrap}>
        <Search size={15} className={styles.searchIcon} aria-hidden />
        <input
          type="search"
          className={styles.searchInput}
          aria-label="Search by model"
          placeholder="Search by model"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query ? (
          <button
            type="button"
            className={styles.clearSearchBtn}
            aria-label="Clear model search"
            onClick={() => setQuery("")}
          >
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className={styles.stateBox} role="status">
          Loading models…
        </div>
      ) : groups.length === 0 ? (
        <div className={styles.stateBox}>
          {models.length === 0
            ? "No models are available in the published catalog."
            : "No models match the selected filters."}
        </div>
      ) : (
        <>
          <nav className={styles.alphaBar} aria-label="Jump to model letter">
            {groups.map((group) => (
              <button
                key={group.initial}
                type="button"
                className={styles.alphaBtn}
                onClick={() => jumpToGroup(group.initial)}
              >
                {group.initial}
              </button>
            ))}
          </nav>

          <div className={styles.groupList}>
            {groups.map((group) => (
              <div
                key={group.initial}
                id={`${idPrefix}-group-${group.initial}`}
                className={styles.group}
              >
                <h3 className={styles.initial}>{group.initial}</h3>
                <ul className={styles.modelsGrid}>
                  {group.models.map((model) => {
                    const years = formatEpcModelYears(
                      model.yearStart,
                      model.yearEnd,
                    );
                    const heroUrl = modelArtworkDirectUrl(model.name);
                    return (
                      <li key={model.slug}>
                        <button
                          type="button"
                          className={styles.modelRow}
                          onClick={() => onSelectModel(model.slug)}
                        >
                          <span className={styles.modelRowLead}>
                            {heroUrl ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={heroUrl}
                                alt=""
                                loading="lazy"
                                className={styles.modelThumb}
                                onError={(e) => {
                                  e.currentTarget.style.display = "none";
                                }}
                              />
                            ) : null}
                            <span className={styles.modelText}>
                              <span className={styles.modelName}>
                                {model.name}
                              </span>
                              {years ? (
                                <span className={styles.modelYears}>{years}</span>
                              ) : null}
                            </span>
                          </span>
                          <ChevronRight
                            size={16}
                            className={styles.chevron}
                            aria-hidden
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
