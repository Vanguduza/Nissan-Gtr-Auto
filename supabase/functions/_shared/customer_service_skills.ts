import { findCustomerAccountSupportRoute } from "./customer_service_account_routes.ts";
import { interpretCustomerCatalogueQuery } from "./customer_service_catalog_query.ts";
import { containsPrivateSupportInput } from "./customer_service_private_input.ts";
import {
  customerGreetingLanguage,
  localCatalogueQuestion,
  type CustomerSupportLanguage,
} from "./customer_service_language.ts";

export type SupportChannel = "public_suggest" | "website_assistant" | "whatsapp";
type AccountRoute = Exclude<ReturnType<typeof findCustomerAccountSupportRoute>, null | "review">;

// Versioned, closed set of read/routing skills. No skill grants authority to
// mutate commerce records, dispatch a message, or bypass the channel's auth.
// The registry describes actual implemented permissions, not future abilities.
export const CUSTOMER_SERVICE_SKILLS = {
  help: { revision: 1, evidence: "fixed_copy", authority: "none" },
  public_catalogue: { revision: 1, evidence: "public_retail_projection", authority: "public_read" },
  catalogue_followup: { revision: 1, evidence: "verified_contact_latest_public_product", authority: "bound_context_read" },
  account_route: { revision: 1, evidence: "fixed_account_destination", authority: "route_only" },
  owned_order: { revision: 1, evidence: "customer_order_rpc", authority: "customer_jwt_read" },
  owned_delivery: { revision: 1, evidence: "customer_order_rpc", authority: "customer_jwt_read" },
  owned_case: { revision: 1, evidence: "customer_case_status_rpc", authority: "customer_jwt_read" },
  owned_payment: { revision: 1, evidence: "customer_order_rpc", authority: "customer_jwt_read" },
  model_discovery: { revision: 1, evidence: "live_public_candidate_projection", authority: "consented_quota_read" },
  review: { revision: 1, evidence: "staff_review", authority: "none" },
} as const;

export type CustomerServicePlan =
  | { skill: "help" | "review"; language: CustomerSupportLanguage }
  | { skill: "public_catalogue"; query: string; language: CustomerSupportLanguage; strategy: "exact_terms" | "free_text" }
  | { skill: "catalogue_followup" | "model_discovery" }
  | { skill: "account_route" | "owned_order" | "owned_payment" | "owned_case" | "owned_delivery"; route: AccountRoute };

const followUp = /^(?:please )?(?:send|resend|share) (?:me )?the (?:product|part) link(?: again)?[.!?]?$/i;

/** Pure selection before quota, model or public data access.
 * A linked WhatsApp contact still has no private financial tool authority.
 * Model discovery is a website-only fallback, not a general conversation agent.
 */
export function selectCustomerServiceSkill(
  channel: SupportChannel,
  input: string,
  attachment = false,
): CustomerServicePlan {
  const text = input.trim();
  const language = localCatalogueQuestion(text)?.language ?? "en";
  const review = { skill: "review", language } as const;
  if (input.length > 4096 || /[\r\n]/u.test(input)) return review;
  if (channel === "whatsapp" && attachment) return review;
  const route = findCustomerAccountSupportRoute(text);
  if (route === "review") return review;
  if (route) {
    if (channel === "public_suggest") return review;
    if (channel === "website_assistant") {
      if (route.intent === "return_status" || route.intent === "warranty_status") return { skill: "owned_case", route };
      if (route.intent === "delivery_status") return { skill: "owned_delivery", route };
      if (route.intent === "order_status") return { skill: "owned_order", route };
      if (route.intent === "payment_or_receipt") return { skill: "owned_payment", route };
    }
    return { skill: "account_route", route };
  }
  if (containsPrivateSupportInput(text)) return review;
  const greeting = customerGreetingLanguage(text);
  if (channel === "whatsapp" && greeting) return { skill: "help", language: greeting };
  if (followUp.test(text)) return channel === "whatsapp" ? { skill: "catalogue_followup" } : review;
  const catalogue = interpretCustomerCatalogueQuery(text);
  if (catalogue.kind === "review_required") return review;
  if (channel === "website_assistant") return { skill: "model_discovery" };
  if (catalogue.kind === "catalogue") {
    return { skill: "public_catalogue", query: catalogue.query, language: catalogue.language ?? "en", strategy: "exact_terms" };
  }
  if (channel === "public_suggest" && text) {
    return { skill: "public_catalogue", query: text, language, strategy: "free_text" };
  }
  return review;
}
