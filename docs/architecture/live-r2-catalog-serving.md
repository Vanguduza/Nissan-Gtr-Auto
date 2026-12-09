# Live Supabase + Cloudflare R2 Catalog Serving

## Locked runtime contract

Normal catalog browsing never requires downloading the complete encrypted Nissan catalog bundle.

### Customer app / website

1. Vehicle selector reads the published vehicle master through `list_customer_vehicle_master` (rows of `catalog_r2_vehicle_master`, anon + authenticated).
2. The selected row's `id` (the R2 scope key, `VM-…`) is sent to `catalog-live-r2` as `vehicle_id`.
3. The gateway resolves the current immutable release in Supabase.
4. It reads only the selected vehicle's compact `vehicle_search` / `vehicle_fitment` shard from Cloudflare R2.
5. EPC part identities are joined to live `stock_items`, saleable stock and pricing in Supabase.
6. Customer UI receives friendly product data plus `VERIFIED_FIT`, never raw EPC browsing UI.

No full EPC file is downloaded to the browser or Android device.

### Staff / management EPC

1. Staff opens `/staff/catalog`.
2. Family → variant → section → diagram hierarchy comes from `catalog-live-r2` (`staff-families` → `staff-variants` → `staff-sections` → `staff-diagrams`). Families group the vehicle master by model; a variant is one published vehicle (`variant_id` = vehicle-master id); sections and diagram lists are derived from that vehicle's `vehicle_search` shard. The POS (web and tablet) cascade uses the same vehicle master.
3. Selecting a diagram asks `catalog-live-r2` for that diagram only.
4. The gateway reads the corresponding `diagram_parts` shard from R2.
5. The diagram image is returned as a short-lived signed R2 URL.
6. Staff can inspect PNC/OEM/applicability records and the actual diagram without downloading the catalog bundle.

The full encrypted bundle remains an optional offline/admin/disaster-recovery artifact only.

### POS offline catalogue bundle (owner decision 2026-10-02)

Tills (web POS and the Android tablet/phone POS) can download the **complete** catalogue for
offline use: every published vehicle's search shard, every diagram's part list and every diagram
image (≈7 GB). Downloading is an explicit staff action in POS Settings → Offline catalogue; normal
browsing still never requires it.

- Builder: `data-pipeline/scripts/build_pos_offline_bundle.py` (resumable). It copies the current
  release's serving objects, unchanged, into ~128 MB packs and publishes under
  `bundles/<maker>/<release>/pos-offline/` — `<build>/pack-NNNN.bin`, `<build>/vehicles.json.gz`
  (vehicle master + shard locations), `<build>/routes-NN.json.gz` (diagram id → part-list pages and
  image, bucketed by FNV-1a) and, last, `manifest.json` (format `gtr-pos-offline/1`, SHA-256 and size
  of every file).
  Production publishing reads the self-hosted API via PostgREST. The historical cloud Management API source is restricted to explicit image-limited recovery previews; stale cloud environment variables cannot select it automatically.
  The publisher binds resumable state to the release and exact input routing snapshot, verifies
  stored pack bytes before reuse, reads back all advertised files before the manifest write,
  and seals the generation before moving the active pointer. An interrupted or ambiguous
  manifest write cannot cause sealed pack/index paths to be overwritten. Damaged or superseded
  generations are retained; a fresh generation uses a unique build ID. An image-limited preview
  writes only to its own preview prefix and checkpoint, never the full manifest.
  The current release identity is checked again after complete readback and immediately
  before active manifest publication, including on sealed-generation reuse. This is not
  an atomic cross-service compare-and-swap: use a single designated publisher per release
  (the local work directory lock is not a distributed lease). Source serving objects must
  remain immutable for the selected release.
  The builder does not establish a transactionally frozen database snapshot, production R2
  byte acceptance, device performance, or production catalogue scope completeness by itself;
  those are separate release checks. Retain old builds while signed links may still be in use.
- Gateway: `catalog-live-r2` action `offline-bundle` (staff only) returns the manifest with a signed
  link per file (6 h).
- Tills download file by file, verify each SHA-256, and resume after a pause. Prices and stock are
  not in the bundle: the web POS pulls `pull_pos_offline_snapshot` with it; the tablet uses its
  existing offline sales snapshot.
- Offline, the vehicle cascade, part search (vehicle rows joined to the shop's stock), EPC sections,
  diagrams, part lists, callout boxes and images are answered on the device; online, the live
  gateway is asked first and the device copy is the fallback. Carts and payments stay online-only on
  the web; the tablet keeps its offline cash-sale queue.
- Storage: web — Origin Private File System (persistent storage requested); Android — app-private
  no-backup storage. Neither is visible to other apps or sites.
- Web limitation: the POS page must already be open (staff sign-in is verified online at page load).


### Gateway request shape

`catalog-live-r2` reads the action from the POST body (`{ "action": "staff-sections", ... }`) or the
`?action=` query parameter; the last path segment is accepted as a fallback for older clients.
Parameters come from the body or the query string. R2 credentials come from Edge secrets when set,
otherwise from Vault through `catalog_r2_runtime_config` (service role only). `health` reports
`catalog_data_ready` / `live_browsing_ready` once all vehicles in the current published vehicle master are routed and every
serving kind exists for the current release.

## R2 serving layout

Generated by `data-pipeline/scripts/build_r2_serving_indexes.mjs`:

```text
serving/nissan/<release>/
  vehicle/<hash>.ndjson.gz       # registered as vehicle_search + vehicle_fitment
  section-parts/<hash>.ndjson.gz # staff section technical rows
  diagram-parts/<hash>.ndjson.gz # staff diagram technical rows
```

Existing diagram images remain under the current R2 diagram prefix and are registered as
`object_kind=diagram_image`, keyed by the `catalog_v2` diagram id.

Supabase table `catalog_r2_serving_objects` is only a compact routing manifest. It does not duplicate
the EPC part corpus.

## Publication sequence

1. Build/normalize Nissan EPC release.
2. Publish complete customer vehicle master.
3. Run `build_r2_serving_indexes.mjs` over normalized part applicability NDJSON.
4. Upload generated `objects/` to the configured R2 bucket.
5. Run `register_r2_serving_manifest.mjs`.
6. Upload diagrams and run `publish_catalog_v2_diagram_index.mjs` to register diagram-id → R2 object mappings.
7. Validate `catalog-live-r2/health` reports serving objects and `full_catalog_download_required=false`.
8. Only then mark the release ready for verified customer fitment and full staff EPC browsing.

## Fail-closed rules

- Missing vehicle shard: do not infer fitment from visual artwork or model similarity.
- Missing/partial fitment shard: `FITMENT_UNRESOLVED`, never `VERIFIED_FIT`.
- Missing diagram mapping: staff sees catalog-republish-required state; do not fall back to unrelated diagrams.
- Customer surfaces never render OEM, PNC, diagram identifiers or EPC navigation.
- Staff EPC is technical/reference UI and remains role-protected.
