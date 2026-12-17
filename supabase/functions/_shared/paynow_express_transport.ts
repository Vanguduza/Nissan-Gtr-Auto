/** Explicit opt-in mobile checkout transport. Never falls back from a hosted
 * session, or from a configured relay to a direct provider connection. */
import { paynowRelayConfig } from "./payment_edge.ts";
import { PAYNOW_EXPRESS_PATH, parseMobileExpressResponse } from "./paynow_express_protocol.ts";
import type { MobileExpressResponse } from "./paynow_express_protocol.ts";
export type MobileTransport = { url: string; headers: Record<string,string> };

export function mobileExpressTransport(currency: "USD"|"ZIG"): MobileTransport | null {
  if (Deno.env.get(`PAYNOW_MOBILE_EXPRESS_${currency}_ENABLED`) !== "1") return null;
  const relay=paynowRelayConfig();
  const headers: Record<string,string>={"Content-Type":"application/x-www-form-urlencoded"};
  if (relay) {
    if (Deno.env.get("PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED") !== "1") return null;
    headers["X-Paynow-Relay-Secret"]=relay.secret;
  }
  return {url:(relay?.baseUrl??"https://www.paynow.co.zw")+PAYNOW_EXPRESS_PATH,headers};
}

export async function sendMobileExpress(transport: MobileTransport, body:string, integrationKey:string):Promise<MobileExpressResponse> {
  try {
    const res=await fetch(transport.url,{method:"POST",headers:transport.headers,body,redirect:"error"});
    return await parseMobileExpressResponse(res.status,await res.text(),integrationKey);
  } catch {return {kind:"uncertain"};}
}
