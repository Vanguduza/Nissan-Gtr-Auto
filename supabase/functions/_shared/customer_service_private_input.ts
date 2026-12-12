/** Keep account identifiers and credentials out of public search and model calls. */
export function containsPrivateSupportInput(input: string): boolean {
  return /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/iu.test(input) ||
    /(?:^|[\s(])\+\d(?:[ -]?\d){7,14}\b/u.test(input) ||
    /\b(?:phone|mobile|whatsapp|contact|call|text|reach)\b[^\d\r\n]{0,16}0(?:7[0-9]|24)(?:[ -]?\d){7,9}\b/iu
      .test(input) ||
    /\b(?:vin|chassis number|invoice (?:id|number|ref)|password|bank(?:ing)? (?:pin|code|password)|verification code|one[- ]time (?:passcode|password))\b/iu
      .test(input) ||
    /\b(?:find|show|send|reveal|export|lookup|look up)\b.{0,80}\b(?:customer (?:addresses|phone numbers|emails)|supplier costs|staff payroll|private margins)\b/isu
      .test(input);
}
