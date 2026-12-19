/**
 * Zero-dependency client-side studio product image processor ($0.00 API cost).
 *
 * Isolates automotive parts from raw camera / workshop / gallery backgrounds onto
 * a pure #FFFFFF studio canvas, centers and frames the part with a subtle contact
 * shadow, and applies gentle white-balance, auto-levels, contrast, vibrance, and
 * unsharp-mask enhancement to foreground pixels only.
 */

export type StudioImageMode = "studio_white" | "enhance_only" | "original";
export type StudioEnhanceStrength = "balanced" | "crisp";

export type StudioImageOptions = {
  mode?: StudioImageMode;
  /** Border-seeded background removal tolerance (10–75). Default: 34. */
  tolerance?: number;
  /** Foreground enhancement intensity. Default: "balanced". */
  strength?: StudioEnhanceStrength;
  /** Output square canvas size for studio_white mode. Default: 1200. */
  outputSize?: number;
};

export type RgbaBuffer = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export type StudioPixelResult = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  backgroundRemoved: boolean;
  foregroundFraction: number;
  cropBox: { x: number; y: number; width: number; height: number };
};

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

/** Perceptually weighted RGB distance ("redmean" approximation) in ~0..765 scale, normalized to ~0..255. */
function colorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const weighted =
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db;
  return Math.sqrt(weighted) / 3;
}

type RgbSample = { r: number; g: number; b: number };

/** Quantize outer border strips into up to 6 representative background color clusters. */
function sampleBorderPalette(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): RgbSample[] {
  const bandX = Math.max(1, Math.round(width * 0.04));
  const bandY = Math.max(1, Math.round(height * 0.04));
  const step = Math.max(1, Math.floor(Math.max(width, height) / 140));
  const bins = new Map<string, { r: number; g: number; b: number; n: number }>();

  const push = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    if (data[idx + 3] < 40) return;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const entry = bins.get(key);
    if (entry) {
      entry.r += r;
      entry.g += g;
      entry.b += b;
      entry.n += 1;
    } else {
      bins.set(key, { r, g, b, n: 1 });
    }
  };

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < bandX; x += step) push(x, y);
    for (let x = Math.max(0, width - bandX); x < width; x += step) push(x, y);
  }
  for (let x = 0; x < width; x += step) {
    for (let y = 0; y < bandY; y += step) push(x, y);
    for (let y = Math.max(0, height - bandY); y < height; y += step) push(x, y);
  }

  const ranked = [...bins.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .map((e) => ({
      r: e.r / e.n,
      g: e.g / e.n,
      b: e.b / e.n,
    }));

  if (ranked.length === 0) {
    return [{ r: 255, g: 255, b: 255 }];
  }
  return ranked;
}

function minPaletteDistance(
  r: number,
  g: number,
  b: number,
  palette: readonly RgbSample[],
): number {
  let best = Infinity;
  for (let i = 0; i < palette.length; i += 1) {
    const s = palette[i];
    const d = colorDist(r, g, b, s.r, s.g, s.b);
    if (d < best) best = d;
  }
  return best;
}

/** Build luminance edge-magnitude map (3x3 Sobel) to stop flood-fill leaking across crisp part edges. */
function computeEdgeMap(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Float32Array {
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const p = i * 4;
    lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  const edge = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        -lum[i - width - 1] +
        lum[i - width + 1] -
        2 * lum[i - 1] +
        2 * lum[i + 1] -
        lum[i + width - 1] +
        lum[i + width + 1];
      const gy =
        -lum[i - width - 1] -
        2 * lum[i - width] -
        lum[i - width + 1] +
        lum[i + width - 1] +
        2 * lum[i + width] +
        lum[i + width + 1];
      edge[i] = Math.hypot(gx, gy) * 0.25;
    }
  }
  return edge;
}

/**
 * 8-connected border-seeded flood-fill background isolation.
 * Marks pixels reachable from the image edges that closely match either the
 * border background clusters or their immediate flood neighbor, halting at strong edges.
 */
function buildBackgroundMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance: number,
): Uint8Array {
  const total = width * height;
  const bg = new Uint8Array(total);
  const palette = sampleBorderPalette(data, width, height);
  const edges = computeEdgeMap(data, width, height);
  const edgeStop = 18 + tolerance * 0.9;
  const stepTol = Math.max(8, tolerance * 0.52);
  const globalTol = tolerance * 1.15;

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const seed = (x: number, y: number) => {
    const idx = y * width + x;
    if (bg[idx]) return;
    const p = idx * 4;
    if (data[p + 3] < 40) {
      bg[idx] = 1;
      queue[tail++] = idx;
      return;
    }
    const d = minPaletteDistance(data[p], data[p + 1], data[p + 2], palette);
    if (d <= globalTol * 1.1) {
      bg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    seed(x, 0);
    seed(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    seed(0, y);
    seed(width - 1, y);
  }

  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const cp = cur * 4;
    const cr = data[cp];
    const cg = data[cp + 1];
    const cb = data[cp + 2];

    for (let d = 0; d < dirs.length; d += 1) {
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (bg[nIdx]) continue;
      const np = nIdx * 4;
      if (data[np + 3] < 40) {
        bg[nIdx] = 1;
        queue[tail++] = nIdx;
        continue;
      }
      if (edges[nIdx] > edgeStop) continue;
      const nr = data[np];
      const ng = data[np + 1];
      const nb = data[np + 2];
      const distNeighbor = colorDist(cr, cg, cb, nr, ng, nb);
      const distPalette = minPaletteDistance(nr, ng, nb, palette);
      if (distPalette <= globalTol || (distNeighbor <= stepTol && distPalette <= globalTol * 1.45)) {
        bg[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }

  // Also clear bright near-white border specks even when separated by thin noise.
  for (let i = 0; i < total; i += 1) {
    if (bg[i]) continue;
    const p = i * 4;
    if (data[p + 3] < 20) {
      bg[i] = 1;
    }
  }

  return bg;
}

/** Smooth 2px alpha feather pass around the background/foreground boundary. */
function buildSoftAlpha(
  bg: Uint8Array,
  origAlpha: Uint8ClampedArray,
  width: number,
  height: number,
): Float32Array {
  const total = width * height;
  const fg = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    fg[i] = bg[i] ? 0 : origAlpha[i] / 255;
  }

  // 1px morphological closing on small interior background pinholes inside foreground.
  const closed = new Float32Array(fg);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      if (fg[i] === 0) {
        let solidNeighbors = 0;
        if (fg[i - 1] > 0.5) solidNeighbors += 1;
        if (fg[i + 1] > 0.5) solidNeighbors += 1;
        if (fg[i - width] > 0.5) solidNeighbors += 1;
        if (fg[i + width] > 0.5) solidNeighbors += 1;
        if (solidNeighbors >= 3) closed[i] = 1;
      }
    }
  }

  // Feather only along boundary pixels (keeps interior opaque and exterior pure white).
  const out = new Float32Array(closed);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      let bgCount = 0;
      let fgSum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const val = closed[(y + dy) * width + (x + dx)];
          fgSum += val;
          if (val < 0.05) bgCount += 1;
        }
      }
      if (bgCount > 0 && bgCount < 9) {
        const blurred = fgSum / 9;
        // Slight inward choke removes light fringe halos against #FFFFFF.
        out[i] = Math.max(0, Math.min(1, (blurred - 0.14) / 0.72));
      }
    }
  }
  return out;
}

