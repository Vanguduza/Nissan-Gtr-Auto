import { runFreeOpenRouter, type AiTask } from "./openrouter_routing.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

export type AiConfiguration = { provider: "gemini" | "openai" | "openrouter"; model: string; api_key: string };
export type AiResult = { text: string | null; data: unknown | null; error: string | null; used: boolean; model?: string };

/** Never return credentials to the requesting browser or put them in a URL or a log. */
export async function loadAiConfiguration(): Promise<AiConfiguration | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (url && key) {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.rpc("get_ai_runtime_configuration");
    if (error) {
      // Before the settings migration, legacy Gemini environment configuration remains supported.
      if (error.code !== "PGRST202" && error.code !== "42883") throw new Error("ai_configuration_unavailable");
    } else if (data) {
      const c = data as AiConfiguration;
      if (!["gemini", "openai", "openrouter"].includes(c.provider) || !c.api_key || !c.model) throw new Error("ai_configuration_invalid");
      return c;
    }
  }
  const legacy = Deno.env.get("GEMINI_API_KEY")?.trim();
  return legacy ? { provider: "gemini", model: Deno.env.get("GEMINI_MODEL")?.trim() || "gemini-2.0-flash", api_key: legacy } : null;
}
export async function runAi(prompt: string, options: { task?: AiTask; json?: boolean; temperature?: number; maxOutputTokens?: number; model?: string; image?: { mimeType: "image/jpeg"; base64: string } } = {}): Promise<AiResult> {
  const fail = (error: string): AiResult => ({ text: null, data: null, error, used: false });
  try {
    const config = await loadAiConfiguration();
    if (!config) return fail("gemini_unavailable");
    if (config.provider === "openrouter") return await runFreeOpenRouter(config.api_key, prompt, options);
    // An explicitly saved provider/model is authoritative, not a legacy model override.
    const model = config.model;
    const gemini = config.provider === "gemini";
    const endpoint = gemini ? "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent" :
      "https://api.openai.com/v1/chat/completions";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (gemini) headers["x-goog-api-key"] = config.api_key;
    else headers.Authorization = "Bearer " + config.api_key;
    const body = gemini ? {
      contents: [{ role: "user", parts: [{ text: prompt }, ...(options.image ? [{ inlineData: { mimeType: options.image.mimeType, data: options.image.base64 } }] : [])] }],
      generationConfig: { temperature: options.temperature ?? 0.3, maxOutputTokens: options.maxOutputTokens ?? 1536, ...(options.json ? { responseMimeType: "application/json" } : {}) },
    } : {
      model, messages: [{ role: "user", content: options.image ? [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + options.image.base64 } }] : prompt }],
      max_tokens: options.maxOutputTokens ?? 1536,
      ...(options.json ? { response_format: { type: "json_object" } } : {}),
    };
    const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000), redirect: "error" });
    if (!response.ok) return fail("ai_provider_http_" + response.status);
    const raw = await response.json();
    const text = gemini ? raw?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") : raw?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) return fail("ai_empty_response");
    if (options.json) {
      try { return { text, data: JSON.parse(text), error: null, used: true }; }
      catch { return fail("ai_invalid_json"); }
    }
    return { text: text.trim(), data: null, error: null, used: true };
  } catch { return fail("ai_request_failed"); }
}
