"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ExternalLink, Images, Sparkles } from "lucide-react";
import { PriceDual } from "@/components/price-dual";
import { ProductPhotoGallery } from "@/components/product-photo-gallery";
import { StaffStorefrontProductContent } from "@/components/staff-storefront-product-content";
import { StockBadge } from "@/components/stock-badge";
import { StorefrontProductContent } from "@/components/storefront-product-content";
import { StudioImageUploader } from "@/components/studio-image-uploader";
import acct from "@/components/account.module.css";
import imgStyles from "@/components/staff-product-pages-panel.module.css";
import pdpStyles from "@/app/(storefront)/parts/[oem]/pdp.module.css";
import {
  deleteStaffProductImage,
  listStaffHomeCarousel,
  listStaffProductImages,
  listStaffProductPages,
  saveStaffProductPage,
  setStaffHomeCarousel,
  setStaffProductPrimaryImage,
  uploadStaffProductImage,
  type StaffHomeCarouselEntry,
  type StaffProductImage,
  type StaffProductPageRow,
} from "@/lib/staff-product-pages";
import { createWebClient } from "@/lib/supabase";
import ui from "./staff-customer-pdp-editor.module.css";

type Status =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "missing" }
  | { kind: "ready"; item: StaffProductPageRow };

export function StaffCustomerPdpEditor({
  itemRef,
  insightNotice = false,
}: {
  itemRef: string;
  insightNotice?: boolean;
}) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [message, setMessage] = useState<string | null>(
    insightNotice
      ? "Stock insight selected. Review sales margin and adjust price or discount only if appropriate."
      : null,
  );
  const [busy, setBusy] = useState(false);

  const [unitPrice, setUnitPrice] = useState("");
  const [discountKind, setDiscountKind] = useState<
    "none" | "percent" | "amount"
  >("none");
  const [discountValue, setDiscountValue] = useState("0");
  const [discountDescription, setDiscountDescription] = useState("");
  const [pinFeatured, setPinFeatured] = useState(false);
  const [pinMovers, setPinMovers] = useState(false);
  const [pinNewest, setPinNewest] = useState(false);
  const [pinSort, setPinSort] = useState("0");

  const [images, setImages] = useState<StaffProductImage[]>([]);
  const [carousel, setCarousel] = useState<StaffHomeCarouselEntry[]>([]);
  const [carouselRank, setCarouselRank] = useState("");
  const [carouselCaption, setCarouselCaption] = useState("");
  const [contentRefreshKey, setContentRefreshKey] = useState(0);
  const [externalEnhanceFile, setExternalEnhanceFile] = useState<File | null>(
    null,
  );

  const item = status.kind === "ready" ? status.item : null;

  const hydrateItem = useCallback((row: StaffProductPageRow) => {
    setUnitPrice(row.unit_price != null ? String(row.unit_price) : "");
    setDiscountKind(row.discount_kind);
    setDiscountValue(String(row.discount_value ?? 0));
    setDiscountDescription(row.discount_description ?? "");
    setPinFeatured(row.pin_featured);
    setPinMovers(row.pin_movers);
    setPinNewest(row.pin_newest);
    setPinSort(String(row.pin_sort ?? 0));
  }, []);

  const loadItem = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setStatus({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }
    const allRes = await listStaffProductPages(client, undefined);
    if (!allRes.ok) {
      setStatus({ kind: "error", message: allRes.error });
      return;
    }
    let found =
      allRes.data.find(
        (r) =>
          r.stock_item_id === itemRef ||
          r.oem_part_number.toUpperCase() === itemRef.toUpperCase(),
      ) ?? null;

    if (!found) {
      const searchRes = await listStaffProductPages(client, itemRef);
      if (searchRes.ok) {
        found =
          searchRes.data.find(
            (r) =>
              r.stock_item_id === itemRef ||
              r.oem_part_number.toUpperCase() === itemRef.toUpperCase(),
          ) ?? null;
      }
    }

    if (!found) {
      setStatus({ kind: "missing" });
      return;
    }
    setStatus({ kind: "ready", item: found });
    hydrateItem(found);
  }, [hydrateItem, itemRef]);

  const reloadImages = useCallback(async (stockItemId: string) => {
    const client = createWebClient();
    if (!client) return;
    const imgs = await listStaffProductImages(client, stockItemId);
    if (imgs.ok) setImages(imgs.data);
  }, []);

  const reloadCarousel = useCallback(async () => {
    const client = createWebClient();
    if (!client) return;
    const res = await listStaffHomeCarousel(client);
    if (res.ok) setCarousel(res.data);
  }, []);

  useEffect(() => {
    void loadItem();
    void reloadCarousel();
  }, [loadItem, reloadCarousel]);

  useEffect(() => {
    if (!item) return;
    void reloadImages(item.stock_item_id);
  }, [item, reloadImages]);

  useEffect(() => {
    if (!item) return;
    const entry = carousel.find((c) => c.stock_item_id === item.stock_item_id);
    setCarouselRank(entry ? String(entry.rank) : "");
    setCarouselCaption(entry?.caption ?? "");
  }, [carousel, item]);

  // Live customer price preview computed from current unsaved form inputs.
  const pricePreview = useMemo(() => {
    const list = Number(unitPrice);
    if (!Number.isFinite(list) || unitPrice.trim() === "" || list < 0) {
      return { listUsd: null as number | null, effectiveUsd: null as number | null, discVal: 0 };
    }
    const discVal = Math.max(0, Number(discountValue) || 0);
    let effective = list;
    if (discountKind === "percent") {
      effective = Math.max(0, list * (1 - Math.min(100, discVal) / 100));
    } else if (discountKind === "amount") {
      effective = Math.max(0, list - discVal);
    }
    return {
      listUsd: list,
      effectiveUsd: Math.round(effective * 100) / 100,
      discVal,
    };
  }, [discountKind, discountValue, unitPrice]);

  async function onSaveMerch(e: FormEvent) {
    e.preventDefault();
    if (!item) return;
    const price = Number(unitPrice);
    if (!Number.isFinite(price) || price < 0) {
      setMessage("Enter a valid product price (≥ 0).");
      return;
    }
    if (discountKind !== "none" && !discountDescription.trim()) {
      setMessage("Discount description is required when a discount is set.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }
    const res = await saveStaffProductPage(client, {
      stockItemId: item.stock_item_id,
      unitPrice: price,
      discountKind,
      discountValue: Number(discountValue) || 0,
      discountDescription:
        discountKind === "none" ? null : discountDescription.trim(),
      pinFeatured,
      pinMovers,
      pinNewest,
      pinSort: Number(pinSort) || 0,
    });
    setBusy(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    setMessage(
      "Saved price, discount, and home-rail pins. Shop still requires in-stock + priced.",
    );
    await loadItem();
  }

  async function onSaveCarousel(rankOverride?: number | null) {
    if (!item) return;
    const rank =
      rankOverride !== undefined
        ? rankOverride
        : carouselRank === ""
          ? null
          : Number(carouselRank);
    if (rank != null && (!Number.isInteger(rank) || rank < 1 || rank > 12)) {
      setMessage("Carousel position must be 1 to 12.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }
    const res = await setStaffHomeCarousel(client, {
      stockItemId: item.stock_item_id,
      rank,
      caption: rank == null ? null : carouselCaption.trim() || null,
    });
    setBusy(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    setMessage(
      rank == null
        ? "Removed from the home carousel."
        : `Home carousel updated (position ${rank}). Items need a retail price to show.`,
    );
    await reloadCarousel();
  }

  async function onUploadProcessedFiles(files: File[]) {
    if (!item || !files.length) return;
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setBusy(false);
      throw new Error("Supabase is not configured.");
    }
    const hadImages = images.length > 0;
    let uploaded = 0;
    for (let i = 0; i < files.length; i += 1) {
      const res = await uploadStaffProductImage(client, {
        stockItemId: item.stock_item_id,
        file: files[i],
        asPrimary: !hadImages && i === 0,
      });
      if (!res.ok) {
        setBusy(false);
        await reloadImages(item.stock_item_id);
        throw new Error(res.error);
      }
      uploaded += 1;
    }
    setBusy(false);
    await reloadImages(item.stock_item_id);
    setMessage(
      uploaded === 1
        ? "Studio product image uploaded."
        : `${uploaded} studio product images uploaded.`,
    );
  }

  async function onEnhanceExisting(img: StaffProductImage) {
    setMessage(null);
    try {
      const resp = await fetch(img.public_url);
      if (!resp.ok) throw new Error("Could not load existing image for enhancement.");
      const blob = await resp.blob();
      const rawFile = new File(
        [blob],
        img.storage_path.split("/").pop() || "product.jpg",
        { type: blob.type || "image/jpeg" },
      );
      setExternalEnhanceFile(rawFile);
      setViewMode("edit");
    } catch (err) {
      setMessage(
        err instanceof Error ? err.message : "Could not load image.",
      );
    }
  }

  async function onSelectMain(imageId: string) {
    if (!item) return;
    const current = images.find((i) => i.id === imageId);
    if (current?.is_primary) return;
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }
    const res = await setStaffProductPrimaryImage(client, imageId);
    setBusy(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    await reloadImages(item.stock_item_id);
    setMessage("Main product image updated.");
  }

  async function onRemoveImage(img: StaffProductImage) {
    if (!item) return;
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }
    const res = await deleteStaffProductImage(client, img);
    setBusy(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    await reloadImages(item.stock_item_id);
    setMessage("Image removed.");
  }

  if (status.kind === "loading") {
    return <p className={acct.muted}>Loading product page…</p>;
  }
  if (status.kind === "error") {
    return (
      <div className={ui.editorShell}>
        <Link href="/staff/crm/product-pages" className={ui.backLink}>
          <ArrowLeft size={15} aria-hidden /> All product pages
        </Link>
        <p className={acct.formStatus}>{status.message}</p>
      </div>
    );
  }
  if (status.kind === "missing" || !item) {
    return (
      <div className={ui.editorShell}>
        <Link href="/staff/crm/product-pages" className={ui.backLink}>
          <ArrowLeft size={15} aria-hidden /> All product pages
        </Link>
        <p className={acct.formStatus}>Product not found.</p>
      </div>
    );
  }

  const galleryUrls = images.map((i) => i.public_url);
  const stockState =
    item.qty_saleable > 5
      ? "in_stock"
      : item.qty_saleable > 0
        ? "low"
        : "backorder";
  const editing = viewMode === "edit";

  return (
    <div className={ui.editorShell}>
      <div className={ui.toolbar}>
        <div className={ui.toolbarGroup}>
          <Link href="/staff/crm/product-pages" className={ui.backLink}>
            <ArrowLeft size={15} aria-hidden />
            All product pages
          </Link>
          <span className={ui.badgeOem}>
            <code>{item.oem_part_number}</code>
            <span>· Qty {Number(item.qty_saleable)}</span>
          </span>
        </div>
        <div className={ui.toolbarGroup}>
          <div className={ui.modeTabs} role="group" aria-label="Editor view mode">
            <button
              type="button"
              className={`${ui.modeBtn} ${editing ? ui.modeBtnActive : ""}`}
              aria-pressed={editing}
              onClick={() => setViewMode("edit")}
            >
              Edit customer page
            </button>
            <button
              type="button"
              className={`${ui.modeBtn} ${!editing ? ui.modeBtnActive : ""}`}
              aria-pressed={!editing}
              onClick={() => setViewMode("preview")}
            >
              Customer preview
            </button>
          </div>
          <Link
            href={`/parts/${encodeURIComponent(item.stock_item_id)}`}
            target="_blank"
            rel="noopener noreferrer"
            className={ui.extLink}
          >
            Live shop page
            <ExternalLink size={14} aria-hidden />
          </Link>
        </div>
      </div>

      {message ? (
        <p className={ui.statusBar} role="status">
          {message}
        </p>
      ) : null}

      <div className={ui.pdpFrame}>
        <div className={ui.previewBanner}>
          <span>
            {editing
              ? "CUSTOMER PAGE VIEW — EDITING LIVE"
              : "CUSTOMER PREVIEW — EXACT STOREFRONT LAYOUT"}
          </span>
          <span>www.nissangtrauto.co.zw/parts/{item.stock_item_id.slice(0, 8)}…</span>
        </div>

        <article className={pdpStyles.wrap}>
          <div className={pdpStyles.galleryCol}>
            <div className={pdpStyles.gallery} aria-label="Product media">
              {galleryUrls.length > 0 ? (
                <ProductPhotoGallery
                  key={`${item.stock_item_id}-${galleryUrls.length}`}
                  photos={galleryUrls}
                  name={item.catalog_title}
                  hint="Product photos"
                />
              ) : (
                <div className={pdpStyles.photo}>
                  <Images size={28} aria-hidden />
                  <span>Photo coming soon</span>
                </div>
              )}
            </div>

            {editing ? (
              <section
                className={ui.editorCard}
                aria-labelledby="product-images-heading"
              >
                <h3 id="product-images-heading" className={ui.editorCardTitle}>
                  Product images &amp; studio enhancement
                </h3>
                <StudioImageUploader
                  disabled={busy}
                  externalSource={externalEnhanceFile}
                  onExternalHandled={() => setExternalEnhanceFile(null)}
                  onUploadProcessed={onUploadProcessedFiles}
                />

                {images.length > 0 ? (
                  <ul className={imgStyles.grid}>
                    {images.map((img) => (
                      <li
                        key={img.id}
                        className={
                          img.is_primary
                            ? `${imgStyles.card} ${imgStyles.cardMain}`
                            : imgStyles.card
                        }
                      >
                        <div className={imgStyles.thumbWrap}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            className={imgStyles.thumb}
                            src={img.public_url}
                            alt={
                              img.is_primary
                                ? `Main product image for ${item.catalog_title}`
                                : `Product image for ${item.catalog_title}`
                            }
                          />
                          {img.is_primary ? (
                            <span className={imgStyles.badge}>Main</span>
                          ) : null}
                        </div>
                        <div className={imgStyles.actions}>
                          <label className={imgStyles.radioRow}>
                            <input
                              type="radio"
                              name={`main-image-${item.stock_item_id}`}
                              checked={img.is_primary}
                              disabled={busy}
                              onChange={() => void onSelectMain(img.id)}
                            />
                            Use as main image
                          </label>
                          <div className={ui.imageCardMeta}>
                            <button
                              type="button"
                              className={ui.enhanceBtn}
                              disabled={busy}
                              onClick={() => void onEnhanceExisting(img)}
                            >
                              <Sparkles size={12} aria-hidden />
                              Studio enhance
                            </button>
                            <button
                              type="button"
                              className={imgStyles.removeBtn}
                              disabled={busy}
                              onClick={() => void onRemoveImage(img)}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={imgStyles.empty}>No product images yet.</p>
                )}
              </section>
            ) : null}
          </div>

          <div className={pdpStyles.info}>
            <div className={pdpStyles.titleRow}>
              <div>
                <p className={pdpStyles.brand}>NISSAN</p>
                <h1 className={pdpStyles.title}>{item.catalog_title}</h1>
              </div>
            </div>

            <StockBadge state={stockState} />

            <div className={pdpStyles.priceRow}>
              {pricePreview.effectiveUsd != null ? (
                <>
                  <PriceDual usd={pricePreview.effectiveUsd} zig={null} />
                  {pricePreview.listUsd != null && discountKind !== "none" ? (
                    <p className={ui.pricePreviewDiscount}>
                      Was USD {pricePreview.listUsd.toFixed(2)}
                      {discountDescription.trim()
                        ? ` · ${discountDescription.trim()}`
                        : ""}
                      {discountKind === "percent"
                        ? ` (−${pricePreview.discVal}%)`
                        : ` (−USD ${pricePreview.discVal.toFixed(2)})`}
                    </p>
                  ) : null}
                </>
              ) : (
                <p className={pdpStyles.muted}>Price on request — ask counter.</p>
              )}
            </div>

            <div className={`${pdpStyles.stickyBar} ${ui.stickyPreview}`} aria-hidden>
              <span className={pdpStyles.add}>Add to cart</span>
              <span className={pdpStyles.wish}>Wishlist</span>
              <span className={pdpStyles.wish}>Compare</span>
            </div>

            {editing ? (
              <form className={ui.editorCard} onSubmit={onSaveMerch}>
                <h2 className={ui.editorCardTitle}>
                  Edit · {item.oem_part_number}
                </h2>
                <label className={acct.field}>
                  Product price (USD retail list)
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={unitPrice}
                    onChange={(e) => setUnitPrice(e.target.value)}
                    required
                  />
                </label>

                <label className={acct.field}>
                  Discount type
                  <select
                    aria-label="Discount type"
                    value={discountKind}
                    onChange={(e) =>
                      setDiscountKind(
                        e.target.value as "none" | "percent" | "amount",
                      )
                    }
                  >
                    <option value="none">None</option>
                    <option value="percent">Percent off</option>
                    <option value="amount">Amount off (USD)</option>
                  </select>
                </label>

                {discountKind !== "none" ? (
                  <>
                    <label className={acct.field}>
                      Discount value
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={discountValue}
                        onChange={(e) => setDiscountValue(e.target.value)}
                      />
                    </label>
                    <label className={acct.field}>
                      Discount description
                      <input
                        value={discountDescription}
                        onChange={(e) => setDiscountDescription(e.target.value)}
                        placeholder="e.g. Weekend brake promo"
                        required
                      />
                    </label>
                  </>
                ) : null}

                <fieldset className={`${acct.fieldset} ${acct.staffMerchPins}`}>
                  <legend className={acct.legend}>
                    Home page rails (manual pins)
                  </legend>
                  <label className={acct.checkField}>
                    <input
                      type="checkbox"
                      className={ui.checkboxReset}
                      checked={pinFeatured}
                      onChange={(e) => setPinFeatured(e.target.checked)}
                    />
                    Pin to Featured products
                  </label>
                  <label className={acct.checkField}>
                    <input
                      type="checkbox"
                      className={ui.checkboxReset}
                      checked={pinMovers}
                      onChange={(e) => setPinMovers(e.target.checked)}
                    />
                    Pin to Fast movers
                  </label>
                  <label className={acct.checkField}>
                    <input
                      type="checkbox"
                      className={ui.checkboxReset}
                      checked={pinNewest}
                      onChange={(e) => setPinNewest(e.target.checked)}
                    />
                    Pin to Newest additions
                  </label>
                  <label className={acct.field}>
                    Pin sort (lower = earlier among pins)
                    <input
                      type="number"
                      min={0}
                      max={999}
                      step={1}
                      value={pinSort}
                      onChange={(e) => setPinSort(e.target.value)}
                    />
                  </label>
                </fieldset>

                <div className={acct.formActions}>
                  <button type="submit" className={acct.btn} disabled={busy}>
                    Save merchandising
                  </button>
                </div>
              </form>
            ) : null}

            <StorefrontProductContent
              itemId={item.stock_item_id}
              refreshKey={contentRefreshKey}
            />

            {editing ? (
              <>
                <section
                  className={ui.editorCard}
                  aria-labelledby="home-carousel-heading"
                >
                  <h3 id="home-carousel-heading" className={ui.editorCardTitle}>
                    Home page carousel
                  </h3>
                  <label className={acct.field}>
                    Position
                    <select
                      value={carouselRank}
                      onChange={(e) => setCarouselRank(e.target.value)}
                      disabled={busy}
                    >
                      <option value="">Not in carousel</option>
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={acct.field}>
                    Caption (optional)
                    <input
                      value={carouselCaption}
                      onChange={(e) => setCarouselCaption(e.target.value)}
                      maxLength={120}
                      placeholder="e.g. Weekend brake promo"
                      disabled={busy || carouselRank === ""}
                    />
                  </label>
                  <div className={acct.formActions}>
                    <button
                      type="button"
                      className={acct.btn}
                      disabled={busy}
                      onClick={() => void onSaveCarousel()}
                    >
                      Save carousel
                    </button>
                    {carousel.some(
                      (c) => c.stock_item_id === item.stock_item_id,
                    ) ? (
                      <button
                        type="button"
                        className={acct.btnGhost}
                        disabled={busy}
                        onClick={() => void onSaveCarousel(null)}
                      >
                        Remove from carousel
                      </button>
                    ) : null}
                  </div>
                </section>

                <div className={ui.editorCard}>
                  <StaffStorefrontProductContent
                    stockId={item.stock_item_id}
                    onSaved={() => setContentRefreshKey((k) => k + 1)}
                  />
                </div>
              </>
            ) : null}

            <section className={pdpStyles.block}>
              <h2>Fulfillment</h2>
              <p>
                Choose <strong>click &amp; collect</strong> or{" "}
                <strong>dispatch</strong> at checkout.
              </p>
            </section>
          </div>
        </article>
      </div>
    </div>
  );
}
