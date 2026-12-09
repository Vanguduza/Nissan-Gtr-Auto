import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createIssuer } from './issuer.mjs';

export function createCredentialServer(issue) {
  return http.createServer({maxHeaderSize: 24*1024,requestTimeout:10000,headersTimeout:10000},async(req,res)=>{
    const fail = (status,error) => {
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});
      res.end(JSON.stringify({error}));
    };
    if (req.url !== '/sync/credentials') return fail(404,'not found');
    if (req.method !== 'POST') return fail(405,'POST required');
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return fail(415,'JSON required');
    try {
      const chunks=[];let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>256){fail(413,'invalid role request');return;}
        chunks.push(chunk);
      }
      const answer=await issue(new Request('http://localhost/sync/credentials',{method:'POST',
        headers:{authorization:req.headers.authorization||'','content-type':'application/json'},body:Buffer.concat(chunks)}));
      res.writeHead(answer.status,Object.fromEntries(answer.headers));
      res.end(await answer.text());
    } catch {if(!res.headersSent)fail(503,'authorization unavailable');else res.end();}
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.env.GTR_SYNC_ISSUER_ENABLED!=='1')throw new Error('sync issuer not enabled');
  const issue=createIssuer({anonKey:process.env.SUPABASE_ANON_KEY,signingKey:process.env.GTR_SYNC_KEY_B64URL,
    keyId:process.env.GTR_SYNC_KEY_ID,syncEndpoint:process.env.GTR_SYNC_PUBLIC_URL});
  const port=Number(process.env.GTR_SYNC_ISSUER_PORT||'18084');
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('invalid port');
  createCredentialServer(issue).listen(port,'127.0.0.1');
}
