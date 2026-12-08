import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

type ReadFile = (path: string) => Uint8Array;
type Env = Readonly<Record<string, string | undefined>>;
type Transport = {
  tls?: true | {
    serverNameOverride?: string;
    serverRootCACertificate?: Uint8Array;
    clientCertPair?: { crt: Uint8Array; key: Uint8Array };
  };
};

/** Build the same SDK transport settings for the worker and queue client.
 * No credentials are emitted or stored in workflow histories.
 * Missing/partial TLS settings fail rather than silently using plaintext.
 */
export function temporalTransport(
  env: Env = process.env,
  read: ReadFile = readFileSync,
): Transport {
  const enabled = env.TEMPORAL_TLS?.trim();
  const ca = env.TEMPORAL_TLS_CA_FILE?.trim();
  const cert = env.TEMPORAL_TLS_CERT_FILE?.trim();
  const key = env.TEMPORAL_TLS_KEY_FILE?.trim();
  const serverName = env.TEMPORAL_TLS_SERVER_NAME?.trim();
  if (enabled && enabled !== "0" && enabled !== "1") {
    throw new Error("TEMPORAL_TLS must be 0 or 1");
  }
  if (enabled !== "1") {
    if (ca || cert || key || serverName) {
      throw new Error("TLS options require TEMPORAL_TLS=1");
    }
    return {};
  }
  if (Boolean(cert) !== Boolean(key)) {
    throw new Error("Temporal client certificate and key must be configured together");
  }
  const load = (name: string, path: string): Uint8Array => {
    if (!isAbsolute(path)) throw new Error(name + " must be an absolute file path");
    let value: Uint8Array;
    try { value = read(path); }
    catch { throw new Error("Cannot read " + name); }
    if (!value.byteLength) throw new Error(name + " is empty");
    return value;
  };
  if (!ca && !cert && !serverName) return { tls: true };
  return {
    tls: {
      ...(serverName ? { serverNameOverride: serverName } : {}),
      ...(ca ? { serverRootCACertificate: load("TEMPORAL_TLS_CA_FILE", ca) } : {}),
      ...(cert && key ? {
        clientCertPair: {
          crt: load("TEMPORAL_TLS_CERT_FILE", cert),
          key: load("TEMPORAL_TLS_KEY_FILE", key),
        },
      } : {}),
    },
  };
}
