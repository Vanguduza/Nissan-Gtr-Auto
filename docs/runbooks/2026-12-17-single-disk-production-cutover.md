# Single-Disk Production Cutover Runbook (2026-12-17)

Use this procedure to promote the reconciled canonical release candidate to production on the single-disk `van-trading-core` host **without adding external cloud block storage**, while preserving all Project Truth, RLS, payment fail-closed, and rollback controls.

---

## 1. Preconditions & Preflight Gate

Run from the clean canonical checkout before pushing or modifying live services:

```bash
python3 scripts/verify_production_cutover_preflight.py --live
```

Confirm `"ok": true`, all 6 app `release-check` entries pass, `database_baseline_ok` is `true`, and `/` has at least `2 GiB` free for core database backup + staging rehearsal (`4 GiB` free before running optional Phase 6 WAHA image import).

---

## 2. Publish Canonical `main` & Verify Hosted CI (Phase 1 Completion)

From the authorized `ubuntu` profile with GitHub push access:

```bash
cd /home/ubuntu/gtr-paynow-prod-20261213
git push origin feature/paynow-express-session-lifecycle-20261211
git push origin feat/omnichannel-customer-service-20261211
git push origin release/canonical-main-20261217
```

Open/update the canonical PR into `main`, verify all 15 hosted GitHub Actions workflows succeed on the exact merge head (Web, CI `Migrate + SQL smoke`, Hybrid WAHA, Payment Security, Android apps, Android POS, Android 16KB emulator, iOS Xcode 26, Semgrep, Checkov), then merge/fast-forward `origin/main`.

After `origin/main` updates, verify authoritative remote alignment:

```bash
git checkout main && git pull --ff-only origin main
for app in customer-android pos-android management-android delivery-android web ios; do
  python3 scripts/project_truth_guard.py release-check --app "$app" --production-source
done
```

---

## 3. Database Backup, Isolated Staging Rehearsal & `gtr_prod` Migration (Phase 2)

Never replay the fresh-install baseline (`20260723000000_*`) onto `gtr_prod` or reset production.

### Recommended Turnkey Cutover Command

1. **Non-root dry-run verification** (runs preflight checks, compiles all 36 Edge bundles, and previews the execution plan without modifying the host):
   ```bash
   python3 scripts/apply_self_hosted_backend_cutover.py --dry-run --live
   ```
2. **Root production cutover execution** (after `main` is pushed and pulled locally; dumps `gtr_prod` via `--dump-user supabase_admin`, restores and rehearses pending forward migrations on a disposable staging DB as `postgres`, applies them to `gtr_prod` with `supabase_migrations.schema_migrations` tracking, backs up and deploys all 36 Edge bundles to `/srv/dial-supabase/projects/nissan-gtr/functions/<slug>/index.ts`—automatically prepending the Node global shim for `@aws-sdk/client-s3` functions `catalog-live-r2` and `catalog-offline-release`, verifying `main/index.ts` `NO_VERIFY_JWT`, and preserving `main/` and `deno.jsonc`—syncs `/opt/nissan-gtr/storefront-index`, resets/enables search timers, and re-runs live endpoint verification):
   ```bash
   sudo python3 scripts/apply_self_hosted_backend_cutover.py --apply --confirm-production-cutover
   ```

### Manual Reference / Fallback Steps

1. **Take a restorable production dump:**
   ```bash
   BACKUP_DIR="/var/backups/nissan-gtr"
   sudo install -d -m 0700 "$BACKUP_DIR"
   STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
   sudo docker exec supabase-db pg_dump -U postgres -Fc gtr_prod > "${BACKUP_DIR}/gtr_prod_${STAMP}.dump"
   sha256sum "${BACKUP_DIR}/gtr_prod_${STAMP}.dump" | sudo tee "${BACKUP_DIR}/gtr_prod_${STAMP}.dump.sha256"
   ```
2. **Rehearse non-destructive forward migrations on a temporary staging DB:**
   ```bash
   sudo docker exec supabase-db createdb -U postgres gtr_staging_rehearsal
   trap 'sudo docker exec supabase-db dropdb -U postgres --if-exists gtr_staging_rehearsal' EXIT
   sudo docker exec -i supabase-db pg_restore -U postgres -d gtr_staging_rehearsal --no-owner < "${BACKUP_DIR}/gtr_prod_${STAMP}.dump"
   for f in $(python3 scripts/verify_production_cutover_preflight.py | python3 -c 'import json,sys; [print(m["file"]) for m in json.load(sys.stdin)["forward_migrations"]]'); do
     echo "Rehearsing $f"
     sudo docker exec -i supabase-db psql -U postgres -d gtr_staging_rehearsal -1 -X -v ON_ERROR_STOP=1 < "$f"
   done
   ```
