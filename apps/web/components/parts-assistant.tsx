"use client";
import Link from "next/link";
import {useRef,useState} from "react";
import {loadCustomerVehicle} from "@/lib/customer-vehicle-session";
import {createWebClient} from "@/lib/supabase";
import {loadPublicProduct} from "@/lib/public-storefront";
import {ensureOpenCart,formatMoney} from "@/lib/customer-storefront";
import type {CatalogProduct} from "@/lib/catalog-product";
import {parseSupportCartProposal,parseSupportCartConfirmation,type SupportCartProposal} from "@/lib/support-cart-proposal";
import styles from "@/app/(storefront)/parts-assistant/assistant.module.css";
type Match={id:string;name:string;category:string|null;fitment?:"VERIFIED_FIT"|"FITMENT_UNRESOLVED"};
type DisplayMatch = Match & { liveProduct?: CatalogProduct; checkedAt?: string };

function AddSupportProduct({ item }: { item: CatalogProduct }) {
 const pending = useRef(false);
 const request = useRef<{actor:string;cart:string;id:string}|undefined>(undefined);
 const [proposal,setProposal] = useState<{actor:string;value:SupportCartProposal}>();
 const [busy,setBusy] = useState(false);
 const [added,setAdded] = useState(false);
 const [error,setError] = useState("");

 async function prepare() {
  if (pending.current || added || proposal) return;
  const client=createWebClient();
  if(!client){setError("Sign in to prepare this item.");return;}
  pending.current=true;setBusy(true);setError("");
  try{
   const {data}=await client.auth.getSession();
   const actor=data.session?.user.id;
   if(!actor)throw Error("Customer session unavailable");
   const cart=await ensureOpenCart(client);
   if(!cart.ok)throw Error("Cart unavailable");
   const {data:current}=await client.auth.getSession();
   if(current.session?.user.id!==actor)throw Error("Customer session changed");
   if(request.current?.actor!==actor||request.current?.cart!==cart.data.id){
    request.current={actor,cart:cart.data.id,id:crypto.randomUUID()};
   }
   const result=await client.rpc("prepare_gtr_support_cart_proposal",{
    p_cart_id:cart.data.id,p_product_id:item.id,p_request_id:request.current.id,
   });
   if(result.error)throw Error("Proposal unavailable");
   const value=parseSupportCartProposal(result.data,cart.data.id,item.id);
   if(!value||Date.parse(value.expires_at)<=Date.now()){
    request.current=undefined;
    setError("A current proposal is unavailable. Check stock or prepare again.");
    return;
   }
   setProposal({actor,value});
  }catch{setError("Unable to prepare a current cart proposal. Try again.");}
  finally{pending.current=false;setBusy(false);}
 }

 async function confirm(){
  if(pending.current||added||!proposal)return;
  const client=createWebClient();
  if(!client){setError("Sign in to confirm this item.");return;}
  pending.current=true;setBusy(true);setError("");
  try{
   const {data}=await client.auth.getSession();
   if(data.session?.user.id!==proposal.actor)throw Error("Customer session changed");
   // Do not create a fresh request on network failure: the original proposal
   // may already have been committed and can be checked by the same ID.
   const result=await client.rpc("confirm_gtr_support_cart_proposal",{p_proposal_id:proposal.value.proposal_id});
   if(result.error)throw Error("Confirmation unavailable");
   const outcome=parseSupportCartConfirmation(result.data);
   if(outcome?.status==="refresh_required"){
    setProposal(undefined);request.current=undefined;
    setError("The proposal expired or stock/pricing changed. Prepare a new proposal before confirming.");
    return;
   }
   if(outcome?.status!=="confirmed")throw Error("Confirmation unavailable");
   setAdded(true);setProposal(undefined);request.current=undefined;
   window.dispatchEvent(new Event("gtr:cart-changed"));
  }catch{setError("Confirmation could not be verified. Check your cart or retry this same proposal.");}
  finally{pending.current=false;setBusy(false);}
 }
 if(added)return <p role="status">Added to cart. <Link href="/cart">View cart</Link></p>;
 return <>
  {proposal?(
   <div aria-label="Cart proposal">
    <p>Review one {proposal.value.title} before adding it to your cart.</p>
    <div>Unit price: {formatMoney(proposal.value.unit_price,proposal.value.currency)}</div>
    {proposal.value.core_charge>0&&<div>Core charge: {formatMoney(proposal.value.core_charge,proposal.value.currency)}</div>}
    <div>Item subtotal: {formatMoney(proposal.value.subtotal,proposal.value.currency)}</div>
    <small>Valid until <time dateTime={proposal.value.expires_at}>{new Date(proposal.value.expires_at).toLocaleTimeString("en-ZW",{hour:"2-digit",minute:"2-digit",timeZone:"Africa/Harare"})} Harare time</time>. Stock is not reserved. Checkout calculates the final total.</small>
    <div><button type="button" disabled={busy} onClick={()=>void confirm()}>{busy?"Checking…":"Confirm add to cart"}</button></div>
    <p><Link href="/cart">Check your cart</Link> if a previous confirmation was interrupted.</p>
   </div>
  ):(
   <button type="button" disabled={busy} onClick={()=>void prepare()}>{busy?"Preparing…":"Add "+item.name+" to cart"}</button>
  )}
  {error&&<p role="alert">{error}</p>}
 </>;
}

