// Operational recommendations are calculated from the authorized warehouse KPI rows, not generated IDs.
export type EvidenceRow = Record<string,unknown>;
export function record(v:unknown):EvidenceRow {return v && typeof v==='object'&&!Array.isArray(v)?v as EvidenceRow:{};}
export function rows(v:unknown):EvidenceRow[] {return Array.isArray(v)?v.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)) as EvidenceRow[]:[];}
export function number(v:unknown):number|null {if(typeof v!=='number'&&(typeof v!=='string'||!v.trim()))return null;const n=Number(v);return Number.isFinite(n)?n:null;}
export function oem(v:unknown):string|null {return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/.test(v.trim())?v.trim():null;}
export type WarehouseCandidate={oem:string;onHand:number|null;sold:number|null;reorderPoint:number|null;quantity:number|null;reason:string;kind:'replenish'|'clearance'};
export function warehouseCandidates(kpis:unknown):{replenish:WarehouseCandidate[];clearance:WarehouseCandidate[]} {
 const d=record(kpis), movement=record(d.movement);const replenish=new Map<string,WarehouseCandidate>();const clearance=new Map<string,WarehouseCandidate>();
 for(const r of [...rows(d.tier_a_fast_movers),...rows(movement.reorder_candidates)]){
  const part=oem(r.oem),onHand=number(r.on_hand),threshold=number(r.reorder_point),sold=number(r.qty_sold),qty=number(r.reorder_qty);
  if(!part||onHand===null||threshold===null||threshold<0||onHand>threshold)continue;
  replenish.set(part.toUpperCase(),{oem:part,onHand,sold,reorderPoint:threshold,quantity:qty!==null&&qty>0?qty:null,reason:'Stock is at or below its reorder point. Review demand and incoming orders before buying.',kind:'replenish'});
 }
 for(const r of rows(d.open_forecast_suggestions)){
  const part=oem(r.oem),qty=number(r.suggested_qty);if(!part||qty===null||qty<=0||r.status!=='open')continue;
  const existing=replenish.get(part.toUpperCase());replenish.set(part.toUpperCase(),{oem:part,onHand:number(r.on_hand)??existing?.onHand??null,sold:existing?.sold??null,reorderPoint:existing?.reorderPoint??null,quantity:qty,reason:'An open replenishment forecast recommends this quantity. Check supplier lead time and existing orders.',kind:'replenish'});
 }
 const planning=record(d.planning);
 if('history_first_record' in planning){
   // Legacy thresholds are secondary review signals. Never prefill their quantities when strategic planning is available.
   for(const c of replenish.values()){c.quantity=null;c.reason+=' Check the demand strategy and outstanding orders; the threshold alone does not establish a purchase quantity.';}
   for(const r of rows(planning.coverage_risk)){const part=oem(r.oem);if(!part)continue;const qty=number(r.review_qty);replenish.set(part.toUpperCase(),{oem:part,onHand:number(r.on_hand),sold:number(r.sold_90d),reorderPoint:number(r.reorder_point),quantity:qty!==null&&qty>0?qty:null,reason:'Review current coverage, demand and incoming orders. A calculated quantity is shown only where supported.',kind:'replenish'});}
 }
 const actualMovement=Array.isArray(movement.no_sales_stock)&&Array.isArray(movement.long_coverage_stock);
 for(const r of actualMovement?[...rows(movement.no_sales_stock),...rows(movement.long_coverage_stock)]:rows(d.tier_c_slow_movers)){
  const part=oem(r.oem),onHand=number(r.on_hand),sold=number(r.qty_sold);if(!part||onHand===null||onHand<=0||replenish.has(part.toUpperCase()))continue;
  const reason=actualMovement?sold===0?'No posted sales in this period; stock is currently on hand. Check arrival date and margin before offering a promotion.':'Current stock exceeds total units sold during this period. Review stock age and future demand before offering a promotion.':'Lower sales-value tier with stock on hand. Review demand, stock age and margin before offering a promotion.';
  clearance.set(part.toUpperCase(),{oem:part,onHand,sold,reorderPoint:null,quantity:null,reason,kind:'clearance'});
 }
 return {replenish:[...replenish.values()],clearance:[...clearance.values()]};
}
export function purchaseReviewUrl(c:WarehouseCandidate,warehouse:string):string {
 const p=new URLSearchParams({insight_oem:c.oem,insight_warehouse:warehouse});if(c.quantity!==null&&c.quantity>0)p.set('insight_qty',String(c.quantity));return '/procurement/orders/new?'+p;
}
export function discountReviewUrl(part:string):string{return '/staff/crm/product-pages?'+new URLSearchParams({insight_oem:part});}
