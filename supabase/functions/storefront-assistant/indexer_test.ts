import { assertEquals,assert,assertRejects } from "jsr:@std/assert@1";
import { indexPage } from "./indexer.ts";
import { EMBEDDING_VERSION,EmbeddingPaymentRequired } from "./embedding.ts";
import { runScheduledPage } from "./scheduler.ts";
const ID="00000000-0000-4000-8000-000000000150";
const PHOTO="photo:fixture";
const env={SUPABASE_URL:"http://127.0.0.1:54321",SUPABASE_SERVICE_ROLE_KEY:"fixture-service",SUPABASE_ANON_KEY:"fixture-anon"};
type State={existing:{stock_item_id:string;source_key:string;source_revision:string}[];writes:Record<string,unknown>[];deleted:number;embeds:number;photo:boolean;fail:boolean;paymentRequired:boolean;empty:boolean; noSources:boolean; malformed:boolean; deleteRevisions:string[]};
const json=(v:unknown)=>new Response(JSON.stringify(v),{headers:{"content-type":"application/json"}});
async function fixture(fn:(s:State)=>Promise<void>){
 const before=new Map(Object.keys(env).map(k=>[k,Deno.env.get(k)]));
 for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
 const real=globalThis.fetch;
 const s:State={existing:[],writes:[],deleted:0,embeds:0,photo:false,fail:false,paymentRequired:false,empty:false,noSources:false,malformed:false,deleteRevisions:[]};
 globalThis.fetch=async(input,init)=>{
  const req=new Request(input,init),url=new URL(req.url);
  if(url.origin===env.SUPABASE_URL){
   if(url.pathname.endsWith("/storefront_embedding_snapshot"))return json({
    ids:s.empty?[]:[ID],
    sources:s.empty||s.noSources?[]:[
     {stock_item_id:s.malformed?"00000000-0000-4000-8000-000000000151":ID,source_key:"text",source_revision:"t2",title:"Oil filter",category:"Filters",image_path:null,document_text:"Oil filter Steel"},
     {stock_item_id:ID,source_key:PHOTO,source_revision:"p2",title:"Oil filter",category:"Filters",image_path:"fixture.jpg",document_text:"Oil filter"}
    ]
   });
   if(url.pathname.endsWith("/get_ai_runtime_configuration"))return json({provider:"gemini",model:"fixture",api_key:"fixture-ai"});
   if(url.pathname.startsWith("/storage/v1/object/"))return new Response(new Uint8Array([255,216,255,217]),{headers:{"Content-Type":"image/jpeg"}});
   if(url.pathname==="/rest/v1/storefront_search_embeddings"){
    if(req.method==="GET")return json(s.existing);
    if(req.method==="POST"){s.writes.push(await req.json());return new Response(null,{status:201});}
    if(req.method==="DELETE"){s.deleted++;s.deleteRevisions.push(url.searchParams.get("source_revision")??"missing");return new Response(null,{status:204});}
   }
  }
  if(url.hostname==="generativelanguage.googleapis.com"&&url.pathname.endsWith(":embedContent")){
   s.embeds++;const body=await req.json();
   assertEquals(body.output_dimensionality,768);
   if(body.content.parts.some((p:{inlineData?:unknown})=>p.inlineData))s.photo=true;
   return s.paymentRequired?new Response(null,{status:402}):s.fail?new Response(null,{status:503}):json({embedding:{values:Array.from({length:768},(_,i)=>i===0?1:0)}});
  }
  throw new Error("Unexpected fixture endpoint");
 };
 try{await fn(s);}finally{globalThis.fetch=real;for(const [k,v] of before){if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);}}
}
Deno.test("indexer creates versioned text and photo embeddings",()=>fixture(async s=>{
 const result=await indexPage(null,1);
 assertEquals(result,{next:ID,indexed:2,unchanged:0,failed:0,done:false});
 assert(s.photo);assertEquals(s.embeds,2);
 assert(s.writes.every(w=>w.model===EMBEDDING_VERSION));
}));
Deno.test("unchanged sources skip the provider and obsolete sources are removed",()=>fixture(async s=>{
 s.existing=[{stock_item_id:ID,source_key:"text",source_revision:"t2"},{stock_item_id:ID,source_key:PHOTO,source_revision:"p2"},{stock_item_id:ID,source_key:"photo:old",source_revision:"old"}];
 const result=await indexPage(null,1);
 assertEquals(result.unchanged,2);assertEquals(s.embeds,0);assertEquals(s.deleted,1);assertEquals(s.deleteRevisions,["eq.old"]);
}));
Deno.test("provider failure is counted and never stores a fabricated embedding",()=>fixture(async s=>{
 s.fail=true;const result=await indexPage(null,1);
 assertEquals(result.failed,2);assertEquals(s.writes.length,0);
}));
Deno.test("empty final page marks the sweep done",()=>fixture(async s=>{
 s.empty=true;assertEquals(await indexPage(ID,1),{next:null,indexed:0,unchanged:0,failed:0,done:true});assertEquals(s.embeds,0);
}));

Deno.test("changed sources with failed re-embedding discard stale vectors",()=>fixture(async s=>{
 s.existing=[{stock_item_id:ID,source_key:"text",source_revision:"t1"},{stock_item_id:ID,source_key:PHOTO,source_revision:"p1"}];
 s.fail=true;const result=await indexPage(null,1);
 assertEquals(result.failed,2);assertEquals(s.deleted,2);assertEquals(s.writes.length,0);
}));

Deno.test("payment required stops provider calls, preserves cursor and removes stale vectors",()=>fixture(async s=>{
 s.paymentRequired=true;
 s.existing=[{stock_item_id:ID,source_key:"text",source_revision:"t1"},{stock_item_id:ID,source_key:PHOTO,source_revision:"p1"}];
 let persisted=false;
 await assertRejects(()=>runScheduledPage(null,indexPage,async()=>{persisted=true;}),EmbeddingPaymentRequired);
 assertEquals(s.embeds,1);assertEquals(s.photo,false);assertEquals(s.deleted,2);assertEquals(s.writes.length,0);assertEquals(persisted,false);
}));

Deno.test("non-saleable page retains its cursor and removes only observed stale revisions",()=>fixture(async s=>{
 s.noSources=true;
 s.existing=[{stock_item_id:ID,source_key:"text",source_revision:"old"}];
 assertEquals(await indexPage(null,1),{next:ID,indexed:0,unchanged:0,failed:0,done:false});
 assertEquals(s.embeds,0);assertEquals(s.deleteRevisions,["eq.old"]);
}));
Deno.test("out-of-page sources fail before provider calls, writes or deletions",()=>fixture(async s=>{
 s.malformed=true;
 s.existing=[{stock_item_id:ID,source_key:"text",source_revision:"old"}];
 let persisted=false;
 await assertRejects(()=>runScheduledPage(null,indexPage,async()=>{persisted=true;}),Error,"Invalid index snapshot");
 assertEquals(s.embeds,0);assertEquals(s.writes.length,0);assertEquals(s.deleted,0);assertEquals(persisted,false);
}));
