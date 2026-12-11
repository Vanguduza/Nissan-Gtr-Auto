import type { WahaEvent } from "./waha_event.ts";

export type PublicProductSearch = (
  query: string,
  limit: number,
  signal: AbortSignal,
) => Promise<unknown>;
export type SupportDraft = Readonly<
  { kind: "help" | "catalog" | "handoff"; sourceKey: string; text: string }
>;
const origin = "https://www.nissangtrauto.co.zw";
const handoff =
  "Our counter team can help with that request. Please use the contact options on our website.";
const help =
  "To find a part, reply with FIND followed by its description, for example FIND oil filter. For fitment advice or order enquiries, ask for a team member.";

/** Only prepares a draft from an authenticated, durably stored inbound event.
 * The caller must revalidate account binding and human/automation ownership.
 * No messaging, identity inference, customer-account lookup or network defaults.
 */
export async function prepareWahaSupportDraft(
  event: WahaEvent,
  search: PublicProductSearch,
): Promise<SupportDraft | null> {
  if (
    event.kind !== "inbound" || !event.text || event.text.length > 4096 ||
    !/^\d{1,20}@(c\.us|lid)$/.test(event.sender)
  ) return null;
  const result = (kind: SupportDraft["kind"], text: string): SupportDraft => ({
    kind,
    sourceKey: event.key,
    text,
  });
  const input = event.text.trim();
  if (/^(help|menu|hi|hello)$/i.test(input)) return result("help", help);
  const match = input.match(/^find\s+(.+)$/i);
  if (!match) return result("handoff", handoff);
  const query = match[1].trim();
  // A bounded, plain product description only. Do not pass account details, URLs,
  // multiline input or free-form order queries into the catalog lookup.
  if (
    query.length < 2 || query.length > 120 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} .,'()\-]*$/u.test(query)
  ) return result("handoff", handoff);
  let data: unknown;
  try {
    const signal = AbortSignal.timeout(3000);
    const { withinDeadline } = await import("./waha_deadline.ts");
    data = await withinDeadline(search(query, 5, signal), signal);
  } catch {
    return result("handoff", handoff);
  }
  if (!Array.isArray(data)) return result("handoff", handoff);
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
      "No matching public products were found. " + handoff,
    );
  }
  return result(
    "catalog",
    "Matching products:\n\n" + lines.join("\n\n") +
      "\n\nOpen the product page for current pricing and availability. Ask our team to confirm fitment before purchasing.",
  );
}
