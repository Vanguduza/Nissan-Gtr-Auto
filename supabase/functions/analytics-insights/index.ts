/**
 * Staff interactive AI analytics — KPI aggregates + optional Gemini narrative.
 * AuthZ: caller JWT (admin|finance|sales via KPI RPC).
 * Fail closed for narrative when GEMINI_API_KEY missing (422 + KPIs still returned).
 * No ZIMRA / payroll tax / PII dumps.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { parseFollowup, parseFollowupAnswer, followupPrompt } from "../_shared/specialist_followup.ts";
import { runAi } from "../_shared/ai_provider.ts";
import { specialistPrompt, parseSpecialist, type Specialist } from "../_shared/specialist_reports.ts";
import { requireBearerJwt } from "../_shared/payment_edge.ts";
import {
  generateKpiNarrative,
} from "../_shared/gemini_narrative.ts";

function json(
  body: unknown,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
  });
}

function periodBounds(fromIso?: string, toIso?: string): {
  from: string;
  to: string;
} | null {
  const to = toIso ? new Date(toIso) : new Date();
  const from = fromIso
    ? new Date(fromIso)
    : new Date(to.getTime() - 24 * 60 * 60 * 1000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  if (to <= from || to.getTime() - from.getTime() > 366 * 86400000) return null;
  return { from: from.toISOString(), to: to.toISOString() };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers":
          "authorization, x-client-info, apikey, content-type",
      },
    });
  }

  try {
    if (req.method !== "POST") {
      return json({ error: "POST required" }, 405);
    }

    const authHeader = requireBearerJwt(req);
    if (!authHeader) {
      return json({ error: "Authorization Bearer JWT required" }, 401);
    }

    const body = await req.json().catch(() => ({}));
    const kpiSet = (body?.kpi_set as string | undefined) ?? "ops_sales_v1";
    const includeNarrative = body?.include_narrative !== false;
    const followup = body?.followup == null ? null : parseFollowup(body.followup);
    if(body?.followup != null && !followup) return json({error:"Enter a short business question without contact details or credentials."},400);
    const bounds = periodBounds(body?.from, body?.to);
    if (!bounds) {
      return json({ error: "valid from/to ISO timestamps required" }, 400);
    }
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } },
    );
    if (body?.skill != null) {
      const instructions: Record<string,string> = {
        business: "Assess business health, growth, profitability and operational risks.",
        marketing: "Assess customer segments, acquisition and retention opportunities. No individual targeting or personal details.",
        finance: "Assess margins, expense categories, receivables and financial performance. Separate currencies.",
        hr: "Assess staffing and recorded attendance at workforce level. Do not evaluate or recommend action against individuals.",
        sales: "Assess sales trends, order volume, revenue and product mix.",
        items: "Assess the reported top items and their sales performance. Do not infer dead stock or profit without the required data.",
        stock: "Assess stockout, low-stock, quarantine and inventory risks. Do not invent item-level forecasts.",
        procurement: "Assess the order and quotation pipeline, supplier coverage and purchasing bottlenecks.",
        logistics: "Assess delivery pipeline, completion, failures and bottlenecks. Do not invent delivery costs.",
        fleet: "Assess the active fleet and vehicle status. Do not infer usage, costs or maintenance without evidence.",
      };
      const skill = typeof body.skill === "string" ? body.skill : "";
      if (!Object.hasOwn(instructions, skill)) return json({ error: "unknown specialist" }, 400);
      const { data: evidence, error } = await supabase.rpc("get_staff_ai_skill_data", { p_skill: skill, p_from: bounds.from, p_to: bounds.to });
      if (error) return json({ error: "Specialist data access refused or unavailable." }, 403);
      const task = skill === "finance" ? "finance" : skill === "business" ? "business" : ["stock", "procurement", "items"].includes(skill) ? "inventory" : skill === "marketing" ? "marketing" : "operations";
      if (followup) {
        const ai=await runAi(followupPrompt(skill as Specialist,followup,evidence),{task,json:true,maxOutputTokens:2048});
        const answer=parseFollowupAnswer(ai.data);
        return json({answer,model:ai.model??null,error:ai.error??(answer?null:"ai_answer_invalid")});
      }
      if (!includeNarrative) return json({ evidence, narrative: null, error: null });
      const prompt = specialistPrompt(skill as Specialist,instructions[skill],evidence);
      const ai = await runAi(prompt, { task, json:true, maxOutputTokens:3072 });
      const report = parseSpecialist(skill as Specialist, ai.data);
      return json({ evidence, report, narrative: null, error: ai.error ?? (report ? null : "ai_report_invalid"), model: ai.model ?? null });
    }
    if (kpiSet !== "ops_sales_v1" && kpiSet !== "finance_performance_v1") return json({ error: "unsupported kpi_set" }, 400);

    const kpiRpc = kpiSet === "finance_performance_v1"
      ? supabase.rpc("kpi_finance_performance_v1", {
        p_from: bounds.from,
        p_to: bounds.to,
        p_top_expenses: 8,
      })
      : supabase.rpc("kpi_ops_sales_v1", {
        p_from: bounds.from,
        p_to: bounds.to,
        p_top_limit: 10,
      });

    const { data: kpis, error: kpiErr } = await kpiRpc;

    if (kpiErr) {
      const status = /role required/i.test(kpiErr.message) ? 403 : 400;
      return json({ error: kpiErr.message }, status);
    }

    if (followup) {
      const scope=kpiSet === "finance_performance_v1" ? "finance" : "operations";
      const ai=await runAi(followupPrompt(scope,followup,kpis),{task:scope === "finance" ? "finance" : "operations",json:true,maxOutputTokens:2048});
      const answer=parseFollowupAnswer(ai.data);
      return json({answer,model:ai.model??null,error:ai.error??(answer?null:"ai_answer_invalid")});
    }

    if (!includeNarrative) {
      return json({
        kpis,
        narrative: null,
        gemini_used: false,
        error: null,
      });
    }


    const narrativeResult = await generateKpiNarrative(kpis, {
      mode: kpiSet === "finance_performance_v1" ? "finance" : "ops",
    });
    if (narrativeResult.error) {
      return json(
        {
          kpis,
          narrative: null,
          gemini_used: false,
          error: narrativeResult.error,
        },
        200,
      );
    }

    return json({
      kpis,
      narrative: narrativeResult.narrative,
      report: narrativeResult.report,
      gemini_used: true,
      error: null,
    });
  } catch (e) {
    return json({ error: "analytics request failed" }, 500);
  }
});