/** Auto-levels (2nd–99th percentile), gentle white balance, S-curve contrast, vibrance, and 3x3 unsharp mask. */
function enhanceForegroundPixels(
  rgba: Uint8ClampedArray,
  alpha: Float32Array | null,
  width: number,
  height: number,
  strength: StudioEnhanceStrength,
): void {
  const total = width * height;
  const hist = new Uint32Array(256);
  let sampleCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < total; i += 1) {
    if (alpha && alpha[i] < 0.5) continue;
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const lum = clampByte(0.299 * r + 0.587 * g + 0.114 * b);
    hist[lum] += 1;
    sumR += r;
    sumG += g;
    sumB += b;
    sampleCount += 1;
  }

  if (sampleCount < 16) return;

  const findPercentile = (fraction: number): number => {
    const target = Math.max(1, Math.floor(sampleCount * fraction));
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  const pLow = Math.min(40, findPercentile(0.02));
  const pHigh = Math.max(210, findPercentile(0.99));
  const range = Math.max(32, pHigh - pLow);

  // Subtle gray-world white balance (capped to +/- 8% so colored parts keep authentic hues).
  const avgR = sumR / sampleCount;
  const avgG = sumG / sampleCount;
  const avgB = sumB / sampleCount;
  const avgGray = (avgR + avgG + avgB) / 3;
  const wbStrength = strength === "crisp" ? 0.35 : 0.25;
  const clampGain = (g: number) => Math.max(0.92, Math.min(1.08, g));
  const gainR = clampGain(1 + ((avgGray / Math.max(1, avgR)) - 1) * wbStrength);
  const gainG = clampGain(1 + ((avgGray / Math.max(1, avgG)) - 1) * wbStrength);
  const gainB = clampGain(1 + ((avgGray / Math.max(1, avgB)) - 1) * wbStrength);

  const contrastAmount = strength === "crisp" ? 0.24 : 0.14;
  const vibrance = strength === "crisp" ? 0.18 : 0.12;
  const sharpAmount = strength === "crisp" ? 0.72 : 0.45;

  const stretched = new Float32Array(total * 3);
  for (let i = 0; i < total; i += 1) {
    const p = i * 4;
    let r = ((rgba[p] - pLow) / range) * 255 * gainR;
    let g = ((rgba[p + 1] - pLow) / range) * 255 * gainG;
    let b = ((rgba[p + 2] - pLow) / range) * 255 * gainB;

    // Gentle S-curve midtone contrast.
    const applyCurve = (v: number): number => {
      const t = Math.max(0, Math.min(1, v / 255));
      const smooth = t * t * (3 - 2 * t);
      return (t * (1 - contrastAmount) + smooth * contrastAmount) * 255;
    };
    r = applyCurve(r);
    g = applyCurve(g);
    b = applyCurve(b);

    // Subtle vibrance lift (boosts muted colors more than already saturated colors).
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    const boost = 1 + vibrance * (1 - sat);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    r = luma + (r - luma) * boost;
    g = luma + (g - luma) * boost;
    b = luma + (b - luma) * boost;

    const k = i * 3;
    stretched[k] = r;
    stretched[k + 1] = g;
    stretched[k + 2] = b;
  }

  // 3x3 unsharp mask applied cleanly on foreground pixels only.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const p = i * 4;
      if (alpha && alpha[i] < 0.05) {
        rgba[p] = 255;
        rgba[p + 1] = 255;
        rgba[p + 2] = 255;
        rgba[p + 3] = 0;
        continue;
      }
      const k = i * 3;
      let r = stretched[k];
      let g = stretched[k + 1];
      let b = stretched[k + 2];
      if (x > 0 && y > 0 && x < width - 1 && y < height - 1) {
        const up = k - width * 3;
        const dn = k + width * 3;
        const lt = k - 3;
        const rt = k + 3;
        const br = (stretched[up] + stretched[dn] + stretched[lt] + stretched[rt]) * 0.25;
        const bgc = (stretched[up + 1] + stretched[dn + 1] + stretched[lt + 1] + stretched[rt + 1]) * 0.25;
        const bb = (stretched[up + 2] + stretched[dn + 2] + stretched[lt + 2] + stretched[rt + 2]) * 0.25;
        r += (r - br) * sharpAmount;
        g += (g - bgc) * sharpAmount;
        b += (b - bb) * sharpAmount;
      }
      rgba[p] = clampByte(r);
      rgba[p + 1] = clampByte(g);
      rgba[p + 2] = clampByte(b);
      if (alpha) {
        rgba[p + 3] = clampByte(alpha[i] * 255);
      }
    }
  }
}

