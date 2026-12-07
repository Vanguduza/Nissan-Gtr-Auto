import { createHmac } from 'node:crypto';

export const AUDIENCE = 'gtr-management-sync-v1';
export const ISSUER = 'https://api.nissangtrauto.co.zw/sync/credentials';
const RPC = 'https://api.nissangtrauto.co.zw/rest/v1/rpc/management_sync_session_entitlement';
const ROLES = new Set(['admin','sales','warehouse','finance','dispatcher']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status, headers: {'Content-Type':'application/json','Cache-Control':'no-store','Pragma':'no-cache'}
  });
}
export function createIssuer({anonKey, signingKey, keyId, syncEndpoint, fetchImpl = fetch, clock = Date.now}) {
  if (typeof anonKey !== 'string' || !JWT.test(anonKey)) throw new Error('invalid project anon key');
  const anonClaims = JSON.parse(Buffer.from(anonKey.split('.')[1], 'base64url').toString('utf8'));
  if (anonClaims.role !== 'anon' || anonClaims.project_ref !== '53d39b5d-bf19-4cf1-9a5b-0904192d90d1' ||
      anonClaims.iss !== 'https://api.nissangtrauto.co.zw/auth/v1') throw new Error('wrong project anon key');
  if (typeof signingKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(signingKey)) throw new Error('invalid dedicated signing key');
  const key = Buffer.from(signingKey, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== signingKey) throw new Error('invalid dedicated signing key');
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(keyId)) throw new Error('invalid signing key identity');
  const endpoint = new URL(syncEndpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== '/' ||
      endpoint.port || !endpoint.hostname.endsWith('.nissangtrauto.co.zw') ||
      endpoint.hostname === 'api.nissangtrauto.co.zw') throw new Error('invalid dedicated sync origin');
  return async request => {
    if (request.method !== 'POST') return reply(405,{error:'POST required'});
    const auth = request.headers.get('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (token.length > 16384 || !JWT.test(token)) return reply(401,{error:'authentication required'});
    let selected;
    try {
      const body = await request.text();
      if (body.length > 256) return reply(400,{error:'invalid role request'});
      const parsed = JSON.parse(body);
      if (!parsed || Object.keys(parsed).length !== 1 || !ROLES.has(parsed.role)) return reply(400,{error:'invalid role request'});
      selected = parsed.role;
    } catch { return reply(400,{error:'invalid role request'}); }
    try {
      const result = await fetchImpl(RPC,{method:'POST',redirect:'error',cache:'no-store',
        signal:AbortSignal.timeout(8000),headers:{apikey:anonKey,authorization:auth,'content-type':'application/json'},
        body:JSON.stringify({p_role:selected})});
      if (result.status === 401) return reply(401,{error:'authentication required'});
      if (result.status === 403) return reply(403,{error:'sync not authorized'});
      if (!result.ok) return reply(503,{error:'authorization unavailable'});
      const assertion = await result.json();
      if (assertion === null) return reply(403,{error:'sync not authorized'});
      const now = Math.floor(clock()/1000);
      if (!assertion || !UUID.test(assertion.subject) || assertion.role !== selected ||
          !Number.isSafeInteger(assertion.expires_at) || assertion.expires_at <= now ||
          assertion.expires_at > now + 300) return reply(503,{error:'authorization unavailable'});
      const head = b64({alg:'HS256',typ:'JWT',kid:keyId});
      const claims = b64({iss:ISSUER,aud:AUDIENCE,sub:assertion.subject,iat:now,exp:assertion.expires_at,
        gtr_sync_scope:'management-read-v1',gtr_sync_role:assertion.role});
      const payload = head+'.'+claims;
      const signature = createHmac('sha256',key).update(payload).digest('base64url');
      return reply(200,{endpoint:endpoint.origin,token:payload+'.'+signature,expires_at:assertion.expires_at});
    } catch { return reply(503,{error:'authorization unavailable'}); }
  };
}
