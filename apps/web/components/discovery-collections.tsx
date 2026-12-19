"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Car } from "@/components/icons";
import { modelArtworkFilename } from "@/lib/storefront-model-art";
import { createWebClient } from "@/lib/supabase";
import { listVehicleMaster, VehicleCascade } from "@/lib/vehicle-catalog";
import styles from "./discovery-collections.module.css";

const preferred = [
  "navara",
  "x-trail",
  "np200",
  "note",
  "march",
  "serena",
  "tiida",
  "qashqai",
  "juke",
  "altima",
  "pathfinder",
  "elgrand",
  "murano",
];

export function DiscoveryCollections() {
  const [models, setModels] = useState<string[]>([]);
  const [art, setArt] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let active = true;
    const c = createWebClient();
    if (c)
      void listVehicleMaster(c)
        .then((r) => {
          if (!active || !r.ok) return;
          const all = VehicleCascade.models(r.data, "Nissan").filter(
            (m) => !/gt-?r/i.test(m),
          );
          const choices = preferred
            .flatMap((p) => {
              const match = all.find((m) => m.toLowerCase().includes(p));
              return match ? [match] : [];
            })
            .filter((v, i, a) => a.indexOf(v) === i)
            .slice(0, 12);
          setModels(choices);
          setArt(
            Object.fromEntries(
              choices.flatMap((model) => {
                const name = modelArtworkFilename(model);
                return name
                  ? [
                      [
                        model,
                        c.storage
                          .from("vehicle-artwork")
                          .getPublicUrl(name).data.publicUrl,
                      ],
                    ]
                  : [];
              }),
            ),
          );
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className={styles.collections}>
      {models.length > 0 && (
        <section aria-label="Shop by Nissan model">
          <header>
            <h2>Shop by Nissan model</h2>
            <Link href="/vehicle/models">All models →</Link>
          </header>
          <ul className={styles.models}>
            {models.map((model) => (
              <li key={model}>
                <Link href={"/vehicle?model=" + encodeURIComponent(model)}>
                  <span className={styles.modelArt}>
                    {art[model] && !failed[model] ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={art[model]}
                        loading="lazy"
                        alt={model}
                        onError={() =>
                          setFailed((v) => ({ ...v, [model]: true }))
                        }
                      />
                    ) : (
                      <Car size={38} aria-hidden />
                    )}
                  </span>
                  <strong>{model.replace(/^Nissan\s+/i, "")}</strong>
                  <small>Select variant</small>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
