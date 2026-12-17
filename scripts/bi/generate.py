#!/usr/bin/env python3
"""Generate the governed BI catalogue and static SQL projections from one registry.
No user-controlled SQL, identifiers or expressions enter this generator.
"""
import json
import sys
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'supabase/migrations/20261210222534_composable_business_intelligence.sql'
D={}
def metric(label,expr,unit='count',reduce='sum',requires=()):
    return dict(label=label,expr=expr,unit=unit,reduce=reduce,requires=list(requires))
def date_dims(expr):
    return {k:f"to_char(date_trunc('{g}',{expr}),'YYYY-MM-DD')" for k,g in [('day','day'),('week','week'),('month','month')]}
def local(expr): return f"({expr} AT TIME ZONE 'Africa/Harare')"
def window(expr): return f"{expr}>=p_from AND {expr}<p_to"
def add(key,label,gate,scopes,source,note,relation,dims,metrics,where='true',snapshot=False,warehouse=False):
    D[key]=dict(label=label,gate=gate,scopes=scopes,source=source,note=note,relation=relation,dimensions=dims,metrics=metrics,where=where,snapshot=snapshot,warehouse=warehouse)
C=lambda label,expr='1':metric(label,expr)
N=lambda label,expr,unit='number',requires=():metric(label,expr,unit,requires=requires)
A=lambda label,expr,unit='number',requires=():metric(label,expr,unit,'avg',requires)
M=lambda label,expr:metric(label,expr,'money',requires=('currency',))
Q=lambda label,expr:metric(label,expr,'quantity',requires=('uom',))
I="public.sales_invoices i LEFT JOIN public.warehouses w ON w.id=i.warehouse_id"
inv_dims={'currency':'i.currency::text','warehouse':'coalesce(w.code,\'Unassigned\')','fulfillment':'i.fulfillment_mode::text','vehicle_model':"coalesce(nullif(i.vehicle_model_name,''),'Unspecified')",**date_dims(local('i.posted_at'))}
for key,title,kind in [('invoices','Posted sales invoices','invoice'),('credit_notes','Posted sales credit notes','credit_note')]:
    add(key,title,'sales',['sales','business','operations'],'sales_invoices (posted documents)', 'Gross recorded document amounts, not net revenue or profit; credit notes are separate from invoices. Dates are posting dates in Harare.',I,inv_dims,{'documents':C('Document count'),'gross_total':M('Recorded document total','i.total'),'subtotal':M('Recorded subtotal','i.subtotal'),'average_document':A('Average document amount','i.total','money',('currency',))},f"i.status='posted' AND i.doc_type='{kind}' AND {window('i.posted_at')}")
