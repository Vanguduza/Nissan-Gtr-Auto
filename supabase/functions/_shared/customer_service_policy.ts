import type { CustomerServicePlan, SupportChannel } from "./customer_service_skills.ts";

export type QuotaPolicy = "anonymous_bounded" | "daily_user_quota" | "opt_in_zero_cost";

export type ChannelPolicyRule = {
  readonly requiresConfirmedAccount: boolean;
  readonly requiresExplicitAiConsent: boolean;
  readonly allowsPrivateAccountReads: boolean;
  readonly allowsExternalModelInvocation: boolean;
  readonly allowsMediaAi: boolean;
  readonly allowsCommercialMutation: false;
  readonly maxInputChars: number;
  readonly quotaPolicy: QuotaPolicy;
  readonly zeroCostOpenRouterOnly: true;
};

/** Central per-channel routing, consent, privacy, quota, and zero-cost policy.
 * No channel may mutate commercial or accounting records via the assistant.
 */
export const CHANNEL_POLICY: Record<SupportChannel, ChannelPolicyRule> = {
  public_suggest: {
    requiresConfirmedAccount: false,
    requiresExplicitAiConsent: false,
    allowsPrivateAccountReads: false,
    allowsExternalModelInvocation: false,
    allowsMediaAi: false,
    allowsCommercialMutation: false,
    maxInputChars: 120,
    quotaPolicy: "anonymous_bounded",
    zeroCostOpenRouterOnly: true,
  },
  website_assistant: {
    requiresConfirmedAccount: true,
    requiresExplicitAiConsent: true,
    allowsPrivateAccountReads: true,
    allowsExternalModelInvocation: true,
    allowsMediaAi: true,
    allowsCommercialMutation: false,
    maxInputChars: 500,
    quotaPolicy: "daily_user_quota",
    zeroCostOpenRouterOnly: true,
  },
  whatsapp: {
    requiresConfirmedAccount: false,
    requiresExplicitAiConsent: false,
    allowsPrivateAccountReads: false,
    allowsExternalModelInvocation: false,
    allowsMediaAi: false,
    allowsCommercialMutation: false,
    maxInputChars: 4096,
    quotaPolicy: "opt_in_zero_cost",
    zeroCostOpenRouterOnly: true,
  },
};

export type ChannelPolicyInput = {
  confirmedAccount: boolean;
  consent: boolean;
  hasMedia: boolean;
  inputLength: number;
};

export type ChannelPolicyDecision =
  | {
      allowed: true;
      routeToStaff: boolean;
      requiresQuotaReservation: boolean;
      usesExternalModel: boolean;
      zeroCostOpenRouterOnly: true;
      quotaPolicy: QuotaPolicy;
    }
  | {
      allowed: false;
      status: number;
      reason: string;
      routeToStaff: boolean;
      requiresQuotaReservation: false;
      usesExternalModel: false;
      zeroCostOpenRouterOnly: true;
      quotaPolicy: QuotaPolicy;
    };

const OWNED_READ_SKILLS = new Set<CustomerServicePlan["skill"]>([
  "owned_case",
  "owned_delivery",
  "owned_order",
  "owned_payment",
]);

function deny(
  rule: ChannelPolicyRule,
  status: number,
  reason: string,
  routeToStaff: boolean,
): ChannelPolicyDecision {
  return {
    allowed: false,
    status,
    reason,
    routeToStaff,
    requiresQuotaReservation: false,
    usesExternalModel: false,
    zeroCostOpenRouterOnly: rule.zeroCostOpenRouterOnly,
    quotaPolicy: rule.quotaPolicy,
  };
}

export function evaluateChannelPolicy(
  channel: SupportChannel,
  plan: CustomerServicePlan,
  input: ChannelPolicyInput,
): ChannelPolicyDecision {
  const rule = CHANNEL_POLICY[channel];
  if (!Number.isInteger(input.inputLength) || input.inputLength < 0 || input.inputLength > rule.maxInputChars) {
    return deny(rule, 400, "Input length violates channel policy", false);
  }
  if (rule.requiresConfirmedAccount && !input.confirmedAccount) {
    return deny(rule, 401, "Confirmed customer account required", false);
  }
  if (rule.requiresExplicitAiConsent && input.consent !== true) {
    return deny(rule, 400, "Explicit AI processing consent required", false);
  }
  if (OWNED_READ_SKILLS.has(plan.skill) && !rule.allowsPrivateAccountReads) {
    return deny(rule, 403, "Channel is not authorized for private account reads", true);
  }
  if (plan.skill === "model_discovery") {
    if (!rule.allowsExternalModelInvocation) {
      return deny(rule, 403, "Channel is not authorized for external model discovery", true);
    }
    if (input.hasMedia && !rule.allowsMediaAi) {
      return deny(rule, 403, "Channel is not authorized for media model inspection", true);
    }
    return {
      allowed: true,
      routeToStaff: false,
      requiresQuotaReservation: true,
      usesExternalModel: true,
      zeroCostOpenRouterOnly: rule.zeroCostOpenRouterOnly,
      quotaPolicy: rule.quotaPolicy,
    };
  }
  return {
    allowed: true,
    routeToStaff: plan.skill === "review" || plan.skill === "account_route",
    requiresQuotaReservation: false,
    usesExternalModel: false,
    zeroCostOpenRouterOnly: rule.zeroCostOpenRouterOnly,
    quotaPolicy: rule.quotaPolicy,
  };
}