/**
 * Pure pixel-buffer entry point (used both by the browser canvas wrapper and Node tests).
 * Returns RGBA pixels where removed background pixels have alpha = 0 (ready for white composite).
 */
export function segmentAndEnhanceRgba(
  input: RgbaBuffer,
  options: StudioImageOptions = {},
): StudioPixelResult {
  const { width, height } = input;
  const mode: StudioImageMode = options.mode ?? "studio_white";
  const tolerance = Math.max(10, Math.min(75, Math.round(options.tolerance ?? 34)));
  const strength: StudioEnhanceStrength = options.strength ?? "balanced";
  const data = new Uint8ClampedArray(input.data);

  const fullBox = { x: 0, y: 0, width, height };
  if (mode === "original") {
    return {
      width,
      height,
      data,
      backgroundRemoved: false,
      foregroundFraction: 1,
      cropBox: fullBox,
    };
  }

  if (mode === "enhance_only") {
    enhanceForegroundPixels(data, null, width, height, strength);
    return {
      width,
      height,
      data,
      backgroundRemoved: false,
      foregroundFraction: 1,
      cropBox: fullBox,
    };
  }

  const total = width * height;
  const origAlpha = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i += 1) {
    origAlpha[i] = data[i * 4 + 3];
  }

  const bg = buildBackgroundMask(data, width, height, tolerance);
  const softAlpha = buildSoftAlpha(bg, origAlpha, width, height);

  let fgCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = softAlpha[y * width + x];
      if (a >= 0.25) {
        fgCount += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const foregroundFraction = total > 0 ? fgCount / total : 0;
  // Guardrail: if segmentation ate >97% of the frame, fall back cleanly to enhance-only.
  if (foregroundFraction < 0.03 || maxX < minX || maxY < minY) {
    enhanceForegroundPixels(data, null, width, height, strength);
    return {
      width,
      height,
      data,
      backgroundRemoved: false,
      foregroundFraction: 1,
      cropBox: fullBox,
    };
  }

  enhanceForegroundPixels(data, softAlpha, width, height, strength);

  // Small safety margin inside crop box.
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.02);
  const cx0 = Math.max(0, minX - pad);
  const cy0 = Math.max(0, minY - pad);
  const cx1 = Math.min(width - 1, maxX + pad);
  const cy1 = Math.min(height - 1, maxY + pad);

  return {
    width,
    height,
    data,
    backgroundRemoved: true,
    foregroundFraction,
    cropBox: {
      x: cx0,
      y: cy0,
      width: cx1 - cx0 + 1,
      height: cy1 - cy0 + 1,
    },
  };
}

export type ProcessedStudioFile = {
  file: File;
  previewUrl: string;
  originalUrl: string;
  backgroundRemoved: boolean;
  width: number;
  height: number;
};

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image."));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
}

function studioOutputName(originalName: string, mimeType: string): string {
  const base = originalName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48) || "product";
  const ext = mimeType === "image/webp" ? "webp" : "png";
  return `${base}-studio.${ext}`;
}

/**
 * Browser Canvas wrapper: converts a raw camera capture or gallery File into a
 * crisp studio-enhanced white-background square product image File (WebP/PNG).
 */
