import type { SupabaseClient } from "@gtr/supabase-client";

export type GuestLine = { id: string; qty: number };
export type GuestQuote = { lines: {id: string; title: string; qty: number; unit_price: number; core_charge: number; line_total: number}[]; total: number; currency: "USD"; pickup_location?: string; collection_point?: string; is_remote?: boolean; delivery_city?:string; delivery_fee?:number; parts_total?:number; min_days?:number; max_days?:number };
export type GuestDeliveryPaymentMethod = "prepay" | "cash_or_card_on_delivery" | "cash_on_delivery" | "card_on_delivery";
export type GuestReceipt = { order_id: string; reference: string; state: string; total: number; expires_at: string | null; pickup_location?: string; fulfillment_mode?:string; delivery_payment_method?:GuestDeliveryPaymentMethod; paid?:boolean; invoice_created?:boolean; delivery_city?:string; delivery_fee?:number; min_days?:number; max_days?:number; delivery_status?:string; delivery_eta?:string; pick_list_status?:string|null; delivery_note_status?:string|null };
type Request = { id: string; token: string };
const CART = "gtr.guest.cart.v1";
const REQUEST = "gtr.guest.request.v1";
const RECEIPT = "gtr.guest.receipt.v1";
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);

export function readGuestCart(): GuestLine[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CART) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const lines: GuestLine[] = [];
    for (const item of raw) {
      if (item && isId(item.id) && Number.isInteger(item.qty) && item.qty >= 1 && item.qty <= 10 && !lines.some(x => x.id === item.id)) lines.push({id:item.id,qty:item.qty});
    }
    return lines.slice(0,20);
  } catch { return []; }
}
export function writeGuestCart(lines: GuestLine[]) {
  if (lines.length > 20 || lines.reduce((n,x)=>n+x.qty,0)>30 || lines.some(x=>!isId(x.id)||!Number.isInteger(x.qty)||x.qty<1||x.qty>10)) throw new Error("Guest carts allow up to 20 different products, 10 per product and 30 units total.");
  localStorage.setItem(CART,JSON.stringify(lines));
}
export function addGuestCartLine(id: string) {
  if (!isId(id)) throw new Error("This product is not available for guest checkout.");
  const lines=readGuestCart();
  const existing=lines.find(x=>x.id===id);
  if (existing) existing.qty+=1; else lines.push({id,qty:1});
  writeGuestCart(lines);
}
function readRequest(key: string): Request | null {
  try {
    const v=JSON.parse(localStorage.getItem(key)??"null");
    return v && isId(v.id) && typeof v.token==="string" && /^[a-f0-9]{64}$/.test(v.token) ? {id:v.id,token:v.token} : null;
  } catch { return null; }
}
export function guestRequest(): Request {
  const old=readRequest(REQUEST);
  if(old) return old;
  const req={id:crypto.randomUUID(),token:Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("")};
  localStorage.setItem(REQUEST,JSON.stringify(req));
  return req;
}
export function pendingGuestRequest() { return readRequest(REQUEST); }
export function lastGuestRequest() { return readRequest(RECEIPT); }
export function finishGuestCart(req: Request) {
  localStorage.setItem(RECEIPT,JSON.stringify(req));
  localStorage.removeItem(CART);
  localStorage.removeItem(REQUEST);
}
export function clearGuestReceipt() { localStorage.removeItem(RECEIPT); }
async function rpc<T>(client: SupabaseClient,name:string,args:Record<string,unknown>): Promise<T> {
  const r=await (client as unknown as {rpc:(n:string,a:Record<string,unknown>)=>Promise<{data:T|null;error:{message:string}|null}>}).rpc(name,args);
  if(r.error) throw new Error(r.error.message);
  return r.data as T;
}
export function quoteGuestCart(client:SupabaseClient,lines:GuestLine[]) {
  return rpc<GuestQuote>(client,"quote_guest_cart",{p_lines:lines});
}
export function quoteGuestCartAtWarehouse(client:SupabaseClient,lines:GuestLine[],warehouseId:string|null) {
  return warehouseId
    ? rpc<GuestQuote>(client,"quote_guest_cart_at_warehouse",{p_lines:lines,p_warehouse_id:warehouseId})
    : quoteGuestCart(client,lines);
}
export function checkoutGuestCart(client:SupabaseClient,req:Request,lines:GuestLine[],total:number,name:string,phone:string) {
  return rpc<GuestReceipt>(client,"checkout_guest_cart",{p_request_id:req.id,p_token:req.token,p_lines:lines,p_expected_total:total,p_name:name,p_phone:phone});
}
export function checkoutGuestCartAtWarehouse(client:SupabaseClient,req:Request,lines:GuestLine[],total:number,name:string,phone:string,warehouseId:string|null) {
  return warehouseId
    ? rpc<GuestReceipt>(client,"checkout_guest_cart_at_warehouse",{p_request_id:req.id,p_token:req.token,p_lines:lines,p_expected_total:total,p_name:name,p_phone:phone,p_warehouse_id:warehouseId})
    : checkoutGuestCart(client,req,lines,total,name,phone);
}
export function guestCheckoutStatus(client:SupabaseClient,req:Request) {
  return rpc<GuestReceipt|null>(client,"guest_checkout_status",{p_request_id:req.id,p_token:req.token});
}

export async function initiateGuestPaynow(client:SupabaseClient,req:Request){
 const {data,error}=await client.functions.invoke("paynow-initiate",{body:{guest_request_id:req.id,guest_token:req.token}});
 if(error||!data)throw new Error("Online payment could not be confirmed. Refresh your order or contact the parts counter.");
 if(data.state==="settled")return null;
 const value=data.checkout_url;
 if(data.stub!==false||typeof value!=="string")throw new Error("Payment requires review.");
 const url=new URL(value);
 if(url.protocol!=="https:"||url.username||url.password||url.port||!["www.paynow.co.zw","paynow.co.zw"].includes(url.hostname))throw new Error("Invalid payment redirect.");
 return url.href;
}


export type GuestDeliveryZone={id:string;city:string;fee_usd:number;min_days:number;max_days:number};
export function listGuestDeliveryZones(client:SupabaseClient){return rpc<GuestDeliveryZone[]>(client,"list_guest_delivery_zones",{});}
export function quoteGuestDelivery(client:SupabaseClient,lines:GuestLine[],zone:string){return rpc<GuestQuote>(client,"quote_guest_delivery",{p_lines:lines,p_zone_id:zone});}
export function checkoutGuestDelivery(client:SupabaseClient,req:Request,lines:GuestLine[],total:number,name:string,phone:string,zone:string,line1:string,line2:string){return rpc<GuestReceipt>(client,"checkout_guest_delivery",{p_request_id:req.id,p_token:req.token,p_lines:lines,p_expected_total:total,p_name:name,p_phone:phone,p_zone_id:zone,p_line1:line1,p_line2:line2});}
export function checkoutGuestDeliveryOnDelivery(client:SupabaseClient,req:Request,lines:GuestLine[],total:number,name:string,phone:string,zone:string,line1:string,line2:string,method:Exclude<GuestDeliveryPaymentMethod,"prepay">){return rpc<GuestReceipt>(client,"checkout_guest_delivery_on_delivery",{p_request_id:req.id,p_token:req.token,p_lines:lines,p_expected_total:total,p_name:name,p_phone:phone,p_zone_id:zone,p_line1:line1,p_line2:line2,p_delivery_payment_method:method});}
