export type AssistantInput={query:string;image?:string;consent:true;vehicleId?:string};
export function parseInput(raw:unknown):AssistantInput|null{
 if(!raw||typeof raw!=="object")return null;
 const r=raw as Record<string,unknown>;
 if(r.consent!==true||typeof r.query!=="string"||r.query.length>500)return null;
 const query=r.query.trim();
 if(r.image!==undefined&&(typeof r.image!=="string"||r.image.length>600000||!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(r.image)))return null;
 if(!query&&!r.image)return null;
 if(r.vehicleId!==undefined&&(typeof r.vehicleId!=="string"||!/^[a-zA-Z0-9_-]{1,128}$/.test(r.vehicleId)))return null;
 return {query,consent:true,...(typeof r.image==="string"?{image:r.image}:{}),...(typeof r.vehicleId==="string"?{vehicleId:r.vehicleId}:{})};
}
export function candidateIndexes(raw:unknown,count:number):number[]{
 if(!raw||typeof raw!=="object")return [];
 const ids=(raw as {matches?:unknown}).matches;
 if(!Array.isArray(ids))return [];
 return [...new Set(ids.filter((v):v is number=>Number.isInteger(v)&&v>=0&&v<count))].slice(0,6);
}
