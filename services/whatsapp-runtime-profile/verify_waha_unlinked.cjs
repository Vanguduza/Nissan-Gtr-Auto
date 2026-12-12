// Run inside the disposable network-none WAHA candidate container only.
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const fixtureKey = process.env.WAHA_API_KEY;

function request(path, authorized, timeoutMs) {
  return new Promise((resolve, reject) => {
    // The offline smoke cannot follow redirects or send a key outside loopback.
    const req = http.request({
      hostname: "127.0.0.1",
      port: 3000,
      path,
      headers: authorized ? { "X-Api-Key": fixtureKey } : {},
      signal: AbortSignal.timeout(timeoutMs),
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on("error", reject);
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 16 * 1024) {
          res.destroy(new Error("Unexpectedly large offline smoke response"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({
        status: res.statusCode,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function main() {
  assert.deepEqual(Object.keys(os.networkInterfaces()).sort(), ["lo"]);
  assert.ok(fixtureKey?.trim(), "The isolated WAHA fixture key is missing");
  assert.ok(!fixtureKey.startsWith("sha512:"), "Use a disposable plaintext key in the offline rehearsal");
  let version;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await request("/api/version", true, 2000);
      if (response.status === 200) {
        version = JSON.parse(response.body);
        break;
      }
    } catch {
      // Retry while the offline candidate is starting.
    }
    await sleep(500);
  }
  assert.equal(version?.version, "2026.11.1");
  assert.equal(version?.engine, "GOWS");

  const sessionsPath = "/api/sessions?all=true";
  const unauthorized = await request(sessionsPath, false, 3000);
  assert.ok([401, 403].includes(unauthorized.status), "Anonymous access must be rejected");
  const response = await request(sessionsPath, true, 3000);
  assert.equal(response.status, 200);
  const sessions = JSON.parse(response.body);
  assert.ok(Array.isArray(sessions));
  assert.ok(sessions.every((session) => session.status === "STOPPED" && !session.me),
    "Unexpected active or linked session");

  console.log(JSON.stringify({
    mode: "waha_unlinked_offline",
    version: version.version,
    engine: version.engine,
    tier: version.tier,
    platform: version.platform,
    anonymousSessionsDenied: true,
    sessions: sessions.length,
    linkedSessions: 0,
  }));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
