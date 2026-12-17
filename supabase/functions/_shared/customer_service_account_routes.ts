/** Account workflows that must resolve customer identity in the destination. */
const accountSupportRoutes = [
  {
    intent: "return_status",
    matches: /\b(?:return (?:request |case )?status|status of (?:my |the )?return|track (?:my |the )?return|check (?:my |the )?return (?:request|case))\b/iu,
    path: "/account/returns",
    introduction: "Sign in to check your return request. Our team confirms receipt and any approved refund.",
  },
  {
    intent: "warranty_status",
    matches: /\b(?:warranty (?:claim |case )?status|status of (?:my |the )?warranty|track (?:my |the )?warranty|check (?:my |the )?warranty claim)\b/iu,
    path: "/account/chat?kind=support&subject=Warranty%20enquiry",
    introduction: "Sign in to check your warranty claim with our support team.",
  },
  {
    intent: "warranty_request",
    matches: /\b(?:(?:request|start|make|submit|open) (?:a |an |my )?warranty claim|claim (?:under )?(?:my |the )?warranty|is (?:this|the|my) (?:part|item|product) under warranty|warranty coverage)\b/iu,
    path: "/account/chat?kind=support&subject=Warranty%20enquiry",
    introduction: "Sign in to ask our support team to review your warranty. Have your invoice and part details ready. Coverage is not confirmed until review.",
  },
  {
    intent: "delivery_status",
    matches: /\b(?:my (?:delivery|parcel|shipment)|track (?:my |an? )?(?:delivery|parcel|shipment)|where(?: is|'s) (?:my |the )(?:delivery|parcel|shipment)|delivery status)\b/iu,
    path: "/account/orders",
    introduction: "Sign in to check the recorded delivery status of your order.",
  },
  {
    intent: "order_status",
    matches:
      /\b(?:my order|track (?:my |an? )?order|where(?: is|'s) (?:my |the )order)\b/iu,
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