lines="public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id JOIN public.stock_items s ON s.id=l.stock_item_id LEFT JOIN public.uoms u ON u.id=s.base_uom_id LEFT JOIN public.warehouses w ON w.id=i.warehouse_id"
line_dims={**inv_dims,'oem':'s.oem_part_number','uom':"coalesce(u.code,'Unknown unit')"}
line_where="i.status='posted' AND i.doc_type='invoice' AND NOT l.is_core_charge AND l.issues_stock AND "+window('i.posted_at')
add('item_sales','Physical item sales','sales',['sales','items','business'],'sales_invoice_lines + posted sales_invoices','Gross physical invoice lines, excluding core charges and non-stock-issuing lines; credit notes not subtracted. Line counts are not invoice counts. Quantities separated by base unit.',lines,line_dims,{'lines':C('Sales line count'),'units':Q('Base units sold','l.qty_base'),'line_revenue':M('Gross line revenue','l.line_total')},line_where)
add('warehouse_demand','Selected warehouse physical demand','warehouse',['warehouse'],'sales_invoice_lines + posted sales_invoices','Gross physical sales assigned to the selected warehouse; no unmet demand or net returns. Base-unit totals kept separate.',lines,{k:v for k,v in line_dims.items() if k not in ['currency','fulfillment']},{'lines':C('Sales line count'),'units':Q('Base units sold','l.qty_base')},line_where+' AND i.warehouse_id=p_warehouse',warehouse=True)
ledger="public.journal_entries j JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id JOIN public.chart_of_accounts a ON a.code=l.account_code"
net="(public._line_usd_equiv(l.credit,j.currency,j.exchange_rate_applied)-public._line_usd_equiv(l.debit,j.currency,j.exchange_rate_applied))"
add('profit_loss','Accounting profit and loss','finance',['finance','business'],'posted journal entries + journal lines + chart of accounts','Matches the canonical P&L sign and USD-equivalent conversion. Accounting entry dates use complete Harare calendar dates, not payment timestamps. Legacy KPI date rounding may differ. No cash-flow inference.',ledger,{'account_code':'a.code','account_name':'a.name','account_type':'a.account_type::text','currency':'j.currency::text',**date_dims('j.entry_date::timestamp')},{'income':N('Income (USD equivalent)',f"CASE WHEN a.account_type='income' THEN {net} ELSE 0 END",'USD equivalent'),'expenses':N('Expenses (USD equivalent)',f"CASE WHEN a.account_type='expense' THEN -{net} ELSE 0 END",'USD equivalent'),'net_profit':N('Net profit (USD equivalent)',net,'USD equivalent'),'ledger_lines':C('Ledger line count')},"j.status='posted' AND a.account_type IN ('income','expense') AND j.entry_date >= (p_from AT TIME ZONE 'Africa/Harare')::date AND j.entry_date < (p_to AT TIME ZONE 'Africa/Harare')::date")
add('payments','Posted payment entries','finance',['finance','business'],'payment_entries (posted)','Posted payment amounts by original currency and tender; not accounting revenue or bank reconciliation.', 'public.payment_entries p',{'currency':'p.currency::text','tender':'p.tender::text',**date_dims(local('p.posted_at'))},{'payments':C('Payment count'),'amount':M('Posted payment amount','p.amount')},"p.status='posted' AND "+window('p.posted_at'))
add('receivables','Current unpaid invoices','finance',['finance','business'],'sales_invoices (current open invoice balances)','Current unpaid posted invoices; invoice age is not an agreed payment due date. Not a historical receivables snapshot.',I,{'currency':'i.currency::text','warehouse':"coalesce(w.code,'Unassigned')",'age_band':"CASE WHEN i.posted_at>=now()-interval '30 days' THEN '0-30 days' WHEN i.posted_at>=now()-interval '60 days' THEN '31-60 days' WHEN i.posted_at>=now()-interval '90 days' THEN '61-90 days' ELSE 'Over 90 days' END"},{'open_invoices':C('Open invoice count'),'balance':M('Outstanding amount','greatest(i.total-i.amount_paid,0)')},"i.status='posted' AND i.doc_type='invoice' AND i.total>i.amount_paid",snapshot=True)
customer_dims={'segment':"coalesce(nullif(c.customer_kind,''),'Unspecified')",'marketing_opt_in':"CASE WHEN c.marketing_opt_in THEN 'Opted in' ELSE 'Not opted in' END"}
add('registrations','Customer registrations','marketing',['marketing','business'],'customers (registration dates)','Registration counts, not purchasing or marketing attribution. Marketing opt-in is the current recorded preference.', 'public.customers c',{**customer_dims,**date_dims(local('c.created_at'))},{'registrations':C('New registrations')},window('c.created_at'))
add('buyer_activity','Identified customer purchasing activity','marketing',['marketing','business'],'customers joined to posted invoices','One row per identified purchaser in the period; repeat purchase means at least two posted invoices in that period, not long-term loyalty. No identities returned.',"public.customers c JOIN (SELECT customer_id,count(*) n FROM public.sales_invoices WHERE status='posted' AND doc_type='invoice' AND customer_id IS NOT NULL AND "+window('posted_at')+" GROUP BY customer_id) b ON b.customer_id=c.id",customer_dims,{'buyers':C('Identified buyers'),'repeat_buyers':C('Repeat buyers','CASE WHEN b.n>=2 THEN 1 ELSE 0 END'),'single_purchase_buyers':C('Single-purchase buyers','CASE WHEN b.n=1 THEN 1 ELSE 0 END'),'invoices':C('Posted invoices','b.n'),'repeat_share':A('Repeat buyers (%)','CASE WHEN b.n>=2 THEN 100 ELSE 0 END','%')})
stock="public.stock_items s LEFT JOIN public.uoms u ON u.id=s.base_uom_id LEFT JOIN (SELECT l.stock_item_id,sum(l.quantity) FILTER(WHERE w.is_active AND NOT w.is_quarantine) saleable,sum(l.quantity) FILTER(WHERE w.is_active AND w.is_quarantine) quarantine FROM public.stock_levels l JOIN public.warehouses w ON w.id=l.warehouse_id GROUP BY l.stock_item_id) b ON b.stock_item_id=s.id"
stockdims={'oem':'s.oem_part_number','uom':"coalesce(u.code,'Unknown unit')",'availability':"CASE WHEN coalesce(b.saleable,0)<=0 THEN 'Out of stock' WHEN s.reorder_point IS NOT NULL AND b.saleable<=s.reorder_point THEN 'Low stock' ELSE 'Available' END"}
add('stock_catalogue','Business-wide stock availability','stock',['stock','business','operations'],'stock_items + active warehouse stock_levels','One row per registered stock item. Saleable stock excludes quarantine; low stock is positive stock at or below the configured point. Current snapshot, not historic availability.',stock,stockdims,{'items':C('Registered items'),'out_of_stock':C('Out-of-stock items','CASE WHEN coalesce(b.saleable,0)<=0 THEN 1 ELSE 0 END'),'low_stock':C('Low-stock items','CASE WHEN coalesce(b.saleable,0)>0 AND s.reorder_point IS NOT NULL AND b.saleable<=s.reorder_point THEN 1 ELSE 0 END'),'saleable_units':Q('Saleable base units','coalesce(b.saleable,0)'),'quarantine_units':Q('Quarantined base units','coalesce(b.quarantine,0)')},snapshot=True)
levels="public.stock_levels l JOIN public.warehouses w ON w.id=l.warehouse_id JOIN public.stock_items s ON s.id=l.stock_item_id LEFT JOIN public.uoms u ON u.id=s.base_uom_id"
leveldims={'oem':'s.oem_part_number','warehouse':'w.code','uom':"coalesce(u.code,'Unknown unit')",'warehouse_type':"CASE WHEN w.is_quarantine THEN 'Quarantine' ELSE 'Saleable' END"}
add('stock_locations','Recorded stock by warehouse','stock',['stock','business'],'stock_levels + active warehouses','Current recorded balances, not all possible item-location combinations. Zero balances without records are absent. Base units kept separate.',levels,leveldims,{'units':Q('Recorded base units','l.quantity'),'balance_records':C('Balance record count')},'w.is_active',snapshot=True)
add('warehouse_stock','Selected warehouse stock','warehouse',['warehouse'],'stock_levels + selected warehouse','Current recorded balances in the selected warehouse. Missing balance records do not establish zero stock.',levels,leveldims,{'units':Q('Recorded base units','l.quantity'),'balance_records':C('Balance record count')},'w.is_active AND NOT w.is_quarantine AND w.id=p_warehouse',snapshot=True,warehouse=True)
batches="public.stock_batches b JOIN public.stock_items s ON s.id=b.stock_item_id JOIN public.warehouses w ON w.id=b.warehouse_id LEFT JOIN public.uoms u ON u.id=s.base_uom_id"
batchdims={**leveldims,'age_band':"CASE WHEN b.received_at>=now()-interval '30 days' THEN '0-30 days' WHEN b.received_at>=now()-interval '90 days' THEN '31-90 days' WHEN b.received_at>=now()-interval '180 days' THEN '91-180 days' ELSE 'Over 180 days' END"}
for key,title,gate,scopes,wh in [('stock_age','Positive stock batches by age','stock',['stock','business'],False),('warehouse_age','Selected warehouse stock batch age','warehouse',['warehouse'],True)]:
    add(key,title,gate,scopes,'stock_batches (positive current balance)','Current positive stock batches; batch coverage may be incomplete. Age does not prove obsolete inventory.',batches,batchdims,{'batches':C('Positive batch count'),'units':Q('Base units in batches','b.qty_on_hand'),'average_age_days':A('Mean batch age (days)','extract(epoch FROM now()-b.received_at)/86400','days')},'w.is_active AND NOT w.is_quarantine AND b.qty_on_hand>0'+(' AND w.id=p_warehouse' if wh else ''),snapshot=True,warehouse=wh)
