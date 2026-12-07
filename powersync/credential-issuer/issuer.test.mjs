import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHmac,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createIssuer,AUDIENCE,ISSUER} from './issuer.mjs';
import {createCredentialServer} from './server.mjs';
const now=1800000000, subject='ce7d842e-05f2-4eca-b27e-8175fa74e281';
const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const anonKey=enc({alg:'HS256',typ:'JWT'})+'.'+enc({role:'anon',project_ref:'53d39b5d-bf19-4cf1-9a5b-0904192d90d1',iss:'https://api.nissangtrauto.co.zw/auth/v1'})+'.'+enc('fixture');
const signingKey=randomBytes(32).toString('base64url');
const base={anonKey,signingKey,keyId:'fixture-only',syncEndpoint:'https://sync-fixture.nissangtrauto.co.zw',clock:()=>now*1000};
const assertion={subject,role:'sales',expires_at:now+120};
const token='fixture.header.signature';
const request=(body={role:'sales'},authorization='Bearer '+token,method='POST')=>new Request('http://localhost/sync/credentials',{method,headers:{authorization,'content-type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})});
function issuer(reply=assertion,status=200){
  return createIssuer({...base,fetchImpl:async(url,options)=>{
    assert.equal(url,'https://api.nissangtrauto.co.zw/rest/v1/rpc/management_sync_session_entitlement');
    assert.equal(options.headers.authorization,'Bearer '+token);
    assert.equal(options.headers.apikey,anonKey);
    assert.equal(options.redirect,'error');
    assert.deepEqual(JSON.parse(options.body),{p_role:'sales'});
    return new Response(JSON.stringify(reply),{status});
  }});
}
test('issues signed, bounded credential from server assertion only',async()=>{
  const r=await issuer()(request());
  assert.equal(r.status,200);
  assert.equal(r.headers.get('cache-control'),'no-store');
  const body=await r.json();
  assert.equal(body.endpoint,base.syncEndpoint);
  const [h,p,s]=body.token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h,'base64url')),{alg:'HS256',typ:'JWT',kid:'fixture-only'});
  assert.deepEqual(JSON.parse(Buffer.from(p,'base64url')),{iss:ISSUER,aud:AUDIENCE,sub:subject,iat:now,exp:now+120,gtr_sync_scope:'management-read-v1',gtr_sync_role:'sales'});
  assert.equal(s,createHmac('sha256',Buffer.from(signingKey,'base64url')).update(h+'.'+p).digest('base64url'));
  assert.equal(body.expires_at,now+120);
});
for(const [name,body,auth,method,code] of [
  ['missing bearer',{role:'sales'},'','POST',401],
  ['unsupported role',{role:'hr'},undefined,'POST',400],
  ['client subject',{role:'sales',subject},undefined,'POST',400],
  ['client expiry',{role:'sales',expires_at:now+999},undefined,'POST',400],
  ['missing role',{},undefined,'POST',400],
  ['wrong method',{},undefined,'GET',405],
]) test(name,async()=>assert.equal((await issuer()(request(body,auth,method))).status,code));
for(const [name,value,status,expected] of [
  ['denied assertion',null,200,403],
  ['wrong role',{...assertion,role:'admin'},200,503],
  ['wrong subject',{...assertion,subject:'wrong'},200,503],
  ['expired assertion',{...assertion,expires_at:now},200,503],
  ['excessive expiry',{...assertion,expires_at:now+301},200,503],
  ['RPC rejects auth',{},401,401],
  ['RPC denies access',{},403,403],
  ['RPC unavailable',{},500,503],
]) test(name,async()=>{
  const r=await issuer(value,status)(request());
  assert.equal(r.status,expected);
  assert.equal((await r.json()).token,undefined);
});
test('transport exception fails closed without reflecting private data',async()=>{
  const r=await createIssuer({...base,fetchImpl:async()=>{throw new Error('private upstream detail')}})(request());
  assert.equal(r.status,503);
  assert.deepEqual(await r.json(),{error:'authorization unavailable'});
});
test('rejects wrong project, unsafe origin, invalid signing configuration',()=>{
  assert.throws(()=>createIssuer({...base,anonKey:enc({})+'.'+enc({role:'service_role'})+'.fixture'}));
  for(const endpoint of ['https://evil.invalid','https://api.nissangtrauto.co.zw','http://sync-fixture.nissangtrauto.co.zw','https://sync-fixture.nissangtrauto.co.zw/path','https://sync-fixture.nissangtrauto.co.zw.evil.invalid'])
    assert.throws(()=>createIssuer({...base,syncEndpoint:endpoint}));
  assert.throws(()=>createIssuer({...base,signingKey:'fixture'}));
});
test('actual loopback HTTP adapter enforces route, method and request bounds',async()=>{
  const server=createCredentialServer(issuer());
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  try{
    const origin='http://127.0.0.1:'+server.address().port;
    const headers={'content-type':'application/json',authorization:'Bearer '+token};
    assert.equal((await fetch(origin+'/sync/credentials',{method:'POST',headers,body:JSON.stringify({role:'sales'})})).status,200);
    assert.equal((await fetch(origin+'/other',{method:'POST',headers,body:'{}'})).status,404);
    assert.equal((await fetch(origin+'/sync/credentials')).status,405);
    assert.equal((await fetch(origin+'/sync/credentials',{method:'POST',headers,body:'x'.repeat(257)})).status,413);
    assert.equal((await fetch(origin+'/sync/credentials',{method:'POST',body:'{}'})).status,415);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