export async function processStudioProductFile(
  sourceFile: File,
  options: StudioImageOptions = {},
): Promise<ProcessedStudioFile> {
  const mode: StudioImageMode = options.mode ?? "studio_white";
  const outputSize = options.outputSize ?? 1200;
  const originalUrl = URL.createObjectURL(sourceFile);

  if (mode === "original") {
    return {
      file: sourceFile,
      previewUrl: originalUrl,
      originalUrl,
      backgroundRemoved: false,
      width: 0,
      height: 0,
    };
  }

  const img = await loadImageElement(originalUrl);
  // Work at up to 960px longest side for responsive real-time segmentation in-browser.
  const workMax = 960;
  const scale = Math.min(1, workMax / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const workW = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const workH = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  if (!workCtx) {
    URL.revokeObjectURL(originalUrl);
    throw new Error("Canvas is unavailable in this browser.");
  }
  workCtx.drawImage(img, 0, 0, workW, workH);
  const imageData = workCtx.getImageData(0, 0, workW, workH);

  const result = segmentAndEnhanceRgba(
    { width: workW, height: workH, data: imageData.data },
    options,
  );
  const processedData = new ImageData(
    new Uint8ClampedArray(result.data),
    workW,
    workH,
  );
  workCtx.putImageData(processedData, 0, 0);

  const outCanvas = document.createElement("canvas");
  if (mode === "studio_white") {
    outCanvas.width = outputSize;
    outCanvas.height = outputSize;
  } else {
    outCanvas.width = workW;
    outCanvas.height = workH;
  }
  const outCtx = outCanvas.getContext("2d");
  if (!outCtx) {
    URL.revokeObjectURL(originalUrl);
    throw new Error("Canvas is unavailable in this browser.");
  }

  outCtx.fillStyle = "#FFFFFF";
  outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);

  if (mode === "studio_white") {
    const { x, y, width: cw, height: ch } = result.cropBox;
    const fitMax = outputSize * 0.78;
    const fitScale = Math.min(fitMax / Math.max(1, cw), fitMax / Math.max(1, ch));
    const drawW = cw * fitScale;
    const drawH = ch * fitScale;
    const dx = (outputSize - drawW) / 2;
    const dy = (outputSize - drawH) / 2 - outputSize * 0.015;

    // Subtle soft studio contact shadow under the product base.
    if (result.backgroundRemoved) {
      outCtx.save();
      const shadowCenterX = outputSize / 2;
      const shadowCenterY = Math.min(outputSize - 40, dy + drawH - drawH * 0.02);
      const radiusX = Math.max(40, drawW * 0.42);
      const radiusY = Math.max(10, Math.min(28, drawH * 0.045));
      const grad = outCtx.createRadialGradient(
        shadowCenterX,
        shadowCenterY,
        radiusY * 0.2,
        shadowCenterX,
        shadowCenterY,
        radiusX,
      );
      grad.addColorStop(0, "rgba(18, 21, 28, 0.14)");
      grad.addColorStop(0.55, "rgba(18, 21, 28, 0.05)");
      grad.addColorStop(1, "rgba(18, 21, 28, 0)");
      outCtx.translate(shadowCenterX, shadowCenterY);
      outCtx.scale(1, radiusY / radiusX);
      outCtx.beginPath();
      outCtx.arc(0, 0, radiusX, 0, Math.PI * 2);
      outCtx.fillStyle = grad;
      outCtx.fill();
      outCtx.restore();
    }

    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = "high";
    outCtx.drawImage(workCanvas, x, y, cw, ch, dx, dy, drawW, drawH);
  } else {
    outCtx.drawImage(workCanvas, 0, 0);
  }

  let blob = await canvasToBlob(outCanvas, "image/webp", 0.9);
  let mime = "image/webp";
  if (!blob) {
    blob = await canvasToBlob(outCanvas, "image/png", 0.92);
    mime = "image/png";
  }
  if (!blob) {
    URL.revokeObjectURL(originalUrl);
    throw new Error("Could not encode processed image.");
  }

  const file = new File([blob], studioOutputName(sourceFile.name, mime), {
    type: mime,
    lastModified: Date.now(),
  });
  const previewUrl = URL.createObjectURL(blob);

  return {
    file,
    previewUrl,
    originalUrl,
    backgroundRemoved: result.backgroundRemoved,
    width: outCanvas.width,
    height: outCanvas.height,
  };
}
