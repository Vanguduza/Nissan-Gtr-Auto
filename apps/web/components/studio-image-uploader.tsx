"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Sparkles, Upload, X } from "lucide-react";
import {
  processStudioProductFile,
  type ProcessedStudioFile,
  type StudioEnhanceStrength,
  type StudioImageMode,
} from "@/lib/studio-product-image";
import styles from "./studio-image-uploader.module.css";

type PendingItem = {
  key: string;
  raw: File;
  processed: ProcessedStudioFile | null;
  error: string | null;
};

export function StudioImageUploader({
  disabled = false,
  externalSource = null,
  onExternalHandled,
  onUploadProcessed,
}: {
  disabled?: boolean;
  /** Optional raw file queued externally (e.g. clicking "Studio enhance" on an existing gallery photo). */
  externalSource?: File | null;
  onExternalHandled?: () => void;
  onUploadProcessed: (files: File[]) => Promise<void>;
}) {
  const [queue, setQueue] = useState<PendingItem[]>([]);
  const [mode, setMode] = useState<StudioImageMode>("studio_white");
  const [tolerance, setTolerance] = useState(34);
  const [strength, setStrength] = useState<StudioEnhanceStrength>("balanced");
  const [processing, setProcessing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewUrlsRef = useRef<string[]>([]);

  const trackUrl = (u: string) => {
    previewUrlsRef.current.push(u);
  };

  const revokeAll = useCallback(() => {
    for (const u of previewUrlsRef.current) {
      URL.revokeObjectURL(u);
    }
    previewUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      revokeAll();
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
    };
  }, [revokeAll]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    dialogRef.current?.close();
    setCameraOpen(false);
  }, []);

  async function openWebcam() {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Live camera is not available on this browser. Use Take photo or Upload from gallery.");
      return;
    }
    setCameraOpen(true);
    dialogRef.current?.showModal();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      setCameraError("Camera permission denied or unavailable.");
    }
  }

  async function captureFrame() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.92),
    );
    if (!blob) return;
    const captured = new File([blob], `camera-${Date.now()}.jpg`, {
      type: "image/jpeg",
    });
    stopCamera();
    enqueueFiles([captured]);
  }

  const processItems = useCallback(
    async (
      rawItems: PendingItem[],
      nextMode: StudioImageMode,
      nextTol: number,
      nextStrength: StudioEnhanceStrength,
    ) => {
      if (rawItems.length === 0) return;
      setProcessing(true);
      setError(null);
      const next: PendingItem[] = [];
      for (const item of rawItems) {
        try {
          const processed = await processStudioProductFile(item.raw, {
            mode: nextMode,
            tolerance: nextTol,
            strength: nextStrength,
            outputSize: 1200,
          });
          trackUrl(processed.originalUrl);
          if (processed.previewUrl !== processed.originalUrl) {
            trackUrl(processed.previewUrl);
          }
          next.push({ ...item, processed, error: null });
        } catch (err) {
          next.push({
            ...item,
            processed: null,
            error: err instanceof Error ? err.message : "Could not process image.",
          });
        }
      }
      setQueue(next);
      setProcessing(false);
    },
    [],
  );

  const enqueueFiles = useCallback(
    (files: File[]) => {
      const valid = files.filter((f) => /^image\/(jpeg|jpg|png|webp)$/i.test(f.type));
      if (!valid.length) {
        setError("Choose JPEG, PNG, or WebP images.");
        return;
      }
      revokeAll();
      const seeded: PendingItem[] = valid.map((raw, i) => ({
        key: `${Date.now()}-${i}-${raw.name}`,
        raw,
        processed: null,
        error: null,
      }));
      setQueue(seeded);
      void processItems(seeded, mode, tolerance, strength);
    },
    [mode, processItems, revokeAll, strength, tolerance],
  );

  useEffect(() => {
    if (!externalSource) return;
    enqueueFiles([externalSource]);
    onExternalHandled?.();
  }, [enqueueFiles, externalSource, onExternalHandled]);

  function reprocess(
    nextMode: StudioImageMode,
    nextTol: number,
    nextStrength: StudioEnhanceStrength,
  ) {
    setMode(nextMode);
    setTolerance(nextTol);
    setStrength(nextStrength);
    if (queue.length > 0) {
      revokeAll();
      void processItems(
        queue.map((q) => ({ ...q, processed: null, error: null })),
        nextMode,
        nextTol,
        nextStrength,
      );
    }
  }

  async function saveAndUpload() {
    const ready = queue.flatMap((q) => (q.processed ? [q.processed.file] : []));
    if (!ready.length) return;
    setUploading(true);
    setError(null);
    try {
      await onUploadProcessed(ready);
      revokeAll();
      setQueue([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  function clearQueue() {
    revokeAll();
    setQueue([]);
    setError(null);
  }

  const readyCount = queue.filter((q) => q.processed).length;

  return (
    <div className={styles.wrap}>
      <div className={styles.triggerRow}>
        <label className={styles.actionBtn}>
          <Camera size={16} aria-hidden />
          <span>Take photo</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={disabled || uploading}
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (list.length) enqueueFiles(list);
            }}
          />
        </label>

        <button
          type="button"
          className={styles.actionBtn}
          disabled={disabled || uploading}
          onClick={() => void openWebcam()}
        >
          <Camera size={16} aria-hidden />
          <span>Use webcam</span>
        </button>

        <label className={styles.actionBtn}>
          <Upload size={16} aria-hidden />
          <span>Upload from gallery</span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={disabled || uploading}
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (list.length) enqueueFiles(list);
            }}
          />
        </label>
      </div>

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      {queue.length > 0 ? (
        <section className={styles.processorCard} aria-label="Studio product photo processor">
          <div className={styles.processorHead}>
            <h4 className={styles.processorTitle}>
              <Sparkles size={15} aria-hidden style={{ verticalAlign: "-2px", marginRight: 5 }} />
              Studio photo processor ({queue.length})
            </h4>
            <button
              type="button"
              className={styles.actionBtn}
              disabled={uploading}
              onClick={clearQueue}
            >
              <X size={14} aria-hidden />
              <span>Cancel</span>
            </button>
          </div>

          <div className={styles.controls}>
            <div className={styles.modeGroup} role="group" aria-label="Processing mode">
              {(
                [
                  ["studio_white", "White studio background + enhance"],
                  ["enhance_only", "Enhance only"],
                  ["original", "Original"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`${styles.modePill} ${mode === value ? styles.modePillActive : ""}`}
                  aria-pressed={mode === value}
                  disabled={processing || uploading}
                  onClick={() => reprocess(value, tolerance, strength)}
                >
                  {label}
                </button>
              ))}
            </div>

            {mode === "studio_white" ? (
              <label className={styles.sliderLabel}>
                Background sensitivity
                <input
                  type="range"
                  min={10}
                  max={75}
                  step={1}
                  value={tolerance}
                  disabled={processing || uploading}
                  onChange={(e) => reprocess(mode, Number(e.target.value), strength)}
                />
                <span>{tolerance}</span>
              </label>
            ) : null}

            {mode !== "original" ? (
              <label className={styles.sliderLabel}>
                Enhancement
                <select
                  value={strength}
                  disabled={processing || uploading}
                  onChange={(e) =>
                    reprocess(mode, tolerance, e.target.value as StudioEnhanceStrength)
                  }
                >
                  <option value="balanced">Balanced</option>
                  <option value="crisp">Crisp</option>
                </select>
              </label>
            ) : null}
          </div>

          {processing ? (
            <p className={styles.status} role="status">
              Removing background &amp; enhancing product…
            </p>
          ) : null}

          <div className={styles.compareGrid}>
            {queue.map((item) => (
              <div key={item.key} className={styles.compareItem}>
                <div className={styles.previewBox}>
                  <span>Original raw</span>
                  {item.processed ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      className={styles.previewImg}
                      src={item.processed.originalUrl}
                      alt={`Original ${item.raw.name}`}
                    />
                  ) : (
                    <div className={styles.previewImg} />
                  )}
                </div>
                <div className={styles.previewBox}>
                  <span>
                    {mode === "studio_white"
                      ? item.processed && !item.processed.backgroundRemoved
                        ? "Enhanced (fallback)"
                        : "Studio white BG"
                      : mode === "enhance_only"
                        ? "Enhanced"
                        : "Original"}
                  </span>
                  {item.processed ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      className={styles.previewImg}
                      src={item.processed.previewUrl}
                      alt={`Processed ${item.raw.name}`}
                    />
                  ) : (
                    <div className={styles.previewImg} />
                  )}
                </div>
                {item.error ? <p className={styles.error}>{item.error}</p> : null}
              </div>
            ))}
          </div>

          <div className={styles.footerActions}>
            <button
              type="button"
              className={`${styles.actionBtn} ${styles.actionBtnPrimary}`}
              disabled={processing || uploading || readyCount === 0}
              onClick={() => void saveAndUpload()}
            >
              {uploading
                ? "Uploading…"
                : `Save & upload ${readyCount} product image${readyCount === 1 ? "" : "s"}`}
            </button>
          </div>
        </section>
      ) : null}

      <dialog ref={dialogRef} className={styles.cameraDialog} aria-label="Camera capture">
        <video ref={videoRef} className={styles.video} playsInline muted />
        {cameraError ? <p className={styles.error} role="alert">{cameraError}</p> : null}
        <div className={styles.cameraActions}>
          <button type="button" className={styles.actionBtn} onClick={stopCamera}>
            Close
          </button>
          {cameraOpen && !cameraError ? (
            <button
              type="button"
              className={`${styles.actionBtn} ${styles.actionBtnPrimary}`}
              onClick={() => void captureFrame()}
            >
              Capture photo
            </button>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
