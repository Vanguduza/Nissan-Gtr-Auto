import type { CatalogListItem } from "./catalog-product";

const historyKey = "gtr.discovery.recent.v1";
export function recentProductIds(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)).slice(0,16) : [];
  } catch { return []; }
}
export function recordProductView(id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return;
  try {
    localStorage.setItem(historyKey,JSON.stringify([id,...recentProductIds().filter(v=>v!==id)].slice(0,16)));
    window.dispatchEvent(new Event("gtr:recent-products"));
  } catch { /* browsing remains available when storage is disabled */ }
}
export function clearProductHistory() {
  try { localStorage.removeItem(historyKey); window.dispatchEvent(new Event("gtr:recent-products")); } catch {}
}
export function recentlyViewedProducts(items: CatalogListItem[],ids:string[]) {
  const byId = new Map(items.filter(x=>x.id).map(x=>[x.id,x]));
  return ids.flatMap(id=>{const item=byId.get(id);return item?[item]:[];});
}
const terms: Record<string,string> = { tyres:"tires", tyre:"tire", brakepad:"brake pad", sparkplug:"spark plug", airfilter:"air filter", oilfilter:"oil filter", shocks:"shock", plugs:"spark plug", breakpads:"brake pad", breakpad:"brake pad" };
export function normalizeDiscoveryQuery(q:string) {
  return q.trim().toLowerCase().replace(/\s+/g," ").split(" ").map(t=>terms[t]??t).join(" ").slice(0,120);
}
export function relatedRetailProducts(items: CatalogListItem[],current:{id?:string;category?:string|null}) {
  return current.category ? items.filter(x=>x.id!==current.id && x.category?.toLowerCase()===current.category?.toLowerCase()).slice(0,8) : [];
}
