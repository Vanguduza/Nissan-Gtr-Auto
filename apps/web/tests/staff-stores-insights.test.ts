import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@gtr/supabase-client";
import { fetchStoresInsights } from "../lib/staff-stores-insights.ts";
const kpis={abc_class_counts:[{abc_class:"A",sku_count:3}]};
function client(status:number,payload:unknown){return {functions:{async invoke(){return status===200?{data:payload,error:null}:{data:null,error:{message:"Edge Function returned a non-2xx status code",context:Response.json(payload,{status})}};}}} as unknown as SupabaseClient;}
test("warehouse KPIs survive provider failure on both old and new edge versions",async()=>{
 for(const status of [200,422]){const r=await fetchStoresInsights(client(status,{kpis,directives:[],narrative:null,gemini_used:false,error:"ai_provider_privacy_unavailable"}),{warehouseId:"fixture"});assert(r.ok);assert.deepEqual(r.data.kpis,kpis);assert.equal(r.data.numericOnly,true);assert.equal(r.data.error,"ai_provider_privacy_unavailable");}
});
test("warehouse reports the actual permission error without inventing KPI data",async()=>{const r=await fetchStoresInsights(client(403,{error:"Warehouse role required"}),{warehouseId:"fixture"});assert.deepEqual(r,{ok:false,error:"Warehouse role required"});});
test("warehouse preserves successful AI directives",async()=>{const r=await fetchStoresInsights(client(200,{kpis,directives:[{action:"restock",oem:"FIXTURE",suggested_qty:2,rationale:"Low stock"}],narrative:"Review stock",gemini_used:true,error:null,directive_id:"fixture"}),{warehouseId:"fixture"});assert(r.ok);assert.equal(r.data.numericOnly,false);assert.equal(r.data.directives.length,1);});
