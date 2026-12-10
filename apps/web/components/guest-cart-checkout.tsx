"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { createWebClient, friendlyError } from "@/lib/supabase";
import { initiateGuestPaynow, checkoutGuestCart, clearGuestReceipt, finishGuestCart, guestCheckoutStatus, guestRequest, pendingGuestRequest, lastGuestRequest, quoteGuestCart, readGuestCart, writeGuestCart, type GuestLine, type GuestQuote, type GuestReceipt } from "@/lib/guest-cart";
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
        const result=await quoteGuestCart(client,lines);
        if(active)setQuote(result);
      }
    }
    void refresh().catch(e=>{if(active)setMessage(friendlyError(e instanceof Error?e.message:""));});
    return()=>{active=false;};
  },[lines,loading,revision]);
  function change(id:string,qty:number){
    setMessage("");
    const next=lines.flatMap(x=>x.id!==id?[x]:qty>0?[{...x,qty}]:[]);
    try{writeGuestCart(next);setLines(next);}catch(e){setMessage(e instanceof Error?e.message:"Unable to update cart.");}
  }
  async function place(e:FormEvent){
    e.preventDefault();if(!quote||busy)return;
    setBusy(true);setMessage("");
    try{
      const client=createWebClient();if(!client)throw new Error("Shop is unavailable.");
      const req=guestRequest();
      const previous=await guestCheckoutStatus(client,req);
      const result=previous??await checkoutGuestCart(client,req,lines,quote.total,name.trim(),phone.replace(/[\s()-]/g,""));
      if(!result?.order_id)throw new Error("Checkout response unavailable. Retry to check your existing order.");
      finishGuestCart(req);setReceipt(result);setLines([]);
    }catch(e){setMessage(friendlyError(e instanceof Error?e.message:""));setRevision(v=>v+1);}
    finally{setBusy(false);}
  }
  async function onlinePay(){if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient(),r=lastGuestRequest();if(!c||!r)throw new Error("Guest order unavailable");const url=await initiateGuestPaynow(c,r);if(url)window.location.assign(url);else setRevision(v=>v+1);}catch(e){setMessage(e instanceof Error?e.message:"Payment unavailable");}finally{setBusy(false)}}
  if(loading)return <div className={styles.page}><h1 className={styles.title}>Cart</h1><p>Loading cart…</p></div>;
  if(receipt)return <div className={styles.page}><h1 className={styles.title}>Guest order</h1><section className={guest.panel}><h2>Order reference: {receipt.reference}</h2><p>Total: <strong>{money(receipt.total)}</strong></p><p role="status">{receipt.state==="awaiting_payment"?"Awaiting payment — not yet paid.":receipt.state.replaceAll("_"," ")}</p>{receipt.expires_at&&<p>Stock held until {new Date(receipt.expires_at).toLocaleString()}. {receipt.state==="payment_processing"?"Online payment may be pending. Confirm its status before paying again.":"Pay at the parts counter before the reservation expires."}</p>}{receipt.pickup_location&&<p>Collection stock location: <strong>{receipt.pickup_location}</strong></p>}<p>Keep this reference for collection. Confirm pickup details with the parts counter. No account is required.</p>{process.env.NEXT_PUBLIC_GUEST_ONLINE_CHECKOUT_ENABLED==="1"&&["awaiting_payment","payment_processing","payment_failed"].includes(receipt.state)&&receipt.expires_at&&Date.parse(receipt.expires_at)>Date.now()&&<button type="button" className={styles.button} disabled={busy} onClick={()=>void onlinePay()}>{busy?"Checking payment…":"Pay online with Paynow"}</button>}{message&&<p role="alert">{message}</p>}<button className={styles.rowCta} type="button" onClick={()=>setRevision(v=>v+1)}>Refresh status</button><button className={guest.secondary} type="button" onClick={()=>{clearGuestReceipt();setReceipt(null);setRevision(v=>v+1);}}>Continue shopping</button><Link href="/shop">Browse parts</Link></section></div>;
  return <div className={styles.page}>
    <h1 className={styles.title}>Cart</h1>
    <p className={styles.lede}>Checkout as a guest, or <Link href="/login?next=/cart">sign in</Link> for your account.</p>
    {lines.length===0?<section className={guest.panel}><p>Your cart is empty.</p><Link href="/shop" className={styles.rowCta}>Browse parts</Link></section>:<>
      <section className={guest.panel} aria-label="Cart items">
        {lines.map(line=>{const item=quote?.lines.find(x=>x.id===line.id);return <div className={guest.line} key={line.id}><div><strong>{item?.title??"Part"}</strong>{item&&<p>{money(item.unit_price)} each{item.core_charge>0?" + "+money(item.core_charge)+" core deposit":""}</p>}</div><label>Quantity<input aria-label={`Quantity for ${item?.title??line.id}`} type="number" min={1} max={10} value={line.qty} disabled={busy} onChange={e=>{if(e.target.value)change(line.id,Number(e.target.value));}} /></label><strong>{item?money(item.line_total):"—"}</strong><button type="button" className={guest.secondary} disabled={busy} onClick={()=>change(line.id,0)}>Remove</button></div>;})}
        <p className={guest.total}>Total <strong>{quote?money(quote.total):"Checking price…"}</strong></p>
      </section>
      <form className={guest.panel} onSubmit={e=>void place(e)}>
        <h2>Guest checkout</h2><p>Click &amp; collect · Pay at the parts counter. Stock is reserved for 20 minutes. {process.env.NEXT_PUBLIC_GUEST_ONLINE_CHECKOUT_ENABLED==="1"?"Online payment is available after reservation. Delivery requires a signed-in account.":"Online payment and delivery require a signed-in account for now."}</p>
        {quote?.pickup_location&&<p>Collection stock location: <strong>{quote.pickup_location}</strong></p>}
        <label>Full name<input autoComplete="name" value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={100}/></label>
        <label>Contact phone<input type="tel" autoComplete="tel" placeholder="+263771234567" value={phone} onChange={e=>setPhone(e.target.value)} required pattern="[+][1-9][0-9]{7,14}"/></label>
        <button type="submit" className={styles.button} disabled={busy||!quote}>{busy?"Placing order…":"Place guest order"}</button>
        <Link href="/shop">Continue shopping</Link>
      </form>
    </>}
    {message&&<p role="alert" className={styles.lede}>{message}</p>}
  </div>;
}
