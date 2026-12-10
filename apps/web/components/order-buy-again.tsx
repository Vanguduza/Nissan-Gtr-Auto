"use client";
import Link from "next/link";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {addCartLineByOem,listInvoiceLines,type InvoiceLineRow} from "@/lib/customer-storefront";
import styles from "./account.module.css";
export function OrderBuyAgain({invoiceId}:{invoiceId:string}){
 const [lines,setLines]=useState<InvoiceLineRow[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{let active=true;const c=createWebClient();if(c)void listInvoiceLines(c,invoiceId).then(r=>{if(active&&r.ok)setLines(r.data.filter(l=>!l.is_core_charge&&l.kit_line_kind!=="component"&&!!l.stock_items?.oem_part_number&&Number(l.qty_base)>0))});return()=>{active=false;setLines([])}},[invoiceId]);
 async function add(){if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Shop unavailable");let added=0;const failed:string[]=[];for(const l of lines){const r=await addCartLineByOem(c,l.stock_items!.oem_part_number,Number(l.qty_base));if(r.ok)added++;else failed.push(l.stock_items?.description??"Part");}setMessage(added+" lines added at current pricing."+(failed.length?" Not added: "+failed.join(", ")+".":"")+" Review the cart before payment.");window.dispatchEvent(new Event("gtr:cart-changed"));}catch{setMessage("Unable to complete repeat order. Review the cart before retrying.")}finally{setBusy(false)}}
 if(!lines.length)return null;
 return <section className={styles.pageBody}><h2>Buy again</h2><p>Add previously purchased parts to your current cart. Availability, quantity and today's pricing will be checked; no payment is taken.</p><button className={styles.btn} disabled={busy} onClick={()=>void add()}>{busy?"Adding parts…":"Add order items to cart"}</button>{message&&<p role="status">{message} <Link href="/cart">Review cart →</Link></p>}</section>;
}
