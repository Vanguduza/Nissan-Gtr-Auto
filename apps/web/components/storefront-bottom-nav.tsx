"use client";
import Link from "next/link";
import { useEffect,useState } from "react";
import {createPortal} from "react-dom";
import { usePathname } from "next/navigation";
import { Home } from "lucide-react";
import { LayoutGrid,Car,ShoppingCart,UserRound } from "@/components/icons";
import { useStorefrontCustomer } from "@/components/storefront-customer-context";
import { formatCartBadgeCount } from "@/lib/cart-count";
import styles from "./storefront-bottom-nav.module.css";
const links=[{href:"/",label:"Home",Icon:Home},{href:"/shop",label:"Shop",Icon:LayoutGrid},{href:"/vehicle",label:"Garage",Icon:Car},{href:"/cart",label:"Cart",Icon:ShoppingCart},{href:"/account",label:"Account",Icon:UserRound}];
export function StorefrontBottomNav(){
 const pathname=usePathname();
 const {cartCount}=useStorefrontCustomer();
 const badge=formatCartBadgeCount(cartCount);
 const [mounted,setMounted]=useState(false);useEffect(()=>setMounted(true),[]);
 if(!mounted)return null;
 return createPortal(<nav className={styles.nav} aria-label="Mobile shopping navigation">{links.map(({href,label,Icon})=>{
 const active=href==="/"?pathname==="/":pathname===href||pathname.startsWith(href+"/")||(href==="/shop"&&pathname.startsWith("/parts/"));
 const ariaLabel=href==="/cart"&&cartCount>0?`Cart (${cartCount} ${cartCount===1?"item":"items"})`:undefined;
 return <Link key={href} href={href} aria-label={ariaLabel} aria-current={active?"page":undefined}><span className={styles.iconWrap}><Icon size={21} aria-hidden/>{href==="/cart"&&badge?<span className={styles.badge} aria-hidden="true">{badge}</span>:null}</span><span>{label}</span></Link>;
 })}</nav>,document.body);
}
