import {parseInput,candidateIndexes} from "./contract.ts";
function equal(actual:unknown,expected:unknown){if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error("Assertion failed");}
Deno.test("consent is required",()=>equal(parseInput({query:"filter"}),null));
Deno.test("empty and oversized queries rejected",()=>{equal(parseInput({query:" ",consent:true}),null);equal(parseInput({query:"x".repeat(501),consent:true}),null);});
Deno.test("trim text and reject arbitrary URLs",()=>{equal(parseInput({query:" filter ",consent:true}),{query:"filter",consent:true});equal(parseInput({query:"",image:"https://example.org",consent:true}),null);});
Deno.test("model output allowlisted and deduplicated",()=>equal(candidateIndexes({matches:[1,1,-1,2,100,0,"1"]},3),[1,2,0]));
Deno.test("invalid model output yields no matches",()=>equal(candidateIndexes({matches:"0"},3),[]));
