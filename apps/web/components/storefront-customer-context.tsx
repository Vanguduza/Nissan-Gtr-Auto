"use client";
import {createContext,useCallback,useContext,useEffect,useState,type ReactNode} from "react";
import {CART_CHANGED_EVENT,countGuestCartItems,countPrimaryCartItems} from "@/lib/cart-count";
import {listWishlistItems} from "@/lib/customer-wishlist";
import {readGuestCart} from "@/lib/guest-cart";
import {createWebClient} from "@/lib/supabase";
type CustomerContextValue={
 wishlist:Set<string>;
 updateWishlist:(id:string,saved:boolean)=>void;
 cartCount:number;
 setCartCount:(count:number)=>void;
 refreshCartCount:()=>void;
};
const CustomerContext=createContext<CustomerContextValue>({
 wishlist:new Set<string>(),
 updateWishlist:(_id:string,_saved:boolean)=>{},
 cartCount:0,
 setCartCount:(_count:number)=>{},
 refreshCartCount:()=>{},
});
export function StorefrontCustomerContext({children}:{children:ReactNode}){
 const [wishlist,setWishlist]=useState(new Set<string>());
 const [cartCount,setCartCountState]=useState(0);
 const setCartCount=useCallback((count:number)=>{
  setCartCountState(Number.isFinite(count)&&count>0?Math.round(count):0);
 },[]);
 const loadCartCount=useCallback(async (client:ReturnType<typeof createWebClient>,isCurrent:()=>boolean)=>{
  try{
   if(!client){
    if(isCurrent())setCartCountState(countGuestCartItems(readGuestCart()));
    return;
   }
   const {data}=await client.auth.getSession();
   if(!isCurrent())return;
   if(!data.session){
    setCartCountState(countGuestCartItems(readGuestCart()));
    return;
   }
   const {data:cust}=await client
    .from("customers")
    .select("id")
    .eq("profile_id",data.session.user.id)
    .maybeSingle();
   if(!isCurrent())return;
   if(!cust?.id){
    // Signed-in staff/admin without a customer profile must never see another customer's cart.
    setCartCountState(0);
    return;
   }
   const {data:cart}=await client
    .from("pos_carts")
    .select("id")
    .eq("customer_id",cust.id)
    .eq("status","open")
    .eq("channel","storefront")
    .order("created_at",{ascending:false})
    .limit(1)
    .maybeSingle();
   if(!isCurrent())return;
   if(!cart?.id){
    setCartCountState(0);
    return;
   }
   const {data:rows}=await client
    .from("pos_cart_lines")
    .select("qty, is_core_charge, parent_line_id, kit_line_kind")
    .eq("cart_id",cart.id);
   if(!isCurrent())return;
   setCartCountState(countPrimaryCartItems(rows??[]));
  }catch{
   if(isCurrent())setCartCountState(0);
  }
 },[]);
 const refreshCartCount=useCallback(()=>{
  const c=createWebClient();
  let active=true;
  void loadCartCount(c,()=>active);
 },[loadCartCount]);
 useEffect(()=>{
  const c=createWebClient();
  let active=true;
  let epoch=0;
  let cartEpoch=0;
  async function refresh(){
   const ticket=++epoch;
   const cartTicket=++cartEpoch;
   if(!c){
    if(active&&cartTicket===cartEpoch)setCartCountState(countGuestCartItems(readGuestCart()));
    return;
   }
   try{
    const {data}=await c.auth.getSession();
    if(!active||ticket!==epoch)return;
    if(!data.session){
     setWishlist(new Set());
     setCartCountState(countGuestCartItems(readGuestCart()));
     return;
    }
    const [wishRes]=await Promise.all([
     listWishlistItems(c),
     loadCartCount(c,()=>active&&cartTicket===cartEpoch),
    ]);
    if(active&&ticket===epoch)setWishlist(new Set(wishRes.ok?wishRes.data.map(x=>x.stock_item_id):[]));
   }catch{
    if(active&&ticket===epoch){
     setWishlist(new Set());
     setCartCountState(0);
    }
   }
  }
  function onCartChanged(){
   const cartTicket=++cartEpoch;
   void loadCartCount(c,()=>active&&cartTicket===cartEpoch);
  }
  function onStorage(e:StorageEvent){
   if(e.key===null||e.key==="gtr.guest.cart.v1"||e.key==="gtr.storefront.cart_id"){
    onCartChanged();
   }
  }
  void refresh();
  window.addEventListener(CART_CHANGED_EVENT,onCartChanged);
  window.addEventListener("storage",onStorage);
  const sub=c?c.auth.onAuthStateChange(()=>{window.setTimeout(()=>void refresh(),0)}).data.subscription:null;
  return()=>{
   active=false;
   window.removeEventListener(CART_CHANGED_EVENT,onCartChanged);
   window.removeEventListener("storage",onStorage);
   sub?.unsubscribe();
  };
 },[loadCartCount]);
 function updateWishlist(id:string,saved:boolean){
  setWishlist(old=>{const next=new Set(old);if(saved)next.add(id);else next.delete(id);return next;});
 }
 return <CustomerContext.Provider value={{wishlist,updateWishlist,cartCount,setCartCount,refreshCartCount}}>{children}</CustomerContext.Provider>;
}
export const useStorefrontCustomer=()=>useContext(CustomerContext);
