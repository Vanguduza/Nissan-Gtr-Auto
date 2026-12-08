import assert from "node:assert/strict";
import test from "node:test";
import { temporalTransport } from "./temporal-transport.ts";

const dummy = new Uint8Array([1, 2, 3]);
const read = (path: string) => {
  assert.ok(path.startsWith("/fixture/"));
  return dummy;
};

test("existing address-only configuration is unchanged", () => {
  assert.deepEqual(temporalTransport({}, read), {});
  assert.deepEqual(temporalTransport({ TEMPORAL_TLS: "0" }, read), {});
});
test("explicit TLS uses system trust when no CA is supplied", () => {
  assert.deepEqual(temporalTransport({ TEMPORAL_TLS: "1" }, read), { tls: true });
});
test("custom CA and client certificate pair are forwarded together", () => {
  assert.deepEqual(temporalTransport({
    TEMPORAL_TLS: "1",
    TEMPORAL_TLS_CA_FILE: "/fixture/ca.pem",
    TEMPORAL_TLS_CERT_FILE: "/fixture/client.pem",
    TEMPORAL_TLS_KEY_FILE: "/fixture/client-key.pem",
    TEMPORAL_TLS_SERVER_NAME: "temporal.example.test",
  }, read), { tls: {
    serverNameOverride: "temporal.example.test",
    serverRootCACertificate: dummy,
    clientCertPair: { crt: dummy, key: dummy },
  } });
});
test("TLS options cannot silently fall back to plaintext", () => {
  assert.throws(() => temporalTransport({ TEMPORAL_TLS_CA_FILE: "/fixture/ca.pem" }, read), /require TEMPORAL_TLS=1/);
  assert.throws(() => temporalTransport({ TEMPORAL_TLS: "0", TEMPORAL_TLS_SERVER_NAME: "x" }, read), /require TEMPORAL_TLS=1/);
  assert.throws(() => temporalTransport({ TEMPORAL_TLS: "yes" }, read), /must be 0 or 1/);
});
test("incomplete mutual TLS pair fails closed", () => {
  for (const env of [
    { TEMPORAL_TLS_CERT_FILE: "/fixture/client.pem" },
    { TEMPORAL_TLS_KEY_FILE: "/fixture/client-key.pem" },
  ]) {
    assert.throws(() => temporalTransport({ TEMPORAL_TLS: "1", ...env }, read), /configured together/);
  }
});
test("relative and unreadable file paths fail without leaking file content", () => {
  assert.throws(() => temporalTransport({ TEMPORAL_TLS: "1", TEMPORAL_TLS_CA_FILE: "relative.pem" }, read), /absolute file path/);
  assert.throws(() => temporalTransport({ TEMPORAL_TLS: "1", TEMPORAL_TLS_CA_FILE: "/fixture/ca.pem" }, () => {
    throw new Error("fixture-private-detail");
  }), (err: unknown) => err instanceof Error && err.message === "Cannot read TEMPORAL_TLS_CA_FILE");
});
test("empty certificate material is rejected", () => {
  assert.throws(() => temporalTransport({ TEMPORAL_TLS: "1", TEMPORAL_TLS_CA_FILE: "/fixture/ca.pem" }, () => new Uint8Array()), /is empty/);
});
