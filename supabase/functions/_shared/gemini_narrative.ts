import {warehousePromptEvidence} from "./warehouse_evidence.ts";
/**
 * Gemini helpers for staff KPI narratives, CRM promo copy, stores directives.
 * Env: GEMINI_API_KEY — never log the key value.
 * Fail closed: callers treat missing key as unavailable.
 * Staff finance/ops: aggregates only (no PII). CRM promo: opt-in name/vehicle/OEM only.
 */

import { runAi } from "./ai_provider.ts";
import {cleanReportText,parseSpecialist,specialistPrompt,reportText} from "./specialist_reports.ts";
import type { AiTask } from "./openrouter_routing.ts";

export type GeminiNarrativeResult = {
  narrative: string | null;
  report?: Record<string,string[]> | null;
  gemini_used: boolean;
  error: string | null;
};

export type GeminiJsonResult = {
  data: unknown | null;
  text: string | null;
  gemini_used: boolean;
  error: string | null;
};

async function callGemini(prompt: string, opts?: { task?: AiTask; model?: string; temperature?: number; maxOutputTokens?: number; json?: boolean }): Promise<GeminiJsonResult> {
  const result = await runAi(prompt, opts);
  return { data: result.data, text: result.text, gemini_used: result.used, error: result.error };
}

export async function generateKpiNarrative(
  kpis: unknown,
  opts?: { model?: string; mode?: "ops" | "finance" },
): Promise<GeminiNarrativeResult> {
  const mode = opts?.mode ?? "ops";
  const skill=mode==="finance"?"finance":"operations";
  const instruction=mode==="finance"?"Explain profit and margin, expense accounts, and outstanding balances. Distinguish currencies and current receivables from the reporting period.":"Explain sales, returns, stock risks, open balances, credit holds and delivery workload. Prioritize practical actions for the operations team.";
  const result=await callGemini(specialistPrompt(skill,instruction,kpis),{task:mode==="finance"?"finance":"operations",model:opts?.model,json:true,maxOutputTokens:3072});
  const report=parseSpecialist(skill,result.data);
  return {narrative:report?reportText(report):null,report,gemini_used:result.gemini_used&&!!report,error:result.error??(report?null:"ai_report_invalid")};
}

export type PromoCopyInput = {
  display_name: string;
  vehicle_label?: string | null;
  oem_skus: string[];
};

export async function generatePromoCopy(
  input: PromoCopyInput,
  opts?: { model?: string },
): Promise<GeminiNarrativeResult> {
  const prompt =
    "You write short promotional SMS/email copy for Nissan GTR Auto (spare parts, Zimbabwe). " +
    "Output plain text only (max 320 chars for SMS-friendly). Mention the customer first name/display name, " +
    "their vehicle if provided, and list the OEM part numbers as suggestions — do not invent prices, " +
    "discounts, tax, or fiscal QR claims. No markdown.\n\n" +
    `Payload:\n${JSON.stringify(input)}`;

  const result = await callGemini(prompt, {
    task: "marketing",
    model: opts?.model,
    temperature: 0.5,
    maxOutputTokens: 256,
  });
  return {
    narrative: result.text,
    gemini_used: result.gemini_used,
    error: result.error,
  };
}

export function templatePromoCopy(input: PromoCopyInput): string {
  const name = input.display_name?.trim() || "Customer";
  const vehicle = input.vehicle_label?.trim();
  const oems = (input.oem_skus ?? []).filter(Boolean).slice(0, 5);
  const oemPart = oems.length
    ? ` Suggested OEMs: ${oems.join(", ")}.`
    : "";
  const vehiclePart = vehicle ? ` for your ${vehicle}` : "";
  return (
    `Hi ${name}, Nissan GTR Auto here — it's been a while${vehiclePart}.` +
    `${oemPart} Reply or visit nissangtrauto.co.zw when you need parts.`
  );
}

export type StoresDirective = {
  action: "restock" | "clearance_bundle" | "watch" | "other";
  oem?: string;
  suggested_qty?: number | null;
  rationale: string;
};

export async function generateStoresDirectives(
  kpis: unknown,
  opts?: { model?: string },
): Promise<
  GeminiJsonResult & { directives: StoresDirective[]; narrative: string | null }