3. **Apply verified forward migrations to `gtr_prod` & deploy all 36 Edge Functions:**
   - Apply the exact `forward_migrations` list in order to `gtr_prod` inside transaction-safe `psql -1 -X -v ON_ERROR_STOP=1` calls and record each version in `supabase_migrations.schema_migrations`.
   - Deploy compiled bundles (`python3 scripts/check_edge_bundles.py --output /tmp/gtr-edge-bundles`) to `/srv/dial-supabase/projects/nissan-gtr/functions/<slug>/index.ts` while preserving `main/` and `deno.jsonc`, keeping `WAHA_*_ENABLED=0` and `PAYNOW_MOBILE_EXPRESS_*_ENABLED=0` until each provider's live UAT step.
4. **Restore storefront search indexers (`RAG-03`):**
   - Sync updated indexer scripts and TypeScript modules to `/opt/nissan-gtr/storefront-index` (preserving `node_modules/` and `infra/`), reset the stale Dec 10 failed state, and enable timers:
     ```bash
     sudo systemctl reset-failed nissan-gtr-storefront-vector.service
     sudo systemctl enable --now nissan-gtr-storefront-retail.timer nissan-gtr-storefront-vector.timer
     ```

---

## 4. Vercel Web Promotion, Payments UAT & Signed Mobile Releases (Phases 3–5)

1. **Web (`apps/web`):** Release the Vercel production deployment hold on `main` (see [`vercel-web-deploy.md`](../guides/vercel-web-deploy.md)), confirm `https://www.nissangtrauto.co.zw` serves the published `main` SHA, and run `node scripts/check-public-production.mjs`.
2. **Paynow USD & ZiG UAT:** Execute live low-value USD and ZiG hosted transactions (and set `PAYNOW_MOBILE_EXPRESS_USD_ENABLED=1` / `PAYNOW_MOBILE_EXPRESS_ZIG_ENABLED=1` / `PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED=1` once EcoCash/OneMoney Mobile Express UAT receipts are captured). Keep ContiPay hidden (`503` fail-closed) until merchant HMAC signing UAT is completed.
3. **Native Mobile (`android-release.yml` & `ios.yml`):** Run signed release workflows strictly from `origin/main` and complete physical hardware sign-off (POS tablet PowerSync + SQLCipher offline outbox + ESC/POS printer/drawer + QR scanner; Delivery foreground GPS + MapLibre/OSRM + POD signature/photo; Customer Android & iOS OAuth, quotations, case history, checkout).

---

## 5. Optional Single-Disk Hybrid WAHA Turn-Up Without Extra Block Storage (Phase 6)

Because external cloud block storage cannot be attached to `van-trading-core`, isolate WhatsApp session writes in a **pre-allocated, non-sparse ext4 loopback filesystem** (`loop,nodev,nosuid,noexec`, mode `0700`) so session growth has a distinct kernel `st_dev` and hard byte ceiling:

```bash
# 1. Non-root read-only single-disk capacity check
python3 scripts/provision_waha_loopback_session.py --plan \
  --backing-file /var/lib/nissan-gtr/waha-sessions.ext4 \
  --mount-dir /var/lib/nissan-gtr/waha-sessions \
  --docker-root /var/lib/docker \
  --containerd-root /var/lib/containerd \
  --archive-dir /home/ubuntu/gtr-artifact-custody \
  --backing-bytes 402653184 \
  --image-bytes 1825576607 \
  --archive-bytes 0 \
  --rollback-bytes 750000000 \
  --session-bytes 201326592 \
  --session-reserve-bytes 67108864 \
  --reserve-bytes 1073741824

# 2. Root pre-allocation + ext4 mount + distinct-device verification
sudo install -d -m 0700 /var/lib/nissan-gtr
sudo python3 scripts/provision_waha_loopback_session.py --apply \
  --backing-file /var/lib/nissan-gtr/waha-sessions.ext4 \
  --mount-dir /var/lib/nissan-gtr/waha-sessions \
  --docker-root /var/lib/docker \
  --containerd-root /var/lib/containerd \
  --archive-dir /home/ubuntu/gtr-artifact-custody \
  --backing-bytes 402653184 \
  --image-bytes 1825576607 \
  --archive-bytes 0 \
  --rollback-bytes 750000000 \
  --session-bytes 201326592 \
  --session-reserve-bytes 67108864 \
  --reserve-bytes 1073741824 \
  --owner-uid 1000 --owner-gid 1000

sudo python3 scripts/verify_waha_staging_storage.py \
  --docker-root /var/lib/docker \
  --containerd-root /var/lib/containerd \
  --archive-dir /home/ubuntu/gtr-artifact-custody \
  --session-dir /var/lib/nissan-gtr/waha-sessions \
  --image-bytes 1825576607 \
  --archive-bytes 0 \
  --rollback-bytes 750000000 \
  --session-bytes 201326592 \
  --session-reserve-bytes 67108864 \
  --reserve-bytes 1073741824
```

(Pass `--archive-bytes 0` above because the custody ZIPs are already stored on disk in `/home/ubuntu/gtr-artifact-custody`.)

Then import the custody ARM64 WAHA image, run `scripts/verify_waha_linked_staging.py`, verify GPG session archive roundtrip (`scripts/waha_session_archive.py`), pair the designated WhatsApp number, and enable `WAHA_STAFF_INBOX_ENABLED=1` and `WAHA_CUSTOMER_LINK_ENABLED=1`.
