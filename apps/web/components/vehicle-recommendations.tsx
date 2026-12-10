"use client";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {loadCustomerVehicle,CUSTOMER_SELECTED_VEHICLE_KEY} from "@/lib/customer-vehicle-session";
import {catalogGatewayGet,type CustomerStockResponse} from "@/lib/catalog-live-gateway";
import {type CatalogListItem} from "@/lib/catalog-product";
import {ProductRail} from "@/components/product-rail";
export function VehicleRecommendations({publicStock}:{publicStock:CatalogListItem[]}){
 const [items,setItems]=useState<CatalogListItem[]>([]);const [vehicle,setVehicle]=useState("");
 useEffect(()=>{
  const c=createWebClient();if(!c)return;let active=true;let epoch=0;
  async function refresh(){
   const seq=++epoch;setItems([]);setVehicle("");
   const selected=loadCustomerVehicle();if(!selected?.vehicleMasterId)return;
   try{
    const {data}=await c!.auth.getSession();if(!data.session||!active||seq!==epoch)return;
    const r=await catalogGatewayGet<CustomerStockResponse>(c!,"customer-stock",{maker:"nissan",vehicle_id:selected.vehicleMasterId,limit:24});
    if(!active||seq!==epoch||r.vehicle_id!==selected.vehicleMasterId)return;
    const photos=new Map(publicStock.map(p=>[p.id,p]));
    setVehicle(selected.model);setItems(r.results.filter(x=>x.fitment_status==="VERIFIED_FIT"&&x.vehicle_id===selected.vehicleMasterId&&x.stock.qty>0&&x.price?.currency==="USD").slice(0,12).map(x=>({
     id:x.stock_item_id,oem:"",name:x.name,stock:x.stock.state,usd:x.price!.amount,zig:null,category:x.category,qty:x.stock.qty,imageUrls:photos.get(x.stock_item_id)?.imageUrls
    })));
   }catch{/* Never infer compatibility if the verified gateway is unavailable. */}
  }
  void refresh();const storage=(e:StorageEvent)=>{if(e.key===CUSTOMER_SELECTED_VEHICLE_KEY)void refresh()};
  window.addEventListener("storage",storage);window.addEventListener("gtr:selected-vehicle",refresh);
  const sub=c.auth.onAuthStateChange(()=>{window.setTimeout(()=>void refresh(),0)}).data.subscription;
  return()=>{active=false;sub.unsubscribe();window.removeEventListener("storage",storage);window.removeEventListener("gtr:selected-vehicle",refresh);};
 },[publicStock]);
 return items.length>0?<ProductRail title={"Verified for your "+vehicle} seeAllHref="/shop" items={items}/>:null;
}
