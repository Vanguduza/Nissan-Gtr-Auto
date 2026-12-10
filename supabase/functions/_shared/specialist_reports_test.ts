import { assert,assertEquals } from 'jsr:@std/assert@1';
import { cleanReportText,parseSpecialist,specialistFields,specialistPrompt,reportText,type Specialist } from './specialist_reports.ts';
import { normalizeDirectives } from './gemini_narrative.ts';
import { formatNumericBody } from './report_delivery_text.ts';
Deno.test('specialist reports have distinct evidence-specific sections',()=>{
 const seen=new Set<string>();for(const skill of Object.keys(specialistFields) as Specialist[]){const fields=specialistFields[skill];const fixture=Object.fromEntries(fields.map(f=>[f,['Review the recorded figures before acting.']]));assertEquals(parseSpecialist(skill,fixture),fixture);assert(!seen.has(fields.join(',')));seen.add(fields.join(','));assert(specialistPrompt(skill,'Review the figures.',{}).includes('simple everyday English'));assert(reportText(fixture).includes('Review the recorded figures'));}
});
Deno.test('unreadable and cross-specialist model outputs are rejected',()=>{
 const good=Object.fromEntries(specialistFields.finance.map(k=>[k,['Check the figures.']]));assertEquals(parseSpecialist('sales',good),null);assertEquals(parseSpecialist('finance',{...good,profit_explanation:['{"raw":"JSON"}']}),null);assertEquals(parseSpecialist('finance',{...good,profit_explanation:['x'.repeat(301)]}),null);assertEquals(cleanReportText('```json\n{}\n```'),null);
});
Deno.test('warehouse advice excludes unknown items and machine-formatted text',()=>{
 const kpis={tier_a_fast_movers:[{oem:'FILTER-A'}]};const directives=normalizeDirectives({directives:[{action:'restock',oem:'FILTER-A',suggested_qty:4,rationale:'Review the reorder point.'},{action:'restock',oem:'UNKNOWN',rationale:'Buy this part.'},{action:'watch',rationale:'{"raw":1}'},{action:'clearance_bundle',rationale:'Missing part.'}]},kpis);assertEquals(directives.length,1);assertEquals(directives[0].oem,'FILTER-A');
});
Deno.test('scheduled finance and operations reports contain readable headings and no raw JSON',()=>{
 const f=formatNumericBody({kpi_set:'finance_performance_v1',income_usd:120,expense_usd:40,net_profit_usd:80,net_margin_pct:66.67,sales:{order_count:2,by_currency:[{currency:'ZiG',revenue:50}]},ar_aging:{}},null);assert(f.includes('Finance performance'));assert(f.includes('Net profit: USD 80'));assert(f.includes('Revenue: ZiG 50'));assert(!f.includes('Stock risks'));assert(!f.includes('{'));
 const o=formatNumericBody({kpi_set:'ops_sales_v1',inventory:{low_stock_count:3},sales:{order_count:5}},null);assert(o.includes('Low-stock items: 3'));assert(o.includes('Orders: 5'));assert(!o.includes('Profit and loss'));assert(!o.includes('{'));
});

Deno.test('warehouse AI quantities are derived from qualified demand planning only',()=>{
 const fixture={planning:{coverage_risk:[{oem:'FILTER-A',review_qty:7},{oem:'FILTER-B',review_qty:null}]},tier_a_fast_movers:[{oem:'FILTER-C',reorder_qty:100}]};
 const directives=normalizeDirectives({directives:['A','B','C'].map(x=>({action:'restock',oem:'FILTER-'+x,suggested_qty:999,rationale:'Check demand.'}))},fixture);
 assertEquals(directives.map(x=>x.suggested_qty),[7,null,null]);
});
Deno.test('warehouse prompt retains qualified evidence and excludes internal identifiers',async()=>{
 const {warehousePromptEvidence}=await import('./warehouse_evidence.ts');const list=Array.from({length:12},(_,i)=>({oem:'PART-'+i,stock_item_id:'private-id',review_qty:i,description:'extra'}));
 const p=warehousePromptEvidence({planning:{coverage_risk:list,history_eligible_count:12}},'Check PART-11');const raw=JSON.stringify(p);assert(raw.includes('PART-11'));assert(!raw.includes('private-id'));assert(!raw.includes('PART-10'));assert(raw.includes('history_eligible_count'));
});