po="public.purchase_orders p LEFT JOIN public.suppliers s ON s.id=p.supplier_id LEFT JOIN public.warehouses w ON w.id=p.warehouse_id"
podims={'status':'p.status::text','supplier':"coalesce(s.code,'Unassigned')",'currency':'p.currency::text','warehouse':"coalesce(w.code,'Unassigned')",'blanket':"CASE WHEN p.is_blanket THEN 'Blanket' ELSE 'Standard' END"}
add('purchase_orders','Purchase orders created in period','procurement',['procurement','business'],'purchase_orders + supplier and warehouse codes','Order counts by creation date and current status. Not a historical order-status snapshot.',po,{**podims,**date_dims(local('p.created_at'))},{'orders':C('Order count')},window('p.created_at'))
pol="public.purchase_order_lines l JOIN public.purchase_orders p ON p.id=l.purchase_order_id JOIN public.stock_items i ON i.id=l.stock_item_id LEFT JOIN public.uoms u ON u.id=l.uom_id LEFT JOIN public.suppliers s ON s.id=p.supplier_id LEFT JOIN public.warehouses w ON w.id=p.warehouse_id"
pol_dims={**podims,'oem':'i.oem_part_number','uom':"coalesce(u.code,'Unknown unit')",'currency':'l.currency::text'}
add('purchase_lines','Purchase order line quantities and value','procurement',['procurement','business'],'purchase_order_lines + purchase_orders','Orders created during selected period; status and received quantity are current values. Quantity uses order units, not converted base units. Ordered line value is not actual expenditure.',pol,{**pol_dims,**date_dims(local('p.created_at'))},{'lines':C('Order line count'),'ordered_units':Q('Ordered units','l.qty_ordered'),'received_units':Q('Recorded received units','l.qty_received'),'ordered_value':M('Ordered line value','l.qty_ordered*l.unit_price')},window('p.created_at')+" AND NOT p.is_blanket AND p.status IN ('approved','submitted')")
for key,title,gate,scopes,wh in [('incoming_orders','Current outstanding purchase lines','procurement',['procurement','business'],False),('warehouse_incoming','Selected warehouse outstanding purchase lines','warehouse',['warehouse'],True)]:
    dims={k:v for k,v in pol_dims.items() if not wh or k not in ('currency','supplier')};dims['due_status']="CASE WHEN p.expected_date IS NULL THEN 'No expected date' WHEN p.expected_date<(now() AT TIME ZONE 'Africa/Harare')::date THEN 'Past expected date' ELSE 'Not yet due' END"
    add(key,title,gate,scopes,'purchase_order_lines + approved/submitted non-blanket orders','Current outstanding lines; distinguish approval status and expected dates. Quantities in order units, not converted base units. Submitted is not confirmed incoming stock.',pol,dims,{'lines':C('Outstanding line count'),'remaining_units':Q('Outstanding order units','greatest(l.qty_ordered-l.qty_received,0)')},"NOT p.is_blanket AND p.status IN ('approved','submitted') AND l.qty_ordered>l.qty_received"+(' AND p.warehouse_id=p_warehouse' if wh else ''),snapshot=True,warehouse=wh)
