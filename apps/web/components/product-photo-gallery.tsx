"use client";
import {useRef,useState} from "react";
import {X} from "@/components/icons";
import styles from "@/app/(storefront)/parts/[oem]/pdp.module.css";
export function ProductPhotoGallery({photos,name,hint}:{photos:string[];name:string;hint:string}){
 const [index,setIndex]=useState(0);const [zoom,setZoom]=useState(false);const modal=useRef<HTMLDialogElement>(null);const start=useRef<number|null>(null);
 const i=Math.min(index,photos.length-1);
 function step(n:number){setIndex(v=>(v+n+photos.length)%photos.length);setZoom(false);}
 return <div className={styles.photoGallery}>
  <div className={styles.galleryStage} onTouchStart={e=>{start.current=e.touches[0].clientX}} onTouchEnd={e=>{if(start.current!=null){const delta=e.changedTouches[0].clientX-start.current;if(Math.abs(delta)>40)step(delta<0?1:-1);}start.current=null;}}>
   <button className={styles.photoOpen} type="button" aria-label="Enlarge product photo" onClick={()=>modal.current?.showModal()}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className={styles.photoHero} src={photos[i]} alt={name}/>
   </button>
   {photos.length>1&&<><button className={styles.prevPhoto} type="button" aria-label="Previous photo" onClick={()=>step(-1)}>‹</button><button className={styles.nextPhoto} type="button" aria-label="Next photo" onClick={()=>step(1)}>›</button></>}
  </div>
  {photos.length>1&&<div className={styles.photoThumbs}>{photos.map((url,n)=><button key={n} type="button" aria-label={"Show photo "+(n+1)} aria-pressed={i===n} onClick={()=>{setIndex(n);setZoom(false)}}>{/* eslint-disable-next-line @next/next/no-img-element */}<img className={styles.photoThumb} src={url} alt=""/></button>)}</div>}
  <p className={styles.photoHint}>{hint} · {i+1}/{photos.length}</p>
  <dialog ref={modal} className={styles.photoDialog} aria-label="Product photo viewer">
   <button className={styles.closePhoto} type="button" aria-label="Close photo" onClick={()=>{setZoom(false);modal.current?.close()}}><X size={24}/></button>
   <div className={styles.zoomArea}><button type="button" aria-label={zoom?"Zoom out":"Zoom in"} onClick={()=>setZoom(!zoom)}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={photos[i]} alt={name} className={zoom?styles.zoomed:undefined}/></button></div>
   <div className={styles.photoControls}><button type="button" onClick={()=>step(-1)} disabled={photos.length<2}>Previous</button><span>{i+1}/{photos.length}</span><button type="button" onClick={()=>step(1)} disabled={photos.length<2}>Next</button></div>
  </dialog>
 </div>;
}
