import type { SupabaseClient } from "@gtr/supabase-client";
import { categoryFilterNeedles, effectiveCategoryFilter, shopCategoryFacetOptions } from "@gtr/shared";
import { applyShopDiscount, productImagePublicUrl, type CatalogListItem, type CatalogListOpts, type CatalogProduct } from "./catalog-product";

type PublicProductRow = {
  stock_item_id: string;
  title: string;
  qty_saleable: number;
  unit_price: number;
  currency: string;
  created_at: string;
  reorder_point: number | null;
  category: string | null;
  discount_kind: "none" | "percent" | "amount";
  discount_value: number;
  discount_description: string | null;
  image_paths: string[] | null;
};

async function fetchProducts(client: SupabaseClient, opts: CatalogListOpts, id?: string) {
  const filter = effectiveCategoryFilter(opts.category, opts.subcategory);
  const rpc = client as unknown as { rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: PublicProductRow[] | null; error: { message: string } | null }> };
  const { data, error } = await rpc.rpc("list_public_storefront_products", {
    p_id: id ?? null, p_query: opts.query ?? null,
    p_category_needles: filter ? categoryFilterNeedles(filter) : [],
    p_sort: opts.sort ?? "name", p_min_usd: opts.minUsd ?? null, p_max_usd: opts.maxUsd ?? null,
    p_limit: opts.limit ?? 60,
  });
  if (error) return { ok: false as const, error: error.message };
  return { ok: true as const, data: data ?? [] };
}

function price(row: PublicProductRow) {
  const discount = row.discount_kind !== "none" ? { kind: row.discount_kind, value: Number(row.discount_value), description: row.discount_description } : null;
  return { ...applyShopDiscount(row.currency === "USD" ? Number(row.unit_price) : null, discount), discount };
}
function stock(row: PublicProductRow) {
  return row.qty_saleable <= 0 ? "backorder" as const : row.reorder_point != null && row.qty_saleable <= row.reorder_point ? "low" as const : "in_stock" as const;
}

function mapPublicRows(client:SupabaseClient,rows:PublicProductRow[]):CatalogListItem[]{
  return rows.map(row => ({
    id: row.stock_item_id, oem: "", name: row.title, stock: stock(row), usd: price(row).usd,
    zig: null, category: row.category, qty: Number(row.qty_saleable), createdAt: row.created_at,
    discountDescription: row.discount_description,
    imageUrls: (row.image_paths ?? []).map(path => productImagePublicUrl(client,path)),
    listUsd: price(row).listUsd,
  }));
}

export async function listPublicProducts(client: SupabaseClient, opts: CatalogListOpts = {}) {
  const result = await fetchProducts(client, opts);
  if (!result.ok) return result;
  const data = mapPublicRows(client,result.data);
  return { ok: true as const, data, categoryFacets: shopCategoryFacetOptions(opts.category, opts.subcategory) };
}

export async function loadPublicProduct(client: SupabaseClient, id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { ok: false as const, error: "Part not found.", missing: true };
  const result = await fetchProducts(client, { limit: 1 }, id);
  if (!result.ok) return { ...result, missing: false };
  const row = result.data[0];
  if (!row) return { ok: false as const, error: "Part not found.", missing: true };
  const p = price(row);
  const data: CatalogProduct = {
    id: row.stock_item_id, oem: "", name: row.title, brand: "Nissan", category: row.category,
    usd: p.usd, listUsd: p.listUsd, discount: p.discount, zig: null, stock: stock(row), coreCharge: 0,
    productImages: (row.image_paths ?? []).map(path => productImagePublicUrl(client, path)),
    replaces: [], specs: [], fitments: [], alternatives: [], diagram: null,
  };
  return { ok: true as const, data };
}


// Meilisearch suggestions are resolved by the server to public stock IDs; hydrate
// authoritative pricing and availability through the existing retail projection.
export async function searchPublicProducts(client:SupabaseClient,query:string,limit=12,opts:CatalogListOpts={}){
 const fallback=()=>listPublicProducts(client,{...opts,query,limit});
 try{
  const result=await client.functions.invoke("storefront-assistant?mode=suggest",{body:{query,limit}});
  if(result.error||!Array.isArray(result.data?.matches))return fallback();
  const ids:string[]=[...new Set<string>(result.data.matches.flatMap((m:{id?:unknown})=>typeof m?.id==="string"&&/^[0-9a-f-]{36}$/i.test(m.id)?[m.id]:[]))].slice(0,limit);
  const hydrated=await Promise.all(ids.map(id=>fetchProducts(client,{...opts,query:null,limit:1},id)));
  if(hydrated.some(r=>!r.ok))return fallback();
  return {ok:true as const,data:mapPublicRows(client,hydrated.flatMap(r=>r.ok?r.data:[])),categoryFacets:shopCategoryFacetOptions(opts.category,opts.subcategory)};
 }catch{return fallback();}
}
