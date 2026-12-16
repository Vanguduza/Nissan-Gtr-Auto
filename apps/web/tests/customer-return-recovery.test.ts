import assert from "node:assert/strict";
import {test} from "node:test";
import {normalizeReturnLines,returnFingerprint,loadReturnPending,saveReturnPending,clearReturnPending,parseCustomerCases,returnPendingKey} from "../lib/customer-return-recovery.ts";
const actor="a0000000-0000-4000-8000-000000000001",peer="a0000000-0000-4000-8000-000000000002";
const invoice="b0000000-0000-4000-8000-000000000001",request="c0000000-0000-4000-8000-000000000001";
const one={sales_invoice_line_id:actor,qty:1},two={sales_invoice_line_id:peer,qty:2};
test("exact normalized return retry is stable under order and UUID casing, rejects changed terms",async()=>{
 assert.deepEqual(normalizeReturnLines([two,one]),[one,two]);
 const hash=await returnFingerprint(request,invoice,[one,two]);
 assert.equal(hash,await returnFingerprint(request,invoice,[two,{...one,sales_invoice_line_id:actor.toUpperCase()}]));
 assert.notEqual(hash,await returnFingerprint(request,invoice,[{...one,qty:2},two]));
 assert.notEqual(hash,await returnFingerprint(request,peer,[one,two]));
 for(const lines of [[],[one,one],[{...one,qty:0}],[{...one,qty:1.0001}],[{...one,qty:Infinity}],[{...one,sales_invoice_line_id:"bad"}]])assert.equal(normalizeReturnLines(lines),null);
});
test("retry metadata stores only UUID and fingerprint, separated by actor and fails closed on corruption",async()=>{
 const map=new Map<string,string>(),store={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const pending={requestId:request,fingerprint:await returnFingerprint(request,invoice,[one])};
 saveReturnPending(store,actor,pending);
 assert.deepEqual(loadReturnPending(store,actor),pending);assert.equal(loadReturnPending(store,peer),null);
 assert(!map.get(returnPendingKey(actor)!)!.includes(invoice));
 clearReturnPending(store,actor,peer);assert.deepEqual(loadReturnPending(store,actor),pending);
 clearReturnPending(store,actor,request);assert.equal(loadReturnPending(store,actor),null);
 map.set(returnPendingKey(actor)!,"invalid");assert.throws(()=>loadReturnPending(store,actor));
});
test("case history accepts only validated status and exact case kind",()=>{
 const row={id:request,kind:"return",status:"requested",updated_at:"2026-12-16T08:00:00Z",invoice_id:invoice};
 assert.deepEqual(parseCustomerCases([{...row,private_note:"hidden"}],"return"),[row]);
 for(const change of [{status:"unknown"},{kind:"warranty"},{id:"bad"},{invoice_id:"bad"},{updated_at:"bad"}])assert.equal(parseCustomerCases([{...row,...change}],"return"),null);
 assert.equal(parseCustomerCases([row,row],"return"),null);
});
