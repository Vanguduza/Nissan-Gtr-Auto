import {harareDateLabel} from "./bi_calendar.ts";
function rec(v:unknown):Record<string,unknown>{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};}
function list(v:unknown):Record<string,unknown>[]{return Array.isArray(v)?v.map(rec):[];}
function value(v:unknown):string {if(typeof v==='number'&&Number.isFinite(v))return v.toLocaleString('en-US',{maximumFractionDigits:2});if(typeof v==='string'&&v.length<120)return v;return 'Not available';}
export function formatNumericBody(kpis:unknown,narrative:string|null):string {
 const d=rec(kpis),finance=d.kpi_set==='finance_performance_v1',lines=[`Nissan GTR Auto — ${finance?'Finance performance':'Operations and sales'} report`,`Period: ${harareDateLabel(d.period_from)} to ${harareDateLabel(d.period_to,true)} (Harare)`,''];
 const field=(label:string,v:unknown,unit='')=>lines.push(`${label}: ${unit?unit+' ':''}${value(v)}`);
 if(finance){lines.push('Profit and loss (USD equivalent)');field('Income',d.income_usd,'USD');field('Expenses',d.expense_usd,'USD');field('Net profit',d.net_profit_usd,'USD');field('Net margin (%)',d.net_margin_pct);lines.push('','Largest expense accounts');for(const r of list(d.top_expense_accounts).slice(0,8))field(value(r.account_name),r.expense_usd,'USD');}
 const sales=rec(d.sales);lines.push('','Sales');field('Orders',sales.order_count);for(const r of list(sales.by_currency))field('Revenue',r.revenue,value(r.currency));
 if(!finance){const i=rec(d.inventory),dl=rec(d.open_deliveries);lines.push('','Stock risks');field('Units on hand',i.on_hand_qty);field('Low-stock items',i.low_stock_count);field('Stockouts',i.stockout_count);lines.push('','Deliveries');field('Open delivery jobs',dl.open_delivery_jobs);lines.push('','Top items');for(const r of list(rec(d.top_skus).items).slice(0,5))lines.push(`${value(r.oem)}: ${value(r.qty)} sold; ${value(r.currency)} ${value(r.revenue)}`);}
 lines.push('','Outstanding balances (current snapshot)');for(const r of list(rec(d.ar_aging).customer_open_balance_by_currency))field('Open balance',r.open_balance,value(r.currency));lines.push('',narrative??'AI explanation unavailable. Verified figures are shown above.','Review the source records in the staff workspace before acting.');return lines.join('\n');
}
