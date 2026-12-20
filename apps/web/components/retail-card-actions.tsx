"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect,useRef,useState } from "react";
import { createPortal } from "react-dom";
import { Heart,ShoppingCart,Images,X } from "@/components/icons";
import { PriceDual } from "@/components/price-dual";
import { StockBadge } from "@/components/stock-badge";
import { createWebClient,friendlyError } from "@/lib/supabase";
import { addWishlistItem,removeWishlistItem } from "@/lib/customer-wishlist";
import { addCartLineByOem } from "@/lib/customer-storefront";
import { loadCatalogProduct,partHref,type CatalogListItem } from "@/lib/catalog-product";
import { useStorefrontCustomer } from "@/components/storefront-customer-context";
import { addGuestCartLine } from "@/lib/guest-cart";
import { recordProductView } from "@/lib/storefront-discovery";
import styles from "./product-rail.module.css";
export function RetailCardActions({item}:{item:CatalogListItem}){
 const router=useRouter();const dialog=useRef<HTMLDialogElement>(null);
 const [mounted,setMounted]=useState(false);useEffect(()=>setMounted(true),[]);
 const [pending,setPending]=useState(false);const [message,setMessage]=useState("");
 const {wishlist,updateWishlist}=useStorefrontCustomer();const saved=!!item.id&&wishlist.has(item.id);
 const href=partHref(item);
 async function act(kind:"cart"|"wishlist"){
  if(pending||!item.id)return;
  setPending(true);setMessage("");
  try {
   const client=createWebClient();if(!client)throw new Error("Shop unavailable");
   const {data}=await client.auth.getSession();
   if(!data.session){if(kind==="cart"){addGuestCartLine(item.id);setMessage("Added to cart");window.dispatchEvent(new Event("gtr:cart-changed"));return;}dialog.current?.close();router.push("/login?next="+encodeURIComponent(href));return;}
   if(kind==="wishlist"){
    const r=await (saved?removeWishlistItem(client,{stockItemId:item.id}):addWishlistItem(client,{stockItemId:item.id}));
    if(!r.ok)throw new Error(r.error);updateWishlist(item.id,!saved);setMessage(saved?"Removed from wishlist":"Saved to wishlist");
   }else{
    // Resolve the current signed-in product through the existing authorized data layer.
    const product=await loadCatalogProduct(client,item.id);
    if(!product.ok)throw new Error("Product is no longer available");
    const r=await addCartLineByOem(client,product.data.oem,1);
    if(!r.ok)throw new Error(/customer profile required/i.test(r.error)?"You are signed in with a staff account. Use Counter POS or open Cart to sign out for guest checkout.":r.error);setMessage("Added to cart");window.dispatchEvent(new Event("gtr:cart-changed"));
   }
  }catch(e){setMessage(friendlyError(e instanceof Error?e.message:"Unable to update product"));}
  finally{setPending(false);}
 }
 const canAdd=item.stock!=="backorder"&&item.stock!=="counter_only"&&item.usd!=null;
 return <>
  <div className={styles.actions}>
   <button type="button" aria-label={(saved?"Remove ":"Save ")+item.name+(saved?" from wishlist":" to wishlist")} aria-pressed={saved} disabled={pending||!item.id} onClick={()=>void act("wishlist")}><Heart size={18} fill={saved?"currentColor":"none"} aria-hidden/></button>
   <button type="button" aria-label={"Quick view "+item.name} onClick={()=>{if(item.id)recordProductView(item.id);dialog.current?.showModal();}}><Images size={18} aria-hidden/></button>
   <button type="button" className={styles.quickAdd} disabled={pending||!canAdd||!item.id} aria-label={"Add "+item.name+" to cart"} onClick={()=>void act("cart")}><ShoppingCart size={18} aria-hidden/><span>+</span></button>
  </div>
  {message&&<p className={styles.feedback} role="status">{message} {(message==="Added to cart"||/staff account/i.test(message))&&<Link href="/cart">{message==="Added to cart"?"View cart":"Open Cart"}</Link>}</p>}
  {mounted&&createPortal(<dialog ref={dialog} className={styles.quickDialog} aria-label={"Quick view "+item.name} onClick={e=>{if(e.target===e.currentTarget)e.currentTarget.close();}}>
   <div className={styles.dialogBody}>
    <button type="button" className={styles.close} aria-label="Close quick view" onClick={()=>dialog.current?.close()}><X size={24} aria-hidden/></button>
    <ProductMedia item={item} large/>
    <h2>{item.name}</h2><StockBadge state={item.stock}/>
    {item.usd!=null?<PriceDual usd={item.usd}/>:<p>Price on request</p>}
    <p>Confirm compatibility for your vehicle on the product page.</p>
    <button className={styles.dialogAdd} type="button" disabled={!canAdd||pending} onClick={()=>void act("cart")}>Add to cart</button>
    {message&&<p role="status">{message}</p>}
    <Link href={href} onClick={()=>dialog.current?.close()}>View full product details →</Link>
   </div>
  </dialog>,document.body)}
 </>;
}
export function ProductMedia({item,large=false}:{item:CatalogListItem;large?:boolean}){
 const [failed,setFailed]=useState(false);
 const photo=item.imageUrls?.[0];
 return <div className={large?styles.dialogMedia:styles.thumb}>
  {photo&&!failed?/* eslint-disable-next-line @next/next/no-img-element */ <img src={photo} alt={item.name} loading="lazy" onError={()=>setFailed(true)}/>:<span className={styles.noPhoto}><Images size={large?38:22} aria-hidden/><span>Photo pending</span></span>}
  {item.listUsd!=null&&item.usd!=null&&item.listUsd>item.usd&&<span className={styles.discount}>−{Math.round(100*(item.listUsd-item.usd)/item.listUsd)}%</span>}
 </div>;
}