quotes="public.supplier_quotations q LEFT JOIN public.suppliers s ON s.id=q.supplier_id"
qdims={'status':'q.status::text','supplier':"coalesce(s.code,'Unassigned')",'currency':'q.currency::text',**date_dims(local('q.created_at'))}
add('quotations','Supplier quotations created in period','procurement',['procurement','business'],'supplier_quotations + supplier codes','Quotation count by creation date and current status. Does not establish winning supplier.',quotes,qdims,{'quotations':C('Quotation count')},window('q.created_at'))
ql="public.supplier_quotation_lines l JOIN public.supplier_quotations q ON q.id=l.supplier_quotation_id JOIN public.stock_items i ON i.id=l.stock_item_id LEFT JOIN public.uoms u ON u.id=l.uom_id LEFT JOIN public.suppliers s ON s.id=q.supplier_id"
add('quote_prices','Quoted item prices','procurement',['procurement','business'],'supplier_quotation_lines + supplier_quotations','Recorded submitted or approved quotations, not necessarily still valid. Compare like-for-like OEM, currency and order unit; no automatic supplier award.',ql,{**qdims,'currency':'l.currency::text','oem':'i.oem_part_number','uom':"coalesce(u.code,'Unknown unit')",'validity':"CASE WHEN q.valid_until IS NULL THEN 'No validity date' WHEN q.valid_until<(now() AT TIME ZONE 'Africa/Harare')::date THEN 'Expired' ELSE 'Within validity' END"},{'lines':C('Quotation line count'),'average_price':A('Mean quoted unit price','l.unit_price','money',('currency','oem','uom')),'lowest_price':metric('Lowest quoted unit price','l.unit_price','money','min',('currency','oem','uom')),'highest_price':metric('Highest quoted unit price','l.unit_price','money','max',('currency','oem','uom'))},"q.status IN ('submitted','approved') AND "+window('q.created_at'))
add('delivery_queue','Current open delivery queue','logistics',['logistics','business','operations'],'delivery_jobs (pending/dispatched)','Current open jobs; ETA is a current estimate, not an immutable service promise. No individual driver or address data.', 'public.delivery_jobs j',{'status':'j.status::text','eta_status':"CASE WHEN j.eta_at IS NULL THEN 'Missing ETA' WHEN j.eta_at<now() THEN 'Past ETA' ELSE 'Not yet due' END"},{'jobs':C('Open jobs'),'past_eta':C('Past-ETA jobs','CASE WHEN j.eta_at<now() THEN 1 ELSE 0 END'),'without_eta':C('Jobs without ETA','CASE WHEN j.eta_at IS NULL THEN 1 ELSE 0 END')},"j.status IN ('pending','dispatched')",snapshot=True)
end="CASE WHEN j.status='completed' THEN j.completed_at ELSE j.failed_at END"
add('delivery_outcomes','Recorded delivery outcomes','logistics',['logistics','business','operations'],'delivery_jobs (completed/failed)','Terminal jobs by recorded completion/failure date. Completion share excludes open jobs. Duration uses valid dispatch and completion timestamps only.', 'public.delivery_jobs j',{'status':'j.status::text','failure_reason':"coalesce(j.failure_reason_code::text,'Not specified')",**date_dims(local(end))},{'outcomes':C('Terminal job count'),'completed':C('Completed jobs',"CASE WHEN j.status='completed' THEN 1 ELSE 0 END"),'failed':C('Failed jobs',"CASE WHEN j.status='failed' THEN 1 ELSE 0 END"),'completion_share':A('Completion share (%)',"CASE WHEN j.status='completed' THEN 100 ELSE 0 END",'%'),'mean_completion_hours':A('Mean dispatch-to-completion hours',"CASE WHEN j.status='completed' AND j.dispatched_at IS NOT NULL AND j.completed_at>=j.dispatched_at THEN extract(epoch FROM j.completed_at-j.dispatched_at)/3600 END",'hours')},"j.status IN ('completed','failed') AND "+window('('+end+')'))
add('attendance','Recorded workforce attendance events','hr',['hr','business'],'attendance_events (aggregates only)','Event totals, not attendance rates, absences, hours worked or individual performance. No employee identifiers.', 'public.attendance_events a',{'event_type':'a.event_type::text',**date_dims(local('a.occurred_at'))},{'events':C('Recorded events')},window('a.occurred_at'))
add('workforce','Current workforce status','hr',['hr','business'],'employees (status only)','Current workforce register; not historical headcount or individual assessment.', 'public.employees e',{'status':'e.status::text'},{'employees':C('Registered employees')},snapshot=True)
add('fleet','Current fleet status and assignment','fleet',['fleet','business'],'fleet_vehicles (status and assignment flag)','Current statuses and assignment flags; does not establish maintenance due dates, usage, cost or guaranteed dispatch availability.', 'public.fleet_vehicles v',{'status':'v.status::text','assignment':"CASE WHEN v.assigned_driver_user_id IS NULL THEN 'Unassigned' ELSE 'Assigned' END"},{'vehicles':C('Registered vehicles'),'nonretired_unassigned':C('Non-retired unassigned vehicles',"CASE WHEN v.status<>'retired' AND v.assigned_driver_user_id IS NULL THEN 1 ELSE 0 END")},snapshot=True)

