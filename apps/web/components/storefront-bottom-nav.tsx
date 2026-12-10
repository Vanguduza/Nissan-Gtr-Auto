"use client";
import Link from "next/link";
import { useEffect,useState } from "react";
import {createPortal} from "react-dom";
import { usePathname } from "next/navigation";
import { Home } from "lucide-react";
import { LayoutGrid,Car,ShoppingCart,UserRound } from "@/components/icons";
import styles from "./storefront-bottom-nav.module.css";
const links=[{href:"/",label:"Home",Icon:Home},{href:"/shop",label:"Shop",Icon:LayoutGrid},{href:"/vehicle",label:"Garage",Icon:Car},{href:"/cart",label:"Cart",Icon:ShoppingCart},{href:"/account",label:"Account",Icon:UserRound}];
export function StorefrontBottomNav(){
 const pathname=usePathname();const [mounted,setMounted]=useState(false);useEffect(()=>setMounted(true),[]);
 if(!mounted)return null;
 return createPortal(<nav className={styles.nav} aria-label="Mobile shopping navigation">{links.map(({href,label,Icon})=>{
 const active=href==="/"?pathname==="/":pathname===href||pathname.startsWith(href+"/")||(href==="/shop"&&pathname.startsWith("/parts/"));
 return <Link key={href} href={href} aria-current={active?"page":undefined}><Icon size={21} aria-hidden/><span>{label}</span></Link>;
 })}</nav>,document.body);
}
