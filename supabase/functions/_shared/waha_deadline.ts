/** Bound the caller's wait even when an injected dependency ignores cancellation. */
export function withinDeadline<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let onAbort: () => void = () => {};
  return new Promise<T>((resolve, reject) => {
    onAbort = () => reject(new Error("Operation deadline exceeded"));
    // Attach the rejection handler even if the deadline is already expired.
    work.then(resolve, reject);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }).finally(() => signal.removeEventListener("abort", onAbort));
}
