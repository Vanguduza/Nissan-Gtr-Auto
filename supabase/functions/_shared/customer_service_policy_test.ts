import { assertEquals } from "jsr:@std/assert@1";
import { CHANNEL_POLICY, evaluateChannelPolicy } from "./customer_service_policy.ts";
import { selectCustomerServiceSkill } from "./customer_service_skills.ts";

Deno.test("channel policy enforces closed mutation and zero-cost invariants", () => {
  for (const channel of ["public_suggest", "website_assistant", "whatsapp"] as const) {
    assertEquals(CHANNEL_POLICY[channel].allowsCommercialMutation, false);
    assertEquals(CHANNEL_POLICY[channel].zeroCostOpenRouterOnly, true);
  }
});

Deno.test("public_suggest forbids private reads, external models, and oversized input", () => {
  const suggestPlan = selectCustomerServiceSkill("public_suggest", "oil filter");
  const ok = evaluateChannelPolicy("public_suggest", suggestPlan, {
    confirmedAccount: false,
    consent: false,
    hasMedia: false,
    inputLength: 10,
  });
  assertEquals(ok, {
    allowed: true,
    routeToStaff: false,
    requiresQuotaReservation: false,
    usesExternalModel: false,
    zeroCostOpenRouterOnly: true,
    quotaPolicy: "anonymous_bounded",
  });

  const oversized = evaluateChannelPolicy("public_suggest", suggestPlan, {
    confirmedAccount: false,
    consent: false,
    hasMedia: false,
    inputLength: 121,
  });
  assertEquals(oversized.allowed, false);
  if (!oversized.allowed) assertEquals(oversized.status, 400);

  const ownedOrderPlan = selectCustomerServiceSkill("website_assistant", "track my order 00000000-0000-4000-8000-000000000101");
  assertEquals(ownedOrderPlan.skill, "owned_order");
  const privateAttempt = evaluateChannelPolicy(
    "public_suggest",
    ownedOrderPlan,
    { confirmedAccount: true, consent: true, hasMedia: false, inputLength: 20 },
  );
  assertEquals(privateAttempt.allowed, false);
  if (!privateAttempt.allowed) {
    assertEquals(privateAttempt.status, 403);
    assertEquals(privateAttempt.routeToStaff, true);
  }

  const modelAttempt = evaluateChannelPolicy(
    "public_suggest",
    { skill: "model_discovery" },
    { confirmedAccount: true, consent: true, hasMedia: false, inputLength: 20 },
  );
  assertEquals(modelAttempt.allowed, false);
  if (!modelAttempt.allowed) assertEquals(modelAttempt.status, 403);
});

Deno.test("whatsapp routes private lookups and media safely without model discovery", () => {
  const blockedModel = evaluateChannelPolicy(
    "whatsapp",
    { skill: "model_discovery" },
    { confirmedAccount: false, consent: true, hasMedia: true, inputLength: 30 },
  );
  assertEquals(blockedModel.allowed, false);
  if (!blockedModel.allowed) {
    assertEquals(blockedModel.status, 403);
    assertEquals(blockedModel.routeToStaff, true);
  }

  const ownedPaymentPlan = selectCustomerServiceSkill("website_assistant", "check my payment 00000000-0000-4000-8000-000000000101");
  assertEquals(ownedPaymentPlan.skill, "owned_payment");
  const blockedOwned = evaluateChannelPolicy(
    "whatsapp",
    ownedPaymentPlan,
    { confirmedAccount: false, consent: true, hasMedia: false, inputLength: 30 },
  );
  assertEquals(blockedOwned.allowed, false);
  if (!blockedOwned.allowed) {
    assertEquals(blockedOwned.status, 403);
    assertEquals(blockedOwned.routeToStaff, true);
  }

  const catalogue = evaluateChannelPolicy(
    "whatsapp",
    selectCustomerServiceSkill("whatsapp", "do you have oil filter"),
    { confirmedAccount: false, consent: false, hasMedia: false, inputLength: 21 },
  );
  assertEquals(catalogue, {
    allowed: true,
    routeToStaff: false,
    requiresQuotaReservation: false,
    usesExternalModel: false,
    zeroCostOpenRouterOnly: true,
    quotaPolicy: "opt_in_zero_cost",
  });
});

Deno.test("website_assistant gates model discovery on account, consent, and daily quota", () => {
  const unconfirmed = evaluateChannelPolicy(
    "website_assistant",
    { skill: "model_discovery" },
    { confirmedAccount: false, consent: true, hasMedia: false, inputLength: 10 },
  );
  assertEquals(unconfirmed.allowed, false);
  if (!unconfirmed.allowed) assertEquals(unconfirmed.status, 401);

  const noConsent = evaluateChannelPolicy(
    "website_assistant",
    { skill: "model_discovery" },
    { confirmedAccount: true, consent: false, hasMedia: true, inputLength: 10 },
  );
  assertEquals(noConsent.allowed, false);
  if (!noConsent.allowed) assertEquals(noConsent.status, 400);

  const discovery = evaluateChannelPolicy(
    "website_assistant",
    { skill: "model_discovery" },
    { confirmedAccount: true, consent: true, hasMedia: true, inputLength: 10 },
  );
  assertEquals(discovery, {
    allowed: true,
    routeToStaff: false,
    requiresQuotaReservation: true,
    usesExternalModel: true,
    zeroCostOpenRouterOnly: true,
    quotaPolicy: "daily_user_quota",
  });

  const ownedCasePlan = selectCustomerServiceSkill("website_assistant", "Return status 00000000-0000-4000-8000-000000000101");
  assertEquals(ownedCasePlan.skill, "owned_case");
  const ownedCase = evaluateChannelPolicy(
    "website_assistant",
    ownedCasePlan,
    { confirmedAccount: true, consent: true, hasMedia: false, inputLength: 25 },
  );
  assertEquals(ownedCase, {
    allowed: true,
    routeToStaff: false,
    requiresQuotaReservation: false,
    usesExternalModel: false,
    zeroCostOpenRouterOnly: true,
    quotaPolicy: "daily_user_quota",
  });
});
