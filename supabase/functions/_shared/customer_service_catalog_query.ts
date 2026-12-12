import { containsPrivateSupportInput } from "./customer_service_private_input.ts";
import {
  type CustomerSupportLanguage,
  localCatalogueQuestion,
} from "./customer_service_language.ts";

/**
 * Extracts catalogue terms from a bounded product request. The caller may use
 * the result only with public catalogue tools. Unrecognised requests go to review.
 */
export function interpretCustomerCatalogueQuery(input: string):
  | { kind: "catalogue"; query: string; language?: CustomerSupportLanguage }
  | { kind: "review_required" }
  | { kind: "other" } {
  if (
    input.length > 4096 || /[\r\n]/.test(input) ||
    containsPrivateSupportInput(input)
  ) {
    return { kind: "review_required" };
  }

  const text = input.trim();
  const request = text.match(
    /^(?:find\s+|(?:please\s+)?(?:can\s+(?:you|i)\s+(?:find|see|get)\s+|do\s+you\s+(?:have|stock|sell)\s+|(?:i(?:'m| am)\s+looking\s+for|i\s+need)\s+))(.+?)\??$/iu,
  );
  const local = request ? null : localCatalogueQuestion(text);
  const terms = request?.[1] ?? local?.query;
  if (!terms) return { kind: "other" };

  const trimmed = terms.trim();
  const localTerms = local?.language === "nd"
    ? trimmed.replace(/^i-/i, "")
    : trimmed;
  const query = local
    ? localTerms.replace(/\b(?:ye|ya|le)(Nissan|Toyota|Honda|Mazda)\b/giu, "$1")
    : trimmed.replace(/^(?:a|an|some)\s+/iu, "");
  if (
    local && (
      !/\b(?:filter|pads?|bearing|shock|alternator|belt|gasket|pump|sensor|battery|clutch|plug|tyre|sefa|mabhureki|vhiri|isihlungi|ibhande|isondo)\b/iu
        .test(query) &&
      !/^[A-Z0-9]{4,12}-[A-Z0-9]{2,12}$/iu.test(query)
    )
  ) return { kind: "review_required" };
  if (
    query.length < 2 || query.length > 120 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} .,'()\-]*$/u.test(query) ||
    /\b(?:my|order|payment|invoice|refund|password|receipt|tracking|warranty|delivery|account|address|vin|chassis number)\b/iu
      .test(query) ||
    (local &&
      /\b(?:nhamba|mari|kubhadhara|odha|isikweletu|ukubhadala|inombolo)\b/iu
        .test(query))
  ) return { kind: "review_required" };

  return {
    kind: "catalogue",
    query,
    ...(local ? { language: local.language } : {}),
  };
}