> {
  const prompt =
    "You are an inventory planner for a Nissan spare-parts distributor (USD/ZIG). " +
    "Given demand trends, seasonal evidence, stock cover, purchase pipeline, lead times, stock age, ABC tiers and forecasts, return JSON only with shape: " +
    '{"narrative":"string max 200 words","directives":[{"action":"restock|clearance_bundle|watch|other","oem":"OEM or null","suggested_qty":number|null,"rationale":"string"}]}. ' +
    "Use short sentences and everyday English. Max 8 directives. Prioritize rising or slowing demand, impending seasonal change, coverage versus measured lead time, outstanding orders, stock age, regular versus intermittent demand, smaller frequent replenishments versus order-on-demand, and promotion review. Treat ABC as sales-value groups and reorder settings as secondary checks. Planning sales are warehouse-assigned gross physical units, movement sales are business-wide gross units. No-sale stock may be new. Insufficient history is not zero demand. Never invent seasonal forecasts, lead times or purchase quantities. Use only planning.review_qty when supported; otherwise set suggested_qty to null. Pending or overdue orders need review before buying. " +
    "Do not invent OEMs not present in the JSON. No prices, tax, or fiscal content.\n\n" +
    `KPI JSON:\n${JSON.stringify(warehousePromptEvidence(kpis))}`;

  const result = await callGemini(prompt, {
    task: "inventory",
    model: opts?.model,
    temperature: 0.2,
    maxOutputTokens: 1536,
    json: true,
  });

  const directives = normalizeDirectives(result.data, kpis);
  const narrative = result.data && typeof result.data === "object" ? cleanReportText((result.data as {narrative?:unknown}).narrative,1200) : null;

  return { ...result, gemini_used: result.gemini_used && !!narrative, error: result.error ?? (narrative ? null : "ai_report_invalid"), directives, narrative };
}

export function normalizeDirectives(data: unknown,kpis:unknown): StoresDirective[] {
  const k = kpis && typeof kpis === "object" ? kpis as Record<string,unknown> : {};
  const known = new Set<string>();
  const movement=k.movement && typeof k.movement==="object" ? k.movement as Record<string,unknown> : {};
  const planning=k.planning && typeof k.planning==="object" ? k.planning as Record<string,unknown> : {};
  for(const values of [planning.demand_growth,planning.demand_decline,planning.seasonal_watch,planning.coverage_risk,planning.purchase_pipeline,planning.aged_stock,planning.stocking_patterns,k.tier_a_fast_movers,k.tier_c_slow_movers,k.open_forecast_suggestions,movement.no_sales_stock,movement.long_coverage_stock,movement.fast_unit_movers,movement.reorder_candidates]) { if(Array.isArray(values)) for(const r of values) if(typeof r?.oem==="string")known.add(r.oem.trim().toUpperCase()); }
  if (!data || typeof data !== "object") return [];
  const raw = (data as { directives?: unknown }).directives;
  if (!Array.isArray(raw)) return [];
  const out: StoresDirective[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const actionRaw = String((item as { action?: unknown }).action ?? "other");
    const action =
      actionRaw === "restock" || actionRaw === "clearance_bundle" ||
          actionRaw === "watch"
        ? actionRaw
        : "other";
    const oemVal = (item as { oem?: unknown }).oem;
    const oem = typeof oemVal === "string" && oemVal.trim()
      ? oemVal.trim()
      : undefined;
    if(oem && !known.has(oem.toUpperCase())) continue;
    if((action==="restock"||action==="clearance_bundle")&&!oem)continue;
    const supported=Array.isArray(planning.coverage_risk)?planning.coverage_risk.find(r=>typeof r?.oem==="string"&&r.oem.toUpperCase()===oem?.toUpperCase()):null;
    const qty=Number(supported?.review_qty);
    const suggested_qty=action==="restock"&&Number.isFinite(qty)&&qty>0?qty:null;
    const rationale = cleanReportText((item as { rationale?: unknown }).rationale,500);
    if(!rationale)continue;
    // Quantities on actionable cards are calculated from source rows in the UI, not this narrative.
    out.push({ action, oem, suggested_qty, rationale });
  }
  return out;
}
