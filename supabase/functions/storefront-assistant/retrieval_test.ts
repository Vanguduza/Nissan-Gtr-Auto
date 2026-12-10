import { assertEquals } from "jsr:@std/assert@1";
import { retrievalTerms,mergeRetail } from "./retrieval.ts";
import { validEmbedding } from "./embedding.ts";
const row=(id:string,qty=1)=>({stock_item_id:id,title:id,category:null,qty_saleable:qty});
Deno.test("query extraction bounds and deduplicates untrusted model output",()=>{
 assertEquals(retrievalTerms("  oil filter ",{terms:["oil filter","oil    element",null,"a","brake","wheel","pump","extra"]}),["oil filter","oil element","brake","wheel","pump"]);
});
Deno.test("fusion deduplicates, excludes unavailable inventory, and rewards independent retrieval",()=>{
 assertEquals(mergeRetail([[row("a"),row("b"),row("b"),row("out",0)],[row("b"),row("c")]]).map(r=>r.stock_item_id),["b","a","c"]);
});
Deno.test("retrieved item beyond initial page remains eligible",()=>{
 const stock=Array.from({length:150},(_,i)=>row("part-"+i));
 assertEquals(mergeRetail([[stock[149]]]).map(r=>r.stock_item_id),["part-149"]);
});
Deno.test("embedding validator rejects malformed, zero, and nonfinite vectors",()=>{
 assertEquals(validEmbedding(Array(768).fill(0)),false);
 assertEquals(validEmbedding(Array(768).fill(NaN)),false);
 assertEquals(validEmbedding(Array(767).fill(1)),false);
 assertEquals(validEmbedding(Array(768).fill(.01)),true);
});
