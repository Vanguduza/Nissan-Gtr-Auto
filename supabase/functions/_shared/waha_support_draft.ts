import { customerSupportCopy } from "./customer_service_language.ts";
import { selectCustomerServiceSkill } from "./customer_service_skills.ts";
import { brandWhatsAppText } from "./message_branding.ts";
import { withinDeadline } from "./waha_deadline.ts";
import type { WahaEvent } from "./waha_event.ts";

export type PublicProductSearch = (
  query: string,
  limit: number,
  signal: AbortSignal,
) => Promise<unknown>;
export type PublicProductFollowUp = (signal: AbortSignal) => Promise<unknown>;

export type SupportDraft = Readonly<
  {
    kind: "help" | "catalog" | "handoff";
    sourceKey: string;
    text: string;
    productIds: readonly string[];
    catalogueOutcome?: "no_public_match" | "lookup_unavailable";
  }
>;
const origin = "https://www.nissangtrauto.co.zw";
/** Only prepares a draft from an authenticated, durably stored inbound event.
 * The caller must revalidate account binding and human/automation ownership.
 * No messaging, identity inference, customer-account lookup or network defaults.
 */
export async function prepareWahaSupportDraft(
  event: WahaEvent,
  search: PublicProductSearch,
  followUp?: PublicProductFollowUp,
): Promise<SupportDraft | null> {
  if (
    event.kind !== "inbound" || !event.text || event.text.length > 4096 ||
    !/^\d{1,20}@(c\.us|lid)$/.test(event.sender)
  ) return null;
  const result = (
    kind: SupportDraft["kind"],
    text: string,
    productIds: readonly string[] = [],
    catalogueOutcome?: SupportDraft["catalogueOutcome"],
  ): SupportDraft => ({
    kind,
    sourceKey: event.key,
    productIds,
    ...(catalogueOutcome ? { catalogueOutcome } : {}),
    text: brandWhatsAppText(text),
  });
  const handoff = customerSupportCopy.en.handoff;
  const plan = selectCustomerServiceSkill("whatsapp", event.text, Boolean(event.attachment));
  if (plan.skill === "help") return result("help", customerSupportCopy[plan.language].help);
  if (plan.skill === "account_route") {
    return result("handoff", plan.route.introduction + "\n" + origin + plan.route.path);
  }
  if (plan.skill === "review") return result("handoff", customerSupportCopy[plan.language].handoff);
  // Any new registry skill must be explicitly admitted to this read-only draft boundary.
  if (plan.skill !== "public_catalogue" && plan.skill !== "catalogue_followup") {
    return result("handoff", handoff);
  }
  const asksForLink = plan.skill === "catalogue_followup";
  const copy = customerSupportCopy[plan.skill === "public_catalogue" ? plan.language : "en"];
  let data: unknown;
  try {
    const signal = AbortSignal.timeout(3000);
    if (asksForLink) {
      if (!followUp) return result("handoff", handoff);
      data = await withinDeadline(followUp(signal), signal);
      if (Array.isArray(data) && !data.length) {
        return result(
          "handoff",
          "Which part would you like the link for? Please send the name or part number.",
        );
      }
    } else if (plan.skill === "public_catalogue") {
      data = await withinDeadline(search(plan.query, 5, signal), signal);
    }
  } catch {
    return result("handoff", copy.handoff, [], "lookup_unavailable");
  }
  if (!Array.isArray(data)) {
    return result("handoff", copy.handoff, [], "lookup_unavailable");
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of data.slice(0, 5)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = item.stock_item_id;
    const title = item.title;
    if (
      typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      ) || seen.has(id) || typeof title !== "string"
    ) continue;
    const name = title.replace(
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
      " ",
    ).trim().slice(0, 120);
    if (!name || /https?:\/\/|www\./i.test(name)) continue;
    seen.add(id);
    lines.push(`${lines.length + 1}. ${name}\n${origin}/parts/${id}`);
  }
  if (!lines.length) {
    return result(
      "handoff",
      data.length ? copy.handoff : copy.noMatch + " " + copy.handoff,
      [],
      data.length ? "lookup_unavailable" : "no_public_match",
    );
  }
  return result(
    "catalog",
    copy.results + "\n\n" + lines.join("\n\n") + "\n\n" + copy.verify,
    [...seen],
  );
}