cross_module = '--cross-module-intelligence' in sys.argv
quotation_attribution = '--quotation-attribution' in sys.argv or cross_module
customer_quotations = '--customer-quotations' in sys.argv or quotation_attribution
extended = '--extended' in sys.argv or customer_quotations
if extended:
    OUT=ROOT/'supabase/migrations/20261211050419_bi_extended_catalogue.sql'
    docs_where="i.status='posted' AND i.doc_type IN ('invoice','credit_note') AND "+window('i.posted_at')
    add('net_sales','Posted invoices less credit notes','sales',['sales','business','operations'],'sales_invoices (posted invoice and credit-note documents)','Gross invoice and credit-note totals from the selected posting period, not accounting revenue or cash receipts. Returns may relate to older sales. Currency totals remain separate.',I,inv_dims,{'invoices':C('Invoices',"CASE WHEN i.doc_type='invoice' THEN 1 ELSE 0 END"),'credit_notes':C('Credit notes',"CASE WHEN i.doc_type='credit_note' THEN 1 ELSE 0 END"),'gross_total':M('Gross invoice total',"CASE WHEN i.doc_type='invoice' THEN i.total ELSE 0 END"),'credit_total':M('Credit-note total',"CASE WHEN i.doc_type='credit_note' THEN i.total ELSE 0 END"),'net_total':M('Invoices less credit notes',"CASE WHEN i.doc_type='invoice' THEN i.total ELSE -i.total END")},docs_where)
    add('net_item_sales','Physical item sales and returns','sales',['sales','items','business'],'posted invoice and credit-note physical lines','Physical item invoice and credit-note lines posted in the period. Net quantity is not demand or a sales-cohort return rate. Currency and base-unit separation enforced.',lines,line_dims,{'sold_units':Q('Gross sold units',"CASE WHEN i.doc_type='invoice' THEN l.qty_base ELSE 0 END"),'returned_units':Q('Credited physical units',"CASE WHEN i.doc_type='credit_note' THEN l.qty_base ELSE 0 END"),'net_units':Q('Sold less credited units',"CASE WHEN i.doc_type='invoice' THEN l.qty_base ELSE -l.qty_base END"),'gross_revenue':M('Gross item line total',"CASE WHEN i.doc_type='invoice' THEN l.line_total ELSE 0 END"),'credited_revenue':M('Credited item line total',"CASE WHEN i.doc_type='credit_note' THEN l.line_total ELSE 0 END"),'net_revenue':M('Invoice less credit line total',"CASE WHEN i.doc_type='invoice' THEN l.line_total ELSE -l.line_total END")},docs_where+' AND NOT l.is_core_charge AND l.issues_stock')
    add('inventory_cost','Recorded positive batch cost value','finance',['finance','business'],'stock_batches (recorded unit cost and currency)','Current positive active non-quarantine batches at recorded cost, not audited ledger stock valuation. Zero-cost batches are flagged; no currency conversion or estimated cost.',batches,{**batchdims,'currency':'b.currency::text','cost_status':"CASE WHEN b.unit_cost>0 THEN 'Positive recorded cost' ELSE 'Zero or missing cost' END"},{'batches':C('Positive batches'),'costed_units':Q('Units with positive cost',"CASE WHEN b.unit_cost>0 THEN b.qty_on_hand ELSE 0 END"),'unpriced_units':Q('Units without positive cost',"CASE WHEN b.unit_cost>0 THEN 0 ELSE b.qty_on_hand END"),'recorded_value':M('Recorded positive cost value',"CASE WHEN b.unit_cost>0 THEN b.qty_on_hand*b.unit_cost END")},'w.is_active AND NOT w.is_quarantine AND b.qty_on_hand>0',snapshot=True)
    add('item_cost_evidence','Physical item cost capture quality','finance',['finance','business'],'posted physical sales lines, fulfilment and captured cost basis','Recorded cost completeness only. Zero or missing cost and partial fulfilment are flagged; no item margin is inferred because captured cost currency provenance is not explicit.',lines,line_dims,{'physical_lines':C('Physical invoice lines'),'fully_costed_lines':C('Fully fulfilled with positive cost',"CASE WHEN l.qty_fulfilled>=l.qty_base AND l.unit_cost_basis>0 AND l.cost_total_basis>0 THEN 1 ELSE 0 END"),'review_lines':C('Lines requiring cost review',"CASE WHEN l.qty_fulfilled>=l.qty_base AND l.unit_cost_basis>0 AND l.cost_total_basis>0 THEN 0 ELSE 1 END")},line_where)

