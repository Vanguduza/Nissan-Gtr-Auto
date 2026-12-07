import { allowUnverifiedLocal, isLocalDevelopmentEnvironment } from "./local_env.ts";

function equal(a: unknown,b: unknown) {
  if (a !== b) throw new Error("local-environment contract mismatch");
}

Deno.test("shared runtime always disables local stubs without reading forbidden metadata", () => {
  const original = Deno.env.get;
  const reads: string[] = [];
  try {
    Object.defineProperty(Deno.env,"get",{ configurable:true,writable:true,value:(key:string)=>{
      reads.push(key);
      if (key === "DIAL_PROJECT_ID") return "fixture-project";
      throw new Error("scoped environment access denied");
    }});
    equal(isLocalDevelopmentEnvironment(),false);
    equal(allowUnverifiedLocal("WORKER_ALLOW_UNVERIFIED_LOCAL"),false);
    equal(allowUnverifiedLocal("AUTH_OTP_ALLOW_UNVERIFIED_LOCAL"),false);
    equal(reads.join(","),"DIAL_PROJECT_ID,DIAL_PROJECT_ID,DIAL_PROJECT_ID");
  } finally {
    Object.defineProperty(Deno.env,"get",{ configurable:true,writable:true,value:original });
  }
});

Deno.test("hosted and production flags deny stubs; explicit local development remains compatible", () => {
  const original = Deno.env.get;
  const env:Record<string,string> = {SUPABASE_URL:"http://127.0.0.1:54321",FIXTURE_LOCAL_FLAG:"1"};
  try {
    Object.defineProperty(Deno.env,"get",{ configurable:true,writable:true,value:(key:string)=>env[key]});
    equal(isLocalDevelopmentEnvironment(),true);
    equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),true);
    equal(allowUnverifiedLocal("MISSING_FLAG"),false);
    env.DIAL_PROJECT_ID="fixture";equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);
    delete env.DIAL_PROJECT_ID;
    for(const key of ["ENVIRONMENT","ENV","NODE_ENV","DENO_ENV"]){
      env[key]="production";equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);delete env[key];
    }
    env.DENO_DEPLOYMENT_ID="fixture";equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);
    delete env.DENO_DEPLOYMENT_ID;
    env.SUPABASE_URL="https://fixture.supabase.co";equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);
    env.SUPABASE_URL="invalid";equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);
    Object.defineProperty(Deno.env,"get",{configurable:true,writable:true,value:()=>{throw new Error("permission denied");}});
    equal(isLocalDevelopmentEnvironment(),false);
    equal(allowUnverifiedLocal("FIXTURE_LOCAL_FLAG"),false);
  } finally {
    Object.defineProperty(Deno.env,"get",{configurable:true,writable:true,value:original});
  }
});
