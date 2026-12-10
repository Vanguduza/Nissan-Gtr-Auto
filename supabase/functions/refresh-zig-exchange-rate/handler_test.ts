import {parseRbz} from "./handler.ts";
const date="2026-12-10";
const fixture=(d="1<span>0</span>-12-2026",bid="25.8212",ask="27.1454",rate="26.4833")=>`<table><tr><td>EXCHANGE RATES ${d}</td></tr><tr><td>CURRENCY</td><td>BID</td><td>ASK</td><td>AVG</td></tr><tr><td>USD/ZWG</td><td>${bid}</td><td>${ask}</td><td>${rate}</td></tr></table>`;
Deno.test("official dated midpoint including split HTML digits",()=>{const q=parseRbz(fixture(),date);if(q.rate!==26.4833||q.date!==date)throw Error("wrong quote");});
Deno.test("reject stale, future, wrong midpoint, missing and conflicting source",()=>{for(const html of [fixture("01-12-2026"),fixture("11-12-2026"),fixture("10-12-2026","25.8212","27.1454","26.0000"),"<table>no quote</table>",fixture()+fixture("09-12-2026")]){let rejected=false;try{parseRbz(html,date)}catch{rejected=true}if(!rejected)throw Error("accepted invalid quote");}});
Deno.test("allow weekend carry of genuine published date",()=>{if(parseRbz(fixture(),"2026-12-12").date!==date)throw Error("changed publication date");});
