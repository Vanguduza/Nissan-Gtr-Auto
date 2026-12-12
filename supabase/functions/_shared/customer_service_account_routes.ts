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
  {
    intent: "return_request",
    matches:
      /\b(?:(?:want|need) to return|return (?:this|the|an?) (?:part|product|item)|(?:request|start) a return)\b/iu,
    path: "/account/returns",
    introduction:
      "Sign in to request a return against your invoice. Our team will review your request.",
  },
  {
    intent: "quotation_access",
    matches:
      /\b(?:my (?:quotes?|quotations?)|(?:download|open|view|check|find|retrieve) (?:the )?(?:quotes?|quotations?))\b/iu,
    path: "/account/quotations",
    introduction:
      "Sign in to view and download the quotations the parts counter has shared with your account.",
  },
  {
    intent: "quotation_request",
    matches:
      /\b(?:(?:request|prepare|send|get|need|want) (?:me )?(?:a |an )?(?:quote|quotation)|(?:a |an )(?:quote|quotation) (?:for|on)|(?:quote|quotation) (?:please|for))\b/iu,
    path: "/account/chat?kind=parts&subject=Quotation%20request",
    introduction:
      "Sign in to ask the parts counter for a quotation. Share the parts and quantities you need.",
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
