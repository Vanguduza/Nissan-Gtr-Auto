"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Minus, Plus, Trash2 } from "@/components/icons";
import { OrderStageIndicator, computeOrderStages } from "@/components/order-stage-indicator";
import { PaynowButton, PaynowInlineBadge } from "@/components/paynow-button";
import { notifyCartChanged } from "@/lib/cart-count";
import { createWebClient, friendlyError } from "@/lib/supabase";
import { listGuestDeliveryZones,quoteGuestDelivery,checkoutGuestDelivery,checkoutGuestDeliveryOnDelivery,type GuestDeliveryPaymentMethod,type GuestDeliveryZone,initiateGuestPaynow, checkoutGuestCartAtWarehouse, clearGuestReceipt, finishGuestCart, guestCheckoutStatus, guestRequest, pendingGuestRequest, lastGuestRequest, quoteGuestCartAtWarehouse, readGuestCart, writeGuestCart, type GuestLine, type GuestQuote, type GuestReceipt } from "@/lib/guest-cart";
import { listCollectionWarehouses, type CollectionWarehouse } from "@/lib/customer-storefront";
import styles from "@/app/(storefront)/page.module.css";
import guest from "./guest-cart-checkout.module.css";

const money = (n:number) => "USD "+Number(n).toFixed(2);
export function GuestCartCheckout(){
  const [lines,setLines]=useState<GuestLine[]>([]);
  const [quote,setQuote]=useState<GuestQuote|null>(null);
  const [receipt,setReceipt]=useState<GuestReceipt|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [name,setName]=useState("");
  const [phone,setPhone]=useState("");
  const [message,setMessage]=useState("");
  const [revision,setRevision]=useState(0);
  const [zones,setZones]=useState<GuestDeliveryZone[]>([]);
  const [zone,setZone]=useState("");
  const [payMethod,setPayMethod]=useState<GuestDeliveryPaymentMethod>("prepay");
  const [line1,setLine1]=useState(""),[line2,setLine2]=useState("");
  const [warehouses,setWarehouses]=useState<CollectionWarehouse[]>([]);
  const [warehouseId,setWarehouseId]=useState("");
  useEffect(()=>{const c=createWebClient();let active=true;if(c){void listGuestDeliveryZones(c).then(v=>{if(active&&Array.isArray(v))setZones(v);}).catch(()=>{});void listCollectionWarehouses(c).then(v=>{if(active&&v.ok)setWarehouses(v.data);}).catch(()=>{});}return()=>{active=false};},[]);

  useEffect(()=>{setLines(readGuestCart());setLoading(false);},[]);
  useEffect(()=>{
    if(loading) return;
    let active=true;
    setQuote(null);
    async function refresh(){
      const client=createWebClient();if(!client) throw new Error("Shop is unavailable.");
      const pending=pendingGuestRequest();
      if(pending){
        const result=await guestCheckoutStatus(client,pending);
        if(!active)return;
        if(result){
          finishGuestCart(pending);setReceipt(result);setLines([]);return;
        }
      }
      const last=lastGuestRequest();
      if(last && lines.length===0){
        const result=await guestCheckoutStatus(client,last);
        if(!active)return;
        if(result){setReceipt(result);return;}
      }
      if(lines.length){
        const result=zone?await quoteGuestDelivery(client,lines,zone):await quoteGuestCartAtWarehouse(client,lines,warehouseId||null);
        if(active)setQuote(result);
      }
    }
    void refresh().catch(e=>{if(active)setMessage(friendlyError(e instanceof Error?e.message:""));});
    return()=>{active=false;};
  },[lines,loading,revision,zone,warehouseId]);
  function change(id:string,qty:number){
    setMessage("");
    const next=lines.flatMap(x=>x.id!==id?[x]:qty>0?[{...x,qty}]:[]);
    try{writeGuestCart(next);setQuote(null);setLines(next);notifyCartChanged();}catch(e){setMessage(e instanceof Error?e.message:"Unable to update cart.");}
  }
  const totalUnits=lines.reduce((sum,x)=>sum+x.qty,0);
  async function place(e:FormEvent){
    e.preventDefault();if(!quote||busy)return;
    setBusy(true);setMessage("");
    try{
      const client=createWebClient();if(!client)throw new Error("Shop is unavailable.");
      const req=guestRequest();
      const previous=await guestCheckoutStatus(client,req);
      const normalizedPhone=phone.replace(/[\s()-]/g,"");
      const result=previous??(zone?(payMethod==="prepay"?await checkoutGuestDelivery(client,req,lines,quote.total,name.trim(),normalizedPhone,zone,line1.trim(),line2.trim()):await checkoutGuestDeliveryOnDelivery(client,req,lines,quote.total,name.trim(),normalizedPhone,zone,line1.trim(),line2.trim(),payMethod)):await checkoutGuestCartAtWarehouse(client,req,lines,quote.total,name.trim(),normalizedPhone,warehouseId||null));
      if(!result?.order_id)throw new Error("Checkout response unavailable. Retry to check your existing order.");
      finishGuestCart(req);notifyCartChanged();setReceipt(result);setLines([]);
    }catch(e){setMessage(friendlyError(e instanceof Error?e.message:""));setRevision(v=>v+1);}
    finally{setBusy(false);}
  }
  async function onlinePay(){if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient(),r=lastGuestRequest();if(!c||!r)throw new Error("Guest order unavailable");const url=await initiateGuestPaynow(c,r);if(url)window.location.assign(url);else setRevision(v=>v+1);}catch(e){setMessage(e instanceof Error?e.message:"Payment unavailable");}finally{setBusy(false)}}
  if(loading)return <div className={styles.page}><h1 className={styles.title}>Cart</h1><p>Loading cart…</p></div>;
  if(receipt){
    const stages=computeOrderStages({
      status:receipt.state,
      fulfillmentMode:receipt.fulfillment_mode??"immediate",
      pickListStatus:receipt.pick_list_status,
      deliveryNoteStatus:receipt.delivery_note_status,
      deliveryStatus:receipt.delivery_status,
      paid:receipt.paid,
      invoiceCreated:receipt.invoice_created,
      deliveryPaymentMethod:receipt.delivery_payment_method,
    });
    const isPod=receipt.delivery_payment_method&&receipt.delivery_payment_method!=="prepay";
    return <div className={styles.page}><h1 className={styles.title}>Guest order</h1><section className={guest.panel}><h2>Order reference: {receipt.reference}</h2><p>Total: <strong>{money(receipt.total)}</strong></p><p role="status">{receipt.paid?(receipt.invoice_created?"Payment received.":"Payment received; order under review."):receipt.state==="awaiting_payment"?"Awaiting payment — not yet paid.":receipt.state.replaceAll("_"," ")}</p>{isPod&&<p>Payment method: <strong>{receipt.delivery_payment_method==="cash_on_delivery"?"Pay on delivery — Cash":receipt.delivery_payment_method==="card_on_delivery"?"Pay on delivery — Card (swipe machine)":"Pay on delivery — Cash or Card (swipe machine)"}</strong></p>}<OrderStageIndicator stages={stages} />{receipt.expires_at&&!receipt.paid&&<p>Stock held until {new Date(receipt.expires_at).toLocaleString()}. {receipt.state==="payment_processing"?"Online payment may be pending. Confirm its status before paying again.":receipt.fulfillment_mode==="dispatch"?(isPod?"Our team will confirm dispatch and your driver accepts cash or card via a paired Zimbabwe bank swipe machine.":"Complete online payment before the reservation expires."):"Pay at the parts counter before the reservation expires."}</p>}{receipt.pickup_location&&<p>Collection stock location: <strong>{receipt.pickup_location}</strong></p>}{receipt.fulfillment_mode==="dispatch"?<><p>Delivery to {receipt.delivery_city} · fee {money(receipt.delivery_fee??0)}.</p><p>Estimated dispatch: {receipt.min_days}–{receipt.max_days} days after payment. {receipt.delivery_status?"Delivery status: "+receipt.delivery_status.replaceAll("_"," "):""}</p>{receipt.delivery_eta&&<p>Current delivery ETA: {new Date(receipt.delivery_eta).toLocaleString()}</p>}<p>Keep this order reference and return here to track your delivery.</p></>:<p>Keep this reference for collection. Confirm pickup details with the parts counter. No account is required.</p>}{process.env.NEXT_PUBLIC_GUEST_ONLINE_CHECKOUT_ENABLED==="1"&&!receipt.paid&&["awaiting_payment","payment_processing","payment_failed"].includes(receipt.state)&&receipt.expires_at&&Date.parse(receipt.expires_at)>Date.now()&&<PaynowButton label="Pay online with Paynow" busy={busy} onClick={()=>void onlinePay()} />}{message&&<p role="alert">{message}</p>}<button className={styles.rowCta} type="button" onClick={()=>setRevision(v=>v+1)}>Refresh status</button><button className={guest.secondary} type="button" onClick={()=>{clearGuestReceipt();notifyCartChanged();setReceipt(null);setRevision(v=>v+1);}}>Continue shopping</button><Link href="/shop">Browse parts</Link></section></div>;
  }
  return <div className={styles.page}>
    <h1 className={styles.title}>Cart</h1>
    <p className={styles.lede}>Checkout as a guest, or <Link href="/login?next=/cart">sign in</Link> for your account.</p>
    {message&&<p role="alert" className={styles.lede}>{message}</p>}
    {lines.length===0?<section className={guest.panel}><p>Your cart is empty.</p><Link href="/shop" className={styles.rowCta}>Browse parts</Link></section>:<>
      <section className={guest.panel} aria-label="Cart items">
        {lines.map(line=>{const item=quote?.lines.find(x=>x.id===line.id);const title=item?.title??"Part";return <div className={guest.line} key={line.id}><div className={guest.info}><strong>{title}</strong>{item&&<p>{money(item.unit_price)} each{item.core_charge>0?" + "+money(item.core_charge)+" core deposit":""}</p>}</div><div className={guest.controls}><button type="button" className={guest.remove} aria-label={`Remove ${title} from cart`} disabled={busy} onClick={()=>change(line.id,0)}><Trash2 size={16} aria-hidden/></button><div className={guest.stepper} role="group" aria-label={`Quantity for ${title}`}><button type="button" className={guest.stepBtn} aria-label={`Decrease quantity for ${title}`} disabled={busy} onClick={()=>change(line.id,Math.max(0,line.qty-1))}><Minus size={15} aria-hidden/></button><span className={guest.qty} aria-live="polite">{line.qty}</span><button type="button" className={guest.stepBtn} aria-label={`Increase quantity for ${title}`} disabled={busy||line.qty>=10||totalUnits>=30} onClick={()=>change(line.id,line.qty+1)}><Plus size={15} aria-hidden/></button></div><strong className={guest.lineTotal}>{item?money(item.line_total):"—"}</strong></div></div>;})}
        {quote?.delivery_city&&<p>Delivery to {quote.delivery_city}: {money(quote.delivery_fee??0)} · estimated dispatch {quote.min_days}–{quote.max_days} days after payment</p>}
        <p className={guest.total}>Total <strong>{quote?money(quote.total):"Checking price…"}</strong></p>
      </section>
      <form className={guest.panel} onSubmit={e=>void place(e)}>
        <h2>Guest checkout</h2><p>{zone?"Delivery · online payment before dispatch.":"Click & collect · Pay at the parts counter."} Stock is reserved for 20 minutes. {process.env.NEXT_PUBLIC_GUEST_ONLINE_CHECKOUT_ENABLED==="1"?"Online payment is available after reservation.":""}</p>
        {quote?.pickup_location&&<p>Collection stock location: <strong>{quote.pickup_location}</strong>{quote.collection_point&&quote.collection_point!==quote.pickup_location?` — ${quote.collection_point}`:""}</p>}
        {!zone&&warehouses.length>1&&<label>Collection point<select disabled={busy} value={warehouseId} onChange={e=>{setWarehouseId(e.target.value);setQuote(null);setMessage("");}}><option value="">Auto (Shop Stock first)</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}{w.collection_point&&w.collection_point!==w.name?` — ${w.collection_point}`:""}</option>)}</select></label>}
        {process.env.NEXT_PUBLIC_GUEST_ONLINE_CHECKOUT_ENABLED==="1"&&zones.length>0&&<><label>Fulfilment<select disabled={busy} value={zone} onChange={e=>{const next=e.target.value;setZone(next);if(!next)setPayMethod("prepay");setQuote(null);setMessage("");}}><option value="">Click & collect</option>{zones.map(z=><option key={z.id} value={z.id}>Delivery — {z.city} ({money(z.fee_usd)})</option>)}</select></label>{zone&&<><label>Street address<input required minLength={5} maxLength={200} autoComplete="address-line1" disabled={busy} value={line1} onChange={e=>setLine1(e.target.value)}/></label><label>Suburb / additional details<input maxLength={200} autoComplete="address-line2" disabled={busy} value={line2} onChange={e=>setLine2(e.target.value)}/></label><fieldset className={styles.fulfill} aria-label="Payment method"><legend className={styles.fulfillTitle}>How will you pay?</legend><div className={styles.fulfillOptions}><label className={styles.fulfillCard}><input type="radio" name="guestPay" checked={payMethod==="prepay"} onChange={()=>setPayMethod("prepay")} /><span><PaynowInlineBadge /></span></label><label className={styles.fulfillCard}><input type="radio" name="guestPay" checked={payMethod!=="prepay"} onChange={()=>setPayMethod("cash_or_card_on_delivery")} /><span><strong>Pay on delivery</strong><span className={styles.muted}>Cash or card (Zimbabwe bank swipe machine)</span></span></label></div>{payMethod!=="prepay"&&<label style={{marginTop:"0.5rem"}}>Pay on delivery option<select disabled={busy} value={payMethod} onChange={e=>setPayMethod(e.target.value as GuestDeliveryPaymentMethod)}><option value="cash_or_card_on_delivery">Cash or card (swipe machine)</option><option value="cash_on_delivery">Cash only (USD)</option><option value="card_on_delivery">Card (driver brings swipe machine)</option></select></label>}</fieldset></>}</>}
        <label>Full name<input autoComplete="name" disabled={busy} value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={100}/></label>
        <label>Contact phone<input type="tel" autoComplete="tel" disabled={busy} placeholder="+263771234567" value={phone} onChange={e=>setPhone(e.target.value)} required pattern="[+][1-9][0-9]{7,14}"/></label>
        <button type="submit" className={styles.button} disabled={busy||!quote}>{busy?"Placing order…":"Place guest order"}</button>
        <Link href="/shop">Continue shopping</Link>
      </form>
    </>}
  </div>;
}
