// Focused regression for the exact WAHA webhook TLS agent configuration.
// Requires an isolated copy of patched upstream source and agentkeepalive 4.6.0.
// Only a synthetic HTTPS listener on loopback is contacted.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

async function main() {
  const fixture = path.resolve(process.argv[2]);
  const source = fs.readFileSync(path.join(fixture, 'src/modules/waha-webhook/WebhookPlugin.sender.ts'), 'utf8');
  const literal = source.match(/https:\s*new HttpsAgent\(\{\s*rejectUnauthorized:\s*(true|false)\s*\}\)/);
  assert.equal(literal?.[1], 'true', 'patched source must require TLS verification');
  const requireFixture = createRequire(path.join(fixture, 'package.json'));
  assert.equal(requireFixture('agentkeepalive/package.json').version, '4.6.0');
  const {HttpsAgent} = requireFixture('agentkeepalive');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gtr-webhook-tls-'));
  let server;
  const agents = [];
  try {
    const keyFile = path.join(temporary, 'fixture-key.pem');
    const certFile = path.join(temporary, 'fixture-cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', keyFile, '-out', certFile], {stdio: 'ignore'});
    const cert = fs.readFileSync(certFile);
    let received = 0;
    server = https.createServer({key: fs.readFileSync(keyFile), cert}, (_req, res) => { received++; res.end('synthetic'); });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    const request = (options) => new Promise((resolve, reject) => {
      const agent = new HttpsAgent({rejectUnauthorized: literal[1] === 'true', ...options.agentOptions});
      agents.push(agent);
      const req = https.get({host:'127.0.0.1', port, agent, servername: options.servername}, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
      req.once('error', reject);
      req.setTimeout(3000, () => req.destroy(new Error('fixture timeout')));
    });
    await assert.rejects(request({}), error => ['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code));
    assert.equal(received, 0);
    await assert.rejects(request({agentOptions:{ca:cert}, servername:'wrong.invalid'}), error => error.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
    assert.equal(received, 0);
    assert.equal(await request({agentOptions:{ca:cert}}), 200);
    assert.equal(received, 1);
    console.log('3/3 TLS agent regression cases passed: untrusted rejected, hostname mismatch rejected, trusted certificate accepted');
  } finally {
    for (const agent of agents) agent.destroy();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(temporary, {recursive:true, force:true});
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
