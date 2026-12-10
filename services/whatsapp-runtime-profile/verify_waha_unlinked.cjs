// Run inside the disposable network-none WAHA candidate container only.
const assert = require('node:assert/strict');
const os = require('node:os');
const fixtureKey = 'gtr-unlinked-fixture-only-20261210';
const base = 'http://127.0.0.1:3000';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  assert.deepEqual(Object.keys(os.networkInterfaces()).sort(), ['lo']);
  let version;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(base+'/api/version', {headers:{'X-Api-Key':fixtureKey},signal:AbortSignal.timeout(2000)});
      if (response.ok) { version = await response.json(); break; }
    } catch { /* Startup only; do not create or start any session. */ }
    await sleep(500);
  }
  assert.equal(version?.version, '2026.11.1');
  assert.equal(version?.engine, 'GOWS');
  const unauthorized = await fetch(base+'/api/sessions?all=true', {signal:AbortSignal.timeout(3000)});
  assert.ok([401,403].includes(unauthorized.status), 'Anonymous access must be rejected');
  const response = await fetch(base+'/api/sessions?all=true', {headers:{'X-Api-Key':fixtureKey},signal:AbortSignal.timeout(3000)});
  assert.equal(response.status,200);
  const sessions = await response.json();
  assert.ok(Array.isArray(sessions));
  assert.ok(sessions.every(session => session.status === 'STOPPED' && !session.me), 'Unexpected active or linked session');
  console.log(JSON.stringify({mode:'waha_unlinked_offline',version:version.version,engine:version.engine,tier:version.tier,platform:version.platform,anonymousSessionsDenied:true,sessions:sessions.length,linkedSessions:0}));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
