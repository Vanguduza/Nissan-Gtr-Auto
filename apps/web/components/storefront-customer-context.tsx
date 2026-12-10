"use client";
import {createContext,useContext,useEffect,useState,type ReactNode} from "react";
import {createWebClient} from "@/lib/supabase";
import {listWishlistItems} from "@/lib/customer-wishlist";
const CustomerContext=createContext({wishlist:new Set<string>(),updateWishlist:(_id:string,_saved:boolean)=>{}});
export function StorefrontCustomerContext({children}:{children:ReactNode}){
 const [wishlist,setWishlist]=useState(new Set<string>());
 useEffect(()=>{const c=createWebClient();if(!c)return;let active=true;let epoch=0;
 async function refresh(){const ticket=++epoch;try{const {data}=await c!.auth.getSession();if(!active||ticket!==epoch)return;if(!data.session){setWishlist(new Set());return;}const r=await listWishlistItems(c!);if(active&&ticket===epoch)setWishlist(new Set(r.ok?r.data.map(x=>x.stock_item_id):[]));}catch{if(active&&ticket===epoch)setWishlist(new Set());}}
 void refresh();const s=c.auth.onAuthStateChange(()=>{window.setTimeout(()=>void refresh(),0)}).data.subscription;
 return()=>{active=false;s.unsubscribe()};},[]);
 function updateWishlist(id:string,saved:boolean){setWishlist(old=>{const next=new Set(old);if(saved)next.add(id);else next.delete(id);return next;});}
 return <CustomerContext.Provider value={{wishlist,updateWishlist}}>{children}</CustomerContext.Provider>;
}
export const useStorefrontCustomer=()=>useContext(CustomerContext);
