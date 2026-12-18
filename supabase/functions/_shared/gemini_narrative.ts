import {buildReport,factsFor} from "./business_skills/index.ts";
/**
 * Gemini helpers for staff KPI narratives, CRM promo copy, stores directives.
 * Env: GEMINI_API_KEY — never log the key value.
 * Fail closed: callers treat missing key as unavailable.
 * Staff finance/ops: aggregates only (no PII). CRM promo: opt-in name/vehicle/OEM only.
 */

import { runAi } from "./ai_provider.ts";
import {cleanReportText,reportText} from "./specialist_reports.ts";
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
  const {report}=buildReport(skill,kpis);
  return {narrative:reportText(report),report,gemini_used:false,error:null};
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
    "Output plain text only (max 320 chars for SMS-friendly). Start the message with 'Nissan GTR Auto:' " +
    "so recipients immediately see the company name. Mention the customer first name/display name, " +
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
    `Nissan GTR Auto: Hi ${name} — it's been a while${vehiclePart}.` +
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
  const facts=factsFor("warehouse",kpis);
  const narrative=facts.filter(f=>["warehouse.history","warehouse.coverage","warehouse.season","warehouse.age"].includes(f.id)).map(f=>f.text).join("\n\n").slice(0,1200);
  // Only SQL-qualified quantities become suggestions; other observations are review-only.
  const k=kpis&&typeof kpis==="object"?kpis as Record<string,unknown>:{};
  const p=k.planning&&typeof k.planning==="object"?k.planning as Record<string,unknown>:{};
  const candidates=Array.isArray(p.coverage_risk)?p.coverage_risk.slice(0,8):[];
  const directives=normalizeDirectives({directives:candidates.map(r=>({action:typeof r?.review_qty==="number"&&r.review_qty>0?"restock":"watch",oem:r.oem,rationale:"Review measured stock coverage, demand and incoming orders before purchasing."}))},kpis);
  return {data:null,text:null,gemini_used:false,error:null,directives,narrative};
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
