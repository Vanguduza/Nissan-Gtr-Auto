/** Account workflows that must resolve customer identity in the destination. */
const accountSupportRoutes = [
  {
    intent: "order_status",
    matches:
      /\b(?:my (?:order|delivery|parcel|shipment)|track (?:my |an? )?(?:order|delivery|parcel)|where(?: is|'s) (?:my |the )(?:order|delivery|parcel))\b/iu,
    path: "/account/orders",
    introduction: "Sign in to check your order and delivery status.",
  },
  {
    intent: "payment_or_receipt",
    matches:
      /\b(?:my (?:payment|receipt|invoice)|(?:check|confirm) (?:my |the )?payment|(?:get|download|send) (?:me )?(?:my |a |the )?receipt)\b/iu,
    path: "/account/orders",
    introduction:
      "Sign in and open your order to check its payment status or available receipts.",
  },
] as const;

export function findCustomerAccountSupportRoute(input: string) {
  if (input.length > 4096 || /[\r\n]/u.test(input)) return null;
  const matched = accountSupportRoutes.filter(({ matches }) =>
    matches.test(input)
  );
  if (!matched.length) return null;
  if (matched.length > 1) return "review" as const;
  const { intent, path, introduction } = matched[0];
  return { intent, path, introduction };
}
