/**
 * Staff interactive AI analytics — KPI aggregates + optional Gemini narrative.
 * AuthZ: caller JWT (admin|finance|sales via KPI RPC).
 * Fail closed for narrative when GEMINI_API_KEY missing (422 + KPIs still returned).
 * No ZIMRA / payroll tax / PII dumps.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { parseFollowup } from "../_shared/specialist_followup.ts";
import type { BiContext } from "../_shared/business_intelligence.ts";
import { answerQuestion, buildReport, modules, type Scope } from "../_shared/business_skills/index.ts";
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
    const biContext=(scope:string):BiContext=>({catalog:async()=>{const r=await supabase.rpc("get_staff_bi_catalog",{p_scope:scope,p_from:bounds.from,p_to:bounds.to});if(r.error)throw new Error("BI catalogue unavailable");return r.data;},query:async(query,period)=>{const r=await supabase.rpc("query_staff_bi",{p_scope:scope,p_from:period.from,p_to:period.to,p_query:query});if(r.error)throw new Error("BI query unavailable");return r.data;},compare:async(plan)=>{const r=await supabase.rpc("compare_staff_bi",{p_scope:scope,p_from:plan.period.from,p_to:plan.period.to,p_left:plan.left,p_right:plan.right,p_left_metric:plan.left_metric,p_right_metric:plan.right_metric,p_operation:plan.operation});if(r.error)throw new Error("BI comparison unavailable");return r.data;}});
    if (body?.skill != null) {
      const skill = typeof body.skill === "string" ? body.skill : "";
      if (!Object.hasOwn(modules,skill)||skill==="warehouse"||skill==="operations") return json({error:"unknown specialist"},400);
      const scope=skill as Exclude<Scope,"warehouse"|"operations">;
      const { data: evidence, error } = await supabase.rpc("get_staff_ai_skill_analysis_data", { p_skill: skill, p_from: bounds.from, p_to: bounds.to });
      if (error) return json({ error: "Specialist data access refused or unavailable." }, 403);
      const task = skill === "finance" ? "finance" : skill === "business" ? "business" : ["stock", "procurement", "items"].includes(skill) ? "inventory" : skill === "marketing" ? "marketing" : "operations";
      if (followup) {
        return json(await answerQuestion(scope,evidence?.data,followup,bounds,task,async(oem)=>{const r=await supabase.rpc("get_staff_ai_part_evidence",{p_skill:scope,p_from:bounds.from,p_to:bounds.to,p_oem:oem});if(r.error)throw new Error("Part evidence unavailable");return r.data;},biContext(scope)));
      }
      if (!includeNarrative) return json({ evidence, narrative:null,error:null });
      return json({evidence,...buildReport(scope,evidence?.data),narrative:null,error:null,model:null});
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
      return json(await answerQuestion(scope,kpis,followup,bounds,scope,async()=>null,biContext(scope)));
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
      gemini_used: narrativeResult.gemini_used,
      error: null,
    });
  } catch (e) {
    return json({ error: "analytics request failed" }, 500);
  }
});
