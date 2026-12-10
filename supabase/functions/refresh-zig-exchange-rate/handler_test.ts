import {parseRbz,parseIdbz} from "./handler.ts";
const date="2026-12-10";
const fixture=(d="1<span>0</span>-12-2026",bid="25.8212",ask="27.1454",rate="26.4833")=>`<table><tr><td>EXCHANGE RATES ${d}</td></tr><tr><td>CURRENCY</td><td>BID</td><td>ASK</td><td>AVG</td></tr><tr><td>USD/ZWG</td><td>${bid}</td><td>${ask}</td><td>${rate}</td></tr></table>`;
Deno.test("official dated midpoint including split HTML digits",()=>{const q=parseRbz(fixture(),date);if(q.rate!==26.4833||q.date!==date)throw Error("wrong quote");});
Deno.test("reject stale, future, wrong midpoint, missing and conflicting source",()=>{for(const html of [fixture("01-12-2026"),fixture("11-12-2026"),fixture("10-12-2026","25.8212","27.1454","26.0000"),"<table>no quote</table>",fixture()+fixture("09-12-2026")]){let rejected=false;try{parseRbz(html,date)}catch{rejected=true}if(!rejected)throw Error("accepted invalid quote");}});
Deno.test("allow weekend carry of genuine published date",()=>{if(parseRbz(fixture(),"2026-12-12").date!==date)throw Error("changed publication date");});

const bank=(d="10 Dec 2026",rate="26.4833")=>`<table><caption>${d}</caption><tr><th>Currency</th><th></th><th>We Buy</th><th>We Sell</th><th>Mid Rate</th></tr><tr><td>Zimbabwe Gold</td><td>1USD-ZiG</td><td>25.6888</td><td>28.3371</td><td>${rate}</td></tr></table>`;
Deno.test("IDBZ uses dated published midpoint, not average of retail quotes",()=>{const q=parseIdbz(bank(),date);if(q.date!==date||q.rate!==26.4833)throw Error("wrong bank quote");});
Deno.test("IDBZ rejects invalid date, rate, wrong currency and conflicts",()=>{for(const h of [bank("11 Dec 2026"),bank("01 Dec 2026"),bank("10 Dec 2026","29.0000"),bank().replace("1USD-ZiG","1USD-ZAR"),bank()+bank("09 Dec 2026")]){let rejected=false;try{parseIdbz(h,date)}catch{rejected=true}if(!rejected)throw Error("invalid bank quote accepted");}});
