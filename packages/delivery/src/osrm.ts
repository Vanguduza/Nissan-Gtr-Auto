import type { LatLng, RouteRequest, RouteResult } from "./types";

export type OsrmConfig = {
  /** e.g. http://127.0.0.1:5000 (development) */
  baseUrl: string;
  profile?: "driving" | "car";
};

const MAX_POINTS = 100_000;
const MAX_BODY = 8 * 1024 * 1024;
const TIMEOUT_MS = 12_000;

function validPoint(p: LatLng): boolean {
  return Number.isFinite(p.lat) && p.lat >= -90 && p.lat <= 90 &&
    Number.isFinite(p.lng) && p.lng >= -180 && p.lng <= 180;
}

function routeMetric(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) ||
      value < 0 || value > 2_147_483_647) {
    throw new Error("Invalid OSRM route metric");
  }
  return Math.round(value);
}

/** A provider failure never becomes a fabricated successful ETA. */
export async function fetchOsrmRoute(
  cfg: OsrmConfig,
  req: RouteRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<RouteResult> {
  const profile = cfg.profile ?? "driving";
  const points = [req.origin, ...(req.waypoints ?? []), req.destination];
  if (points.length > 100 || points.some(p => !p || !validPoint(p))) {
    throw new Error("Invalid OSRM request coordinates");
  }
  const base = new URL(cfg.baseUrl);
  if (!["http:", "https:"].includes(base.protocol) || base.username ||
      base.password || base.search || base.hash || !["driving", "car"].includes(profile)) {
    throw new Error("Invalid OSRM endpoint");
  }
  const coords = points.map(p => `${p.lng},${p.lat}`).join(";");
  const url = `${base.href.replace(/\/$/, "")}/route/v1/${profile}/${coords}` +
    "?overview=full&geometries=geojson";
  const res = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) throw new Error("Missing OSRM response");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) throw new Error("OSRM response exceeds size limit");
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return parseOsrmRouteJson(body);
}

export function parseOsrmRouteJson(body: string): RouteResult {
  if (body.length > MAX_BODY) throw new Error("OSRM response exceeds size limit");
  const raw = JSON.parse(body);
  if (!raw || typeof raw !== "object" || raw.code !== "Ok" ||
      !Array.isArray(raw.routes) || !raw.routes.length) {
    throw new Error("OSRM route unavailable");
  }
  const route = raw.routes[0];
  if (!route || typeof route !== "object") throw new Error("Invalid OSRM route");
  const coordinates = route.geometry?.coordinates;
  if ((route.geometry?.type !== undefined && route.geometry.type !== "LineString") ||
      !Array.isArray(coordinates) || coordinates.length < 2 ||
      coordinates.length > MAX_POINTS) {
    throw new Error("Invalid OSRM geometry");
  }
  const points: LatLng[] = coordinates.map((pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2 ||
        typeof pair[0] !== "number" || typeof pair[1] !== "number") {
      throw new Error("Invalid OSRM coordinate");
    }
    const p = { lng: pair[0], lat: pair[1] };
    if (!validPoint(p)) throw new Error("Invalid OSRM coordinate");
    return p;
  });
  return {
    points,
    distanceMeters: routeMetric(route.distance),
    durationSeconds: routeMetric(route.duration),
    etaSource: "osrm",
    summary: "OSRM",
  };
}