if customer_quotations:
    OUT=ROOT/'supabase/migrations/20261213100000_bi_customer_quotation_outcomes.sql'
    customer_quotes = """public.pos_quotations q
        LEFT JOIN public.warehouses w ON w.id=q.warehouse_id
        LEFT JOIN private.gtr_quotation_shares share ON share.quotation_id=q.id
        LEFT JOIN public.customers customer ON customer.id=q.customer_id
        LEFT JOIN public.sales_invoices invoice ON invoice.id=q.converted_invoice_id
            AND invoice.status='posted' AND invoice.doc_type='invoice'
        LEFT JOIN LATERAL (
            SELECT sum(l.line_total) AS quoted_total
            FROM public.pos_quotation_lines l WHERE l.quotation_id=q.id
        ) totals ON true"""
    dimensions = {
        'currency': 'q.currency::text',
        'warehouse': "coalesce(w.code,'Unassigned')",
        'status': """CASE WHEN q.status IN ('issued','sent') AND q.valid_until<(now() AT TIME ZONE 'Africa/Harare')::date
            THEN 'expired' ELSE q.status::text END""",
        'account_access': """CASE WHEN share.quotation_id IS NULL THEN 'Never shared'
            WHEN share.revoked_at IS NOT NULL THEN 'Revoked'
            WHEN q.status='cancelled' OR share.customer_id IS DISTINCT FROM q.customer_id
                 OR share.recipient IS DISTINCT FROM customer.profile_id THEN 'Unavailable'
            ELSE 'Shared' END""",
        **date_dims(local('q.created_at')),
    }
    add(
        'customer_quotation_outcomes',
        'Customer quotation outcomes',
        'sales',
        ['sales','business'],
        'POS quotations, account-sharing records and linked posted invoices',
        'Groups quotations by creation date in Harare and shows current outcomes. A conversion to a cart can precede invoicing. Posted invoices measure recorded sales documents. Quote values remain in the original currency.',
        customer_quotes,
        dimensions,
        {
            'quotations': C('Quotation count'),
            'shared_quotations': C('Quotations shared in an account','CASE WHEN share.quotation_id IS NULL THEN 0 ELSE 1 END'),
            'converted_quotations': C('Converted quotations',"CASE WHEN q.status='converted' THEN 1 ELSE 0 END"),
            'posted_invoices': C('Quotations with posted invoices','CASE WHEN invoice.id IS NULL THEN 0 ELSE 1 END'),
            'quoted_total': M('Quoted value','totals.quoted_total'),
        },
        "q.status<>'draft' AND "+window('q.created_at'),
    )

