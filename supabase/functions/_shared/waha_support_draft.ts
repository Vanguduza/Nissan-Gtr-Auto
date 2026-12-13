import {
  customerGreetingLanguage,
  customerSupportCopy,
  localCatalogueQuestion,
} from "./customer_service_language.ts";
import { findCustomerAccountSupportRoute } from "./customer_service_account_routes.ts";
import { interpretCustomerCatalogueQuery } from "./customer_service_catalog_query.ts";
import { withinDeadline } from "./waha_deadline.ts";
import type { WahaEvent } from "./waha_event.ts";

export type PublicProductSearch = (
  query: string,
  limit: number,
  signal: AbortSignal,
) => Promise<unknown>;
export type PublicProductFollowUp = (signal: AbortSignal) => Promise<unknown>;
const catalogueLinkFollowUp =
  /^(?:please )?(?:send|resend|share) (?:me )?the (?:product|part) link(?: again)?[.!?]?$/i;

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
    text,
  });
  const handoff = customerSupportCopy.en.handoff;
  if (event.attachment) return result("handoff", handoff);
  const input = event.text.trim();
  const greeting = customerGreetingLanguage(input);
  if (greeting) return result("help", customerSupportCopy[greeting].help);
  const accountRoute = findCustomerAccountSupportRoute(input);
  if (accountRoute === "review") return result("handoff", handoff);
  if (accountRoute) {
    return result(
      "handoff",
      accountRoute.introduction + "\n" + origin + accountRoute.path,
    );
  }
  const request = interpretCustomerCatalogueQuery(event.text);
  const asksForLink = catalogueLinkFollowUp.test(input);
  if (!asksForLink && request.kind !== "catalogue") {
    return result(
      "handoff",
      customerSupportCopy[localCatalogueQuestion(input)?.language ?? "en"]
        .handoff,
    );
  }
  const copy = customerSupportCopy[
    request.kind === "catalogue" && !asksForLink
      ? request.language ?? "en"
      : "en"
  ];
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
    } else if (request.kind === "catalogue") {
      data = await withinDeadline(search(request.query, 5, signal), signal);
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
