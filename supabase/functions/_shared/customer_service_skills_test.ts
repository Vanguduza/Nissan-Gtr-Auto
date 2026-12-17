import { assertEquals } from "jsr:@std/assert@1";
import { CUSTOMER_SERVICE_SKILLS, selectCustomerServiceSkill } from "./customer_service_skills.ts";

Deno.test("same account intent grants only the channel's implemented read authority", () => {
  const query = "Track my order 00000000-0000-4000-8000-000000000101";
  const web = selectCustomerServiceSkill("website_assistant", query);
  const wa = selectCustomerServiceSkill("whatsapp", query);
  assertEquals(web.skill, "owned_order");
  assertEquals(wa.skill, "account_route");
  assertEquals(selectCustomerServiceSkill("public_suggest", query).skill, "review");
  assertEquals(CUSTOMER_SERVICE_SKILLS[web.skill].authority, "customer_jwt_read");
  assertEquals(CUSTOMER_SERVICE_SKILLS[wa.skill].authority, "route_only");
  assertEquals(selectCustomerServiceSkill("website_assistant", "Check my payment").skill, "owned_payment");
  assertEquals(selectCustomerServiceSkill("whatsapp", "Check my payment").skill, "account_route");
});

Deno.test("public retrieval and consented discovery retain distinct channel capabilities", () => {
  const q = "Do you stock an oil filter?";
  const expected = { skill: "public_catalogue", strategy: "exact_terms", query: "oil filter", language: "en" } as const;
  assertEquals(selectCustomerServiceSkill("public_suggest", q), expected);
  assertEquals(selectCustomerServiceSkill("whatsapp", q), expected);
  assertEquals(selectCustomerServiceSkill("website_assistant", q).skill, "model_discovery");
  assertEquals(selectCustomerServiceSkill("website_assistant", "", true).skill, "model_discovery");
  assertEquals(selectCustomerServiceSkill("whatsapp", q, true).skill, "review");
  assertEquals(selectCustomerServiceSkill("whatsapp", "Mhoro"), { skill: "help", language: "sn" });
  assertEquals(selectCustomerServiceSkill("whatsapp", "Send me the product link again").skill, "catalogue_followup");
  assertEquals(selectCustomerServiceSkill("website_assistant", "Send me the product link again").skill, "review");
});

Deno.test("unknown account references, ambiguous intents and private input do not reach public or AI skills", () => {
  for (const query of [
    "Track my order and confirm my payment",
    "00000000-0000-4000-8000-000000000101",
    "0771234567",
    "Find brake pads for my account",
    "refund status",
    "supplier cost",
    "oil filter\nprivate note",
    "bank account details",
    "Find oil filter for jane@example.test",
  ]) {
    for (const channel of ["public_suggest", "website_assistant", "whatsapp"] as const) {
      assertEquals(selectCustomerServiceSkill(channel, query).skill, "review", channel + " " + query);
    }
  }
  assertEquals(selectCustomerServiceSkill("public_suggest", "15208-65F0E").skill, "public_catalogue");
  assertEquals(selectCustomerServiceSkill("website_assistant", "15208-65F0E").skill, "model_discovery");
});

Deno.test("case and delivery specialist reads remain website-only",()=>{
 for(const [query,skill] of [
  ["Return status 00000000-0000-4000-8000-000000000101","owned_case"],
  ["Warranty claim status 00000000-0000-4000-8000-000000000101","owned_case"],
  ["Track my delivery 00000000-0000-4000-8000-000000000101","owned_delivery"],
  ["Submit a warranty claim","account_route"],
 ] as const){
  assertEquals(selectCustomerServiceSkill("website_assistant",query).skill,skill);
  assertEquals(selectCustomerServiceSkill("whatsapp",query).skill,"account_route");
  assertEquals(selectCustomerServiceSkill("public_suggest",query).skill,"review");
 }
 assertEquals(selectCustomerServiceSkill("website_assistant","Return status and check my payment").skill,"review");
});