function ProductMatches({ matches }: { matches: DisplayMatch[] }) {
 return (
  <section aria-label="Possible matches">
   <h2>Possible matches</h2>
   {matches.length === 0 ? <p>No confident matches. Contact the parts counter.</p> : (
    <ul>{matches.map((match) => {
     const product = match.liveProduct;
     return (
      <li key={match.id}>
       <Link href={"/parts/" + encodeURIComponent(match.id)}>{product?.name ?? match.name} →</Link>
       {match.category && <div>{match.category}</div>}
       {product && <div>{product.stock === "backorder" ? "No saleable stock at last check" : "In stock at last check"}</div>}
       {product?.usd != null && <div>{formatMoney(product.usd, "USD")} at last check</div>}
       {match.checkedAt && (
        <small>Checked at <time dateTime={match.checkedAt}>
         {new Date(match.checkedAt).toLocaleTimeString("en-ZW", {
          hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare",
         })} Harare time
        </time></small>
       )}
       {match.fitment === "VERIFIED_FIT" && <div>Verified fit for your selected vehicle</div>}
       {match.fitment === "FITMENT_UNRESOLVED" && <div>Fitment needs confirmation</div>}
       {product && product.usd != null && (product.stock === "in_stock" || product.stock === "low") && (
        <AddSupportProduct item={product} />
       )}
      </li>
     );
    })}</ul>
   )}
   <p>Confirm compatibility and current price on the product page.</p>
  </section>
 );
}
async function photoData(file:File){
 if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>10_000_000)throw new Error("Choose a JPEG, PNG or WebP photo under 10 MB.");
 const bitmap=await createImageBitmap(file);
 try{
 const scale=Math.min(1,768/Math.max(bitmap.width,bitmap.height));
 const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
 const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Photo processing unavailable");
 ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
 const data=canvas.toDataURL("image/jpeg",.7).split(",")[1];if(data.length>600000)throw new Error("Choose a smaller photo");return data;
 }finally{bitmap.close();}
}
export function PartsAssistant({initialQuery="",inline=false}:{initialQuery?:string;inline?:boolean}){
 const [order,setOrder]=useState<{id:string;status:string}>();
 const [payment,setPayment]=useState<{id:string;currency:"USD"|"ZIG";total:number;paid:number;balance:number;checkedAt:string}>();
 const [delivery,setDelivery]=useState<{id:string;mode:"dispatch"|"immediate";status:string;checkedAt:string}>();
 const [caseStatus,setCaseStatus]=useState<{id:string;kind:"return"|"warranty";status:string;updatedAt:string;checkedAt:string}>();
 const [accountSupport,setAccountSupport]=useState<"staff"|"orders"|"returns"|"warranty"|"quotation"|"quotation_account">();
 const [query,setQuery]=useState(initialQuery);const [image,setImage]=useState<string>();const [consent,setConsent]=useState(false);const [busy,setBusy]=useState(false);const [processing,setProcessing]=useState(false);const [matches,setMatches]=useState<DisplayMatch[]|null>(null);const [message,setMessage]=useState("");const [login,setLogin]=useState(false);
 async function submit(e:React.FormEvent){e.preventDefault();if(busy||processing||!consent||(!query.trim()&&!image))return;setBusy(true);setMessage("");setMatches(null);setAccountSupport(undefined);setCaseStatus(undefined);setDelivery(undefined);setOrder(undefined);setPayment(undefined);setLogin(false);
 try{const c=createWebClient();if(!c)throw new Error("Assistant unavailable");const {data}=await c.auth.getSession();if(!data.session){setLogin(true);return;}
 const vehicle=loadCustomerVehicle();
 const context=[vehicle?.model,vehicle?.generation,vehicle?.engine].filter(Boolean).join(" ");
 const contextualQuery=[query.trim(),context?"Selected vehicle: "+context:""].filter(Boolean).join(". ").slice(0,500);
 const r=await c.functions.invoke("storefront-assistant",{body:{query:contextualQuery,consent:true,...(vehicle?.vehicleMasterId?{vehicleId:vehicle.vehicleMasterId}:{}),...(image?{image}:{})}});
 if(r.error)throw new Error("Assistant unavailable or daily usage limit reached. Try normal search or contact the counter.");
 const support=r.data?.accountSupport;
 if(support==="staff"||support==="orders"||support==="returns"||support==="warranty"||support==="quotation"||support==="quotation_account"){
  const current=r.data?.order;
  if(support==="orders"&&typeof current?.id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(current.id)&&typeof current.status==="string"){
   setOrder({id:current.id,status:current.status});
  }
  const financial=r.data?.payment;
  if(support==="orders"&&typeof financial?.id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(financial.id)&&
    (financial.currency==="USD"||financial.currency==="ZIG")&&
    [financial.total,financial.paid,financial.balance].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER/100)&&
    typeof financial.checkedAt==="string"&&Number.isFinite(Date.parse(financial.checkedAt))){
   setPayment({id:financial.id,currency:financial.currency,total:financial.total,paid:financial.paid,balance:financial.balance,checkedAt:financial.checkedAt});
  }
  const d=r.data?.delivery;
  if(support==="orders"&&typeof d?.id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(d.id)&&
    (d.mode==="dispatch"||d.mode==="immediate")&&typeof d.status==="string"&&d.status.length<=80&&
    typeof d.checkedAt==="string"&&Number.isFinite(Date.parse(d.checkedAt))){
   setDelivery({id:d.id,mode:d.mode,status:d.status,checkedAt:d.checkedAt});
  }
  const c=r.data?.caseStatus;
  if((support==="returns"||support==="warranty")&&c?.kind===(support==="returns"?"return":"warranty")&&
    typeof c.id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(c.id)&&
    typeof c.status==="string"&&c.status.length<=80&&typeof c.updatedAt==="string"&&Number.isFinite(Date.parse(c.updatedAt))&&
    typeof c.checkedAt==="string"&&Number.isFinite(Date.parse(c.checkedAt))){
   setCaseStatus({id:c.id,kind:c.kind,status:c.status,updatedAt:c.updatedAt,checkedAt:c.checkedAt});
  }
  setAccountSupport(support);setImage(undefined);return;
 }
 const suggested: Match[] = Array.isArray(r.data?.matches) ? r.data.matches : [];
 const results = await Promise.all(suggested.map(async (match, index): Promise<DisplayMatch> => {
  if (index >= 5) return match;
  try {
   const detail = await loadPublicProduct(c, match.id);
   return detail.ok ? { ...match, liveProduct: detail.data, checkedAt: new Date().toISOString() } : match;
  } catch {
   return match;
  }
 }));
 setMatches(results);setImage(undefined);
 }catch(e){setMessage(e instanceof Error?e.message:"Assistant unavailable");}finally{setBusy(false);}}
 return <div className={styles.shell}><p className={styles.kicker}>NISSAN GTR · PARTS DISCOVERY</p>{inline?<h2>Search by photo</h2>:<h1>Find a part with AI</h1>}<p>Describe the part or upload a photo. Suggestions are possible matches, not verified vehicle fitment.</p>
 <form onSubmit={submit}><label>Describe the part<textarea value={query} onChange={e=>setQuery(e.target.value)} maxLength={500} rows={4} placeholder="e.g. Front brake pads for a Nissan Navara"/></label>
 <label>Part photo (optional)<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||processing} onChange={async e=>{const f=e.target.files?.[0];setImage(undefined);setMessage("");if(!f)return;setProcessing(true);try{setImage(await photoData(f))}catch(err){setMessage(err instanceof Error?err.message:"Invalid photo")}finally{setProcessing(false);e.target.value="";}}}/></label>
 {image&&<button type="button" onClick={()=>setImage(undefined)}>Remove selected photo</button>}
 <label className={styles.consent}><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I agree to send this description and selected photo to the configured AI provider for parts matching. Do not include personal information or vehicle identification numbers.</label>
 <button disabled={busy||processing||!consent||(!query.trim()&&!image)}>{busy?"Finding parts…":processing?"Preparing photo…":"Find possible matches"}</button></form>
 {login&&<p role="status"><Link href="/login?next=%2Fparts-assistant">Sign in</Link> to use the assistant.</p>}
 {accountSupport==="orders"&&<p role="status">{payment
  ? <><strong>Recorded payment: {payment.currency} {payment.paid.toFixed(2)}.</strong> Recorded total: {payment.currency} {payment.total.toFixed(2)}. Recorded balance: {payment.currency} {payment.balance.toFixed(2)}. Checked <time dateTime={payment.checkedAt}>{new Date(payment.checkedAt).toLocaleString()}</time>. <Link href={"/account/orders/"+payment.id}>Open this order</Link> for payment details and receipts.</>
  : delivery
   ? <><strong>Recorded {delivery.mode==="dispatch"?"delivery":"collection"} status: {delivery.status}.</strong> Checked <time dateTime={delivery.checkedAt}>{new Date(delivery.checkedAt).toLocaleString()}</time>. This is not live tracking or an arrival estimate. <Link href={"/account/orders/"+delivery.id}>Open this order</Link></>
  : order
   ? <><strong>{order.status}.</strong> <Link href={"/account/orders/"+order.id}>Open this order</Link></>
   : <><Link href="/account/orders">Open your orders</Link> to check payment, receipts and delivery.</>}</p>}
 {caseStatus&&<div role="status"><strong>{caseStatus.kind==="return"?"Return request":"Warranty claim"}: {caseStatus.status}.</strong> Last updated <time dateTime={caseStatus.updatedAt}>{new Date(caseStatus.updatedAt).toLocaleString()}</time>. Checked <time dateTime={caseStatus.checkedAt}>{new Date(caseStatus.checkedAt).toLocaleString()}</time>.</div>}
 {accountSupport==="returns"&&<p role="status"><Link href="/account/returns">Open returns</Link> to submit a request against your invoice for review.</p>}
 {accountSupport==="warranty"&&<p role="status"><Link href="/account/chat?kind=support&subject=Warranty%20enquiry">Ask our support team about your warranty</Link>. Have your invoice and part details ready. Coverage is subject to review.</p>}
 {accountSupport==="quotation"&&<p role="status"><Link href="/account/chat?kind=parts&subject=Quotation%20request">Ask the parts counter for a quotation</Link>. Include the parts and quantities you need.</p>}
 {accountSupport==="quotation_account"&&<p role="status"><Link href="/account/quotations">Open your quotations</Link> to download PDFs shared with your account.</p>}
 {accountSupport==="staff"&&<p role="status"><Link href="/contact">Contact our team</Link> with your request.</p>}
 {message&&<p role="alert">{message}</p>}{matches && <ProductMatches matches={matches} />}
 <p><Link href="/shop">Search stock normally</Link> · <Link href="/contact">Contact the parts counter</Link></p></div>;
}