if quotation_attribution:
    OUT=ROOT/'supabase/migrations/20261213102000_bi_quotation_conversation_source.sql'
    quotes = D['customer_quotation_outcomes']
    quotes['relation'] += """ LEFT JOIN private.gtr_quotation_source_threads source
        ON source.quotation_id=q.id AND source.customer_id=q.customer_id
        AND source.customer_user_id=customer.profile_id
        LEFT JOIN public.chat_threads thread ON thread.id=source.thread_id
            AND thread.customer_user_id=source.customer_user_id"""
    quotes['dimensions']['conversation_source'] = """CASE WHEN thread.id IS NULL
        THEN 'No confirmed conversation' ELSE 'Staff-linked parts chat' END"""
    quotes['metrics']['conversation_linked_quotations'] = C(
        'Quotations linked to a parts conversation','CASE WHEN thread.id IS NULL THEN 0 ELSE 1 END')
    quotes['note'] += ' Conversation attribution requires an explicit staff link to the same customer.'

if cross_module:
    OUT=ROOT/'supabase/migrations/20261217121500_bi_cross_module_intelligence.sql'
    add('warehouse_replenishment_demand','Warehouse stock vs demand and replenishment','stock',['stock','procurement','business','operations'],
        'stock_items + saleable stock_levels + 30d physical sales + open approved/submitted purchase_order_lines',
        'Current saleable stock compared against trailing 30-day physical invoiced units and open non-blanket approved/submitted POs. Quantities remain in base stock units and open PO lines remain in order units; review before ordering.',
        """public.stock_items s
        LEFT JOIN public.uoms u ON u.id=s.base_uom_id
        LEFT JOIN (
            SELECT l.stock_item_id, sum(l.quantity) saleable_qty
            FROM public.stock_levels l
            JOIN public.warehouses w ON w.id=l.warehouse_id
            WHERE w.is_active AND NOT w.is_quarantine
            GROUP BY l.stock_item_id
        ) lvl ON lvl.stock_item_id=s.id
        LEFT JOIN (
            SELECT sil.stock_item_id, sum(sil.qty_base) sold_30d
            FROM public.sales_invoice_lines sil
            JOIN public.sales_invoices si ON si.id=sil.invoice_id
            WHERE si.status='posted' AND si.doc_type='invoice'
              AND NOT sil.is_core_charge AND sil.issues_stock
              AND si.posted_at>=now()-interval '30 days'
            GROUP BY sil.stock_item_id
        ) dem ON dem.stock_item_id=s.id
        LEFT JOIN (
            SELECT pol.stock_item_id, sum(greatest(pol.qty_ordered-pol.qty_received,0)) incoming_qty
            FROM public.purchase_order_lines pol
            JOIN public.purchase_orders po ON po.id=pol.purchase_order_id
            WHERE NOT po.is_blanket AND po.status IN ('approved','submitted') AND pol.qty_ordered>pol.qty_received
            GROUP BY pol.stock_item_id
        ) inc ON inc.stock_item_id=s.id""",
        {'oem':'s.oem_part_number','uom':"coalesce(u.code,'Unknown unit')",
         'availability':"CASE WHEN coalesce(lvl.saleable_qty,0)<=0 THEN 'Out of stock' WHEN s.reorder_point IS NOT NULL AND coalesce(lvl.saleable_qty,0)<=s.reorder_point THEN 'Below reorder point' ELSE 'Above reorder point' END",
         'incoming_coverage':"CASE WHEN s.reorder_point IS NULL THEN 'No reorder point' WHEN coalesce(lvl.saleable_qty,0)+coalesce(inc.incoming_qty,0)<=s.reorder_point THEN 'Replenishment gap' ELSE 'Covered by stock and open POs' END"},
        {'items':C('Registered items'),
         'shortfall_items':C('Items at or below reorder point without sufficient incoming',"CASE WHEN s.reorder_point IS NOT NULL AND coalesce(lvl.saleable_qty,0)+coalesce(inc.incoming_qty,0)<=s.reorder_point THEN 1 ELSE 0 END"),
         'saleable_units':Q('Saleable base units','coalesce(lvl.saleable_qty,0)'),
         'incoming_units':Q('Open non-blanket PO units','coalesce(inc.incoming_qty,0)'),
         'recent_30d_units':Q('Last 30d physical invoiced units','coalesce(dem.sold_30d,0)')},
        snapshot=True)
    add('finance_logistics_settlement','Delivery fulfillment and invoice settlement reconciliation','finance',['finance','logistics','business','operations'],
        'delivery_jobs + delivery_notes + posted sales_invoices',
        'Delivery jobs created during the selected window joined to originating posted invoices and current recorded paid balances. Currency totals remain separate and COD/dispatch collection follows posted ledger receipts.',
        """public.delivery_jobs j
        JOIN public.delivery_notes dn ON dn.id=j.delivery_note_id
        JOIN public.sales_invoices i ON i.id=dn.sales_invoice_id
        LEFT JOIN public.warehouses w ON w.id=dn.warehouse_id""",
        {'currency':'i.currency::text','warehouse':"coalesce(w.code,'Unassigned')",
         'delivery_status':'j.status::text',
         'payment_method':"coalesce(i.delivery_payment_method::text,'Standard')",
         'settlement_state':"CASE WHEN i.amount_paid>=i.total THEN 'Fully paid' WHEN i.amount_paid>0 THEN 'Partially paid' ELSE 'Unpaid' END",
         **date_dims(local('j.created_at'))},
        {'jobs':C('Delivery jobs'),
         'settled_jobs':C('Delivery jobs on fully paid invoices',"CASE WHEN i.amount_paid>=i.total THEN 1 ELSE 0 END"),
         'unpaid_completed_jobs':C('Completed deliveries with unpaid invoice balance',"CASE WHEN j.status='completed' AND i.total>i.amount_paid THEN 1 ELSE 0 END"),
         'invoice_total':M('Linked invoice total','i.total'),
         'collected_amount':M('Recorded paid amount','least(i.amount_paid,i.total)'),
         'outstanding_balance':M('Remaining unpaid balance','greatest(i.total-i.amount_paid,0)')},
        f"i.status='posted' AND i.doc_type='invoice' AND {window('j.created_at')}")

