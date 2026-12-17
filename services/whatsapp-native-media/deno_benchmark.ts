// Matched synthetic document fixture; includes private snapshot, size/header check,
// SHA-256 verification, and the actual native encoding helper. No network I/O.
import { encodeWahaMedia } from "../../supabase/functions/_shared/waha_transport.ts";
const size = 2 * 1024 * 1024;
const input = new Uint8Array(size);
input.set(new TextEncoder().encode("%PDF-"));
for (let i = 5; i < size; i++) input[i] = i % 251;
const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
const expected = encodeWahaMedia(input, false);
async function prepare(bytes: Uint8Array): Promise<string> {
  if (
    bytes.length !== size ||
    new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
  ) throw Error("Invalid fixture");
  const snapshot = new Uint8Array(bytes);
  const actual = new Uint8Array(
    await crypto.subtle.digest("SHA-256", snapshot),
  );
  if (!actual.every((b, i) => b === digest[i])) throw Error("Digest mismatch");
  return encodeWahaMedia(snapshot);
}
if (
  typeof (input as Uint8Array & { toBase64?: () => string }).toBase64 !==
    "function"
) throw Error("Native encoder unavailable");
if (await prepare(input) !== expected) throw Error("Parity failure");
for (let i = 0; i < 10; i++) await prepare(input);
for (let run = 0; run < 3; run++) {
  const start = performance.now();
  for (let i = 0; i < 100; i++) {
    if ((await prepare(input)).length !== expected.length) {
      throw Error("Output length mismatch");
    }
  }
  console.log(
    `Deno synthetic 2 MiB: ${
      ((performance.now() - start) / 100).toFixed(3)
    } ms/op`,
  );
}
