// Synthetic media encoding benchmark; no network or transport I/O.
import { encodeWahaMedia } from "./waha_transport.ts";
const data = new Uint8Array(2 * 1024 * 1024);
for (let i = 0; i < data.length; i++) data[i] = i % 251;
if (
  typeof (data as Uint8Array & { toBase64?: () => string }).toBase64 !==
    "function"
) throw Error("Native typed-array encoding unavailable");
const expected = encodeWahaMedia(data, false);
if (encodeWahaMedia(data) !== expected) throw Error("Encoder parity failed");
Deno.bench("portable chunked binary string / 2 MiB", () => {
  if (encodeWahaMedia(data, false).length !== expected.length) {
    throw Error("Encoding length changed");
  }
});
Deno.bench("native typed array base64 / 2 MiB", () => {
  if (encodeWahaMedia(data).length !== expected.length) {
    throw Error("Encoding length changed");
  }
});