def q(s): return "'"+s.replace("'","''")+"'"
def obj(fields): return 'jsonb_build_object('+', '.join(q(k)+', ('+v+')' for k,v in fields.items())+')'
meta={k:{**{x:v for x,v in d.items() if x not in ('relation','where','dimensions','metrics')},'dimensions':list(d['dimensions']),'metrics':{m:{x:v for x,v in s.items() if x!='expr'} for m,s in d['metrics'].items()}} for k,d in D.items()}
parts=['-- GENERATED by scripts/bi/generate.py; do not hand-edit.\n-- Governed semantic datasets: static SQL only, no arbitrary database access.\n',"CREATE OR REPLACE FUNCTION private.bi_catalog_v1() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $bi$ SELECT "+q(json.dumps(meta,separators=(',',':')))+"::jsonb $bi$;\nREVOKE ALL ON FUNCTION private.bi_catalog_v1() FROM PUBLIC,anon,authenticated,service_role;\n", "CREATE OR REPLACE FUNCTION private.bi_rows_v1(p_dataset text,p_from timestamptz,p_to timestamptz,p_warehouse uuid) RETURNS TABLE(dims jsonb,measures jsonb) LANGUAGE plpgsql STABLE SET search_path='' AS $bi$\nBEGIN\n CASE p_dataset\n"]
for k,d in D.items():
    parts.append(f" WHEN {q(k)} THEN RETURN QUERY SELECT {obj(d['dimensions'])}, {obj({m:s['expr'] for m,s in d['metrics'].items()})} FROM {d['relation']} WHERE {d['where']};\n")
parts.append(" ELSE RAISE EXCEPTION 'unknown dataset'; END CASE;\nEND $bi$;\nREVOKE ALL ON FUNCTION private.bi_rows_v1(text,timestamptz,timestamptz,uuid) FROM PUBLIC,anon,authenticated,service_role;\n")
if not extended:
    parts.append((ROOT/'scripts/bi/engine.sql').read_text())
OUT.write_text(''.join(parts))
print(f'{len(D)} datasets; {sum(len(d["metrics"]) for d in D.values())} defined measures; {OUT.name}')
