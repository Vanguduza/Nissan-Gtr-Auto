/** Task policy is selected by trusted server call sites, never by prompt instructions. */
export type AiTask = "finance" | "business" | "operations" | "inventory" | "marketing" | "search" | "vision";
export type FreeRouteOptions = { task?: AiTask; json?: boolean; image?: { mimeType: "image/jpeg"; base64: string }; maxOutputTokens?: number; temperature?: number };
export type RoutedResult = { text: string | null; data: unknown | null; error: string | null; used: boolean; model?: string };
const ULTRA = "nvidia/nemotron-3-ultra-550b-a55b:free";
const LIGHT = "nvidia/nemotron-3.5-lightning:free";
const FLINT = "recursive/flint-v1.1:free";
const LIQUID = "liquid/lfm-3-1.7b:free";
const VL = "nvidia/nemotron-3.5-super-vl:free";
const MUSE = "meta/muse-ember-1.1:free";
const GEMMA = "google/gemma-4-31b-it:free";
const GEMMA_SMALL = "google/gemma-4-26b-a4b-it:free";
const PREFERENCES: Record<AiTask, readonly string[]> = {
  finance: [ULTRA, FLINT, LIGHT], business: [ULTRA, LIGHT, FLINT],
  operations: [LIGHT, FLINT, ULTRA], inventory: [FLINT, GEMMA_SMALL, GEMMA, LIQUID],
  marketing: [LIQUID, FLINT, LIGHT], search: [FLINT, GEMMA_SMALL, GEMMA, LIQUID], vision: [VL, MUSE, GEMMA],
};
type Model = { id: string; context_length: number; architecture?: { input_modalities?: string[]; output_modalities?: string[] }; supported_parameters?: string[]; pricing?: Record<string, unknown> };
function zero(x: unknown): boolean { return (typeof x === "number" || (typeof x === "string" && x.trim() !== "")) && Number(x) === 0; }
export function selectFreeModels(catalogue: Model[], options: FreeRouteOptions, promptLength: number): string[] {
  const task = options.image ? "vision" : options.task ?? "operations";
  const prefs = PREFERENCES[task];
  const required = ["max_tokens", ...(options.json ? ["response_format"] : [])];
  const candidates = catalogue.filter(m => {
    const input = m.architecture?.input_modalities ?? [], output = m.architecture?.output_modalities ?? [];
    const params = m.supported_parameters ?? [];
    return typeof m.id === "string" && /^[a-zA-Z0-9_.~-]+\/[a-zA-Z0-9_.~-]+:free$/.test(m.id) &&
      !!m.pricing && zero(m.pricing.prompt) && zero(m.pricing.completion) && Object.values(m.pricing).every(zero) &&
      input.includes("text") && output.includes("text") && (task === "vision" ? input.includes("image") : task === "inventory" || task === "search" ? true : !input.includes("image")) &&
      required.every(p => params.includes(p)) && Number.isFinite(m.context_length) &&
      m.context_length >= Math.max(8192, promptLength + (options.maxOutputTokens ?? 1536) + (options.image ? 4096 : 0)) &&
      (task !== "finance" && task !== "business" || params.includes("reasoning") || params.includes("reasoning_effort"));
  });
  const rank = (id: string) => { const i = prefs.indexOf(id); return i < 0 ? prefs.length : i; };
  return [...new Set(candidates.sort((a,b) => rank(a.id)-rank(b.id) || b.context_length-a.context_length || a.id.localeCompare(b.id)).map(m=>m.id))].slice(0,2);
}
let cache: { expires: number; models: Model[] } | undefined;
async function catalogue(): Promise<Model[]> {
  if (cache && Date.now() < cache.expires) return cache.models;
  const r = await fetch("https://openrouter.ai/api/v1/models", {signal: AbortSignal.timeout(6000), redirect:"error"});
  if (!r.ok) throw new Error("catalogue_unavailable");
  const raw = await r.json(); if (!Array.isArray(raw.data)) throw new Error("catalogue_invalid");
  const models = raw.data.filter((m: unknown) => m && typeof m === "object") as Model[];
  cache = {expires:Date.now()+300000, models}; return models;
}
export async function runFreeOpenRouter(key: string, prompt: string, options: FreeRouteOptions = {}): Promise<RoutedResult> {
  const fail = (error: string): RoutedResult => ({text:null,data:null,error,used:false});
  let choices: string[]; let available: Model[];
  const task=options.image?"vision":options.task??"operations";
  const outputBudget=Math.max(options.maxOutputTokens??1536,options.json?2048:1536);
  try { available=await catalogue(); choices = selectFreeModels(available,{...options,maxOutputTokens:outputBudget},prompt.length); } catch { return fail("ai_model_catalogue_unavailable"); }
  if (!choices.length) return fail("ai_no_eligible_free_model");
  const deadline = Date.now()+60000;
  let last = "ai_free_model_unavailable";
  for (const model of choices) {
    const remaining = deadline-Date.now(); if (remaining < 1000) break;
    try {
      const body = {model, messages:[{role:"user",content:options.image?[{type:"text",text:prompt},{type:"image_url",image_url:{url:"data:image/jpeg;base64,"+options.image.base64}}]:prompt}],
        max_tokens:outputBudget, ...(available.find(m=>m.id===model)?.supported_parameters?.includes("reasoning")?{reasoning:{effort:task==="finance"||task==="business"?"medium":"low",exclude:true}}:{}), ...(options.json?{response_format:{type:"json_object"}}:{}),
        provider:{require_parameters:true,data_collection:"deny",max_price:{prompt:0,completion:0,image:0,request:0}}};
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key,"HTTP-Referer":"https://www.nissangtrauto.co.zw","X-Title":"Nissan GTR Auto"},body:JSON.stringify(body),signal:AbortSignal.timeout(Math.min(35000,remaining)),redirect:"error"});
      if (!r.ok) {
        last="ai_provider_http_"+r.status;
        const message=String((await r.json().catch(()=>null))?.error?.message??"").toLowerCase();
        if(r.status===404&&/data.policy|privacy|data collection|data retention|training|logging/.test(message))last="ai_provider_privacy_unavailable";
        else if(r.status===404&&/no endpoints|no provider/.test(message))last="ai_provider_no_eligible_endpoint";
        console.warn(JSON.stringify({event:"openrouter_attempt",task,model,status:r.status,error:last}));
        if ([401,402,403].includes(r.status)) return fail(last); continue;
      }
      const raw=await r.json(); const content=raw?.choices?.[0]?.message?.content;
      if (raw?.choices?.[0]?.finish_reason==="length" || typeof content!=="string"||!content.trim()) {last=raw?.choices?.[0]?.finish_reason==="length"?"ai_output_truncated":"ai_empty_response";console.warn(JSON.stringify({event:"openrouter_attempt",task,model,status:200,error:last}));continue;}
      // Do not return output if the provider reports an unexpected charge.
      if (raw?.usage?.cost != null && !zero(raw.usage.cost)) return fail("ai_unexpected_cost");
      let data: unknown = null;
      if(options.json) {try {const trimmed=content.trim();const fenced=trimmed.match(/^```(?:json)?\s*([\s\S]+?)\s*```$/i);data=JSON.parse(fenced?fenced[1]:trimmed);if(!data||typeof data!=="object"||Array.isArray(data))throw new Error("expected object");} catch {last="ai_invalid_json";console.warn(JSON.stringify({event:"openrouter_attempt",task,model,status:200,error:last}));continue;}}
      console.info(JSON.stringify({event:"openrouter_attempt",task,model,status:200,result:"success"}));
      return {text:content.trim(),data,error:null,used:true,model};
    } catch {last="ai_request_failed";console.warn(JSON.stringify({event:"openrouter_attempt",task,model,error:last}));}
  }
  return fail(last);
}
