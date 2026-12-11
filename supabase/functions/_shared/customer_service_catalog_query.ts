/**
 * Extracts catalogue terms from a bounded product request. The caller may use
 * the result only with public catalogue tools. Unrecognised requests go to review.
 */
export function customerServiceCatalogQuery(input: string): string | null {
  if (input.length > 4096 || /[\r\n]/.test(input)) return null;

  const text = input.trim();
  const request = text.match(
    /^(?:find\s+|(?:please\s+)?(?:can\s+(?:you|i)\s+(?:find|see|get)\s+|do\s+you\s+(?:have|stock|sell)\s+|(?:i(?:'m| am)\s+looking\s+for|i\s+need)\s+))(.+?)\??$/iu,
  );
  if (!request) return null;

  const query = request[1].trim().replace(/^(?:a|an|some)\s+/iu, "");
  if (
    query.length < 2 || query.length > 120 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} .,'()\-]*$/u.test(query) ||
    /\b(?:my|order|payment|invoice|refund|password|receipt|tracking|warranty|delivery|account|address|vin|chassis number)\b/iu
      .test(query)
  ) return null;

  return query;
}
