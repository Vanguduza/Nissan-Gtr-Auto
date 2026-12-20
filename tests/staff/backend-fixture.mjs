/**
 * Loopback-only browser fixture. This file is never imported by product code.
 * It emulates response shapes, not Supabase authorization. Native PostgreSQL
 * smoke tests prove RLS/RPC authority; these tests exercise real browser sign-in,
 * cookies, middleware and recovered screen behavior against synthetic data.
 */
import { createServer } from "node:http";

const host = "127.0.0.1";
const port = 54329;
const origin = `http://${host}:${port}`;
const password = "staff-browser-fixture-only";
const employeeId = "20000000-0000-4000-8000-000000000001";
const runId = "30000000-0000-4000-8000-000000000001";
const lineId = "40000000-0000-4000-8000-000000000001";
const itemId = "50000000-0000-4000-8000-000000000001";
const journalId = "60000000-0000-4000-8000-000000000001";
const wahaConversationId = "80000000-0000-4000-8000-000000000021";
const linkedThreadId = "80000000-0000-4000-8000-000000000024";
const scheduleId = "70000000-0000-4000-8000-000000000001";
const users = ["admin", "finance", "hr", "warehouse", "customer", "empty"].map((name, i) => ({
  id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  email: `${name}@staff-fixture.test`,
  name,
  roles: name === "customer" ? [] : [name === "empty" ? "admin" : name],
  modules: name === "finance" ? ["finance", "hr"] : name === "hr" ? ["hr"] : name === "warehouse" ? ["warehouse"] : [],
}));
const state = new Map();
function fresh(user) {
  return { calls: [], chatWrites: [], returnWrites: [], wahaOwner: null, wahaOwnershipVersion: 1, wahaApprovedText: null, wahaReplyQueued: false, wahaUncertaintyReviewed: false, wahaAutomaticHelp: false, wahaReceiptPreference: false, wahaLink: null, biWorkspace:[], biMonitors:[], phone: "+263771000001", address: "1 Synthetic Road", photo: null,
    funded: false, carousel: [], product: { stock_item_id: itemId, oem_part_number: "FIXTURE-OEM-1", catalog_title: "Nissan service filter", unit_price: 12.5, currency: "USD", qty_saleable: 5, discount_kind: "none", discount_value: 0, discount_description: null, primary_image_path: null, image_count: 0, pin_featured: false, pin_movers: false, pin_newest: false, pin_sort: 0 },
    schedules: user.name === "empty" ? [] : [{ id: scheduleId, pay_frequency: "monthly", cron_expr: "0 6 25 * *", last_run_at: null, next_run_at: "2026-12-25T06:00:00Z", is_active: true, cash_account_code: "1100", currency: "USD", default_exchange_rate: 1, auto_fund: true }],
  };
}
users.forEach((u) => state.set(u.email, fresh(u)));
function authUser(user) {
  return { id: user.id, aud: "authenticated", role: "authenticated", email: user.email,
    email_confirmed_at: "2026-01-01T00:00:00Z", confirmed_at: "2026-01-01T00:00:00Z",
    phone: "", app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { full_name: `Fixture ${user.name}` }, identities: [],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", is_anonymous: false };
}
function session(user) {
  const now = Math.floor(Date.now() / 1000);
  const encoded = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  // A deliberately synthetic token accepted ONLY by this loopback fixture.
  const access_token = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ iss: `${origin}/auth/v1`, sub: user.id, aud: "authenticated", role: "authenticated", email: user.email, iat: now, exp: now + 3600 })}.fixture-only-signature`;
  return { access_token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: `fixture-refresh-${user.name}`, user: authUser(user) };
}
function bearerUser(req) {
  try {
    const jwt = String(req.headers.authorization || "").replace(/^Bearer /i, "");
    if (!jwt.endsWith(".fixture-only-signature")) return null;
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
    return users.find((u) => u.id === claims.sub) || null;
  } catch { return null; }
}
function profile(user) {
  const s = state.get(user.email);
  return { has_employee: user.name !== "empty", employee_id: user.name === "empty" ? null : employeeId,
    employee_code: "GTR-FIXTURE-1", full_name: `Fixture ${user.name}`, email: user.email,
    phone_e164: s.phone, address: s.address, photo_storage_path: s.photo, status: "active",
    hire_date: "2026-01-01", grade_id: null, grade_code: "C1", grade_title: "Staff",
    hr_role_id: null, role_title: user.name === "hr" ? "HR officer" : "Staff officer",
    module_access: user.modules, staff_roles: user.roles, user_id: user.id };
}
function dashboard(user, args) {
  const empty = user.name === "empty";
  const commercial = user.roles.some((r) => ["admin", "finance"].includes(r));
  const finance = commercial;
  const inventory = user.roles.some((r) => ["admin", "warehouse"].includes(r));
  const customers = user.roles.includes("admin");
  const logistics = user.roles.includes("admin");
  return { generated_at: new Date().toISOString(), timezone: "Africa/Harare",
    period: { from: args.p_from, to: args.p_to, previous_from: "2026-09-01T00:00:00Z", previous_to: "2026-10-01T00:00:00Z" },
    staff: { name: `Fixture ${user.name}`, roles: user.roles }, permissions: { commercial, finance, customers, inventory, logistics },
    summary: { sales: commercial ? { order_count: empty ? 0 : 2, by_currency: [{ currency: "USD", invoice_count: empty ? 0 : 2, revenue: empty ? 0 : 125, subtotal: empty ? 0 : 125, average_order_value: empty ? 0 : 62.5 }] } : null,
      previous_sales: commercial ? { order_count: 1, by_currency: [{ currency: "USD", invoice_count: 1, revenue: 100 }] } : null,
      customers: customers ? (empty ? 0 : 3) : null, previous_customers: customers ? 2 : null, new_customers: customers ? (empty ? 0 : 1) : null,
      net_margin_pct: finance && !empty ? 20 : null, previous_net_margin_pct: finance && !empty ? 15 : null },
    sales_trend: commercial && !empty ? [{ date: "2026-11-01", revenue_usd: 125, orders: 2 }] : [],
    payment_mix: finance && !empty ? [{ tender: "cash", payments: 2, amount_usd: 125 }] : [],
    top_products: commercial && !empty ? [{ stock_item_id: itemId, oem: "FIXTURE-OEM-1", description: "Nissan service filter", qty: 5, revenue_usd: 125, image_path: null }] : [],
    customer_segments: customers && !empty ? [{ segment: "cash", customer_count: 3 }] : [],
    recent_orders: finance && !empty ? [{ id: runId, journal_entry_id: journalId, document_number: "INV-FIXTURE-1", customer: "Synthetic customer", total: 125, currency: "USD", amount_paid: 125, fulfillment_mode: "collection", delivery_payment_method: null, state: "paid", posted_at: "2026-11-01T10:00:00Z" }] : [],
    inventory: inventory ? { total_skus: empty ? 0 : 5, out_of_stock: 0, low_stock: 1, in_stock: 4, quarantine: 0, on_hand_qty: empty ? 0 : 15, quarantine_qty: 0 } : {},
    delivery: logistics ? { open_jobs: 0, pending: 0, dispatched: 0, completed: 0, failed: 0 } : {} };
}
const warehouseId='80000000-0000-4000-8000-000000000001';
const otherItemId='50000000-0000-4000-8000-000000000002';
const reportFields={business:['business_health','growth_opportunities','operating_risks','management_priorities'],finance:['profit_explanation','expense_control','cash_collection','finance_actions'],marketing:['customer_mix','retention_opportunities','campaign_ideas','campaign_measurement'],hr:['workforce_overview','attendance_patterns','staffing_review','team_actions'],sales:['sales_movement','order_value','selling_opportunities','sales_actions'],items:['best_sellers','product_mix','range_opportunities','item_actions'],stock:['availability','reorder_review','quarantine_review','stock_actions'],procurement:['order_pipeline','quotation_review','supplier_coverage','buying_actions'],logistics:['delivery_progress','delivery_exceptions','dispatch_priorities','delivery_actions'],fleet:['fleet_availability','vehicle_status','inspection_priorities','fleet_actions']};
function skillEvidence(user,body){const skill=body.skill??body.p_skill,from=body.from??body.p_from,to=body.to??body.p_to;const d=dashboard(user,{p_from:from,p_to:to});const sales={sales:d.summary.sales,previous_sales:d.summary.previous_sales,trend:[{date:'2026-11-01',revenue_usd:100,orders:1},{date:'2026-11-02',revenue_usd:125,orders:2}],top_items:d.top_products};const data={business:d,finance:{income_usd:125,expense_usd:100,net_profit_usd:25,net_margin_pct:20,top_expense_accounts:[{account_name:'Rent',expense_usd:80}],ar_aging:{invoice_aging_buckets:[{currency:'USD',bucket:'0-30',open_amount:15}]}},marketing:{customers:3,new_customers:1,previous_customers:2,segments:d.customer_segments},hr:{workforce_by_status:[{status:'active',employee_count:3}],attendance_by_event:[{event_type:'clock_in',event_count:8}]},sales,items:sales,stock:{inventory:d.inventory},procurement:{active_suppliers:1,orders_by_status:[{status:'draft',currency:'USD',order_count:2}],quotations_by_status:[{status:'received',currency:'USD',quote_count:1}]},logistics:{delivery:{open_jobs:3,pending:2,dispatched:1,completed:4,failed:1}},fleet:{vehicles_by_status:[{status:'active',vehicle_count:2}]}}[skill];return {skill,from,to,data};}
function warehouseEvidence(){const fast={oem:'FIXTURE-OEM-1',description:'Nissan service filter',qty_sold:20,on_hand:2,reorder_point:5,reorder_qty:8,indicative_cover_days:9};const slow={oem:'FIXTURE-OEM-2',description:'Nissan air filter',qty_sold:0,on_hand:7};const plan={...fast,sold_30d:30,sold_previous_30d:10,sold_90d:50,trend_pct:200,trend:'rising',cover_days:2,lead_days:12,lead_samples:3,review_qty:8,seasonal_index:1.8,same_month_last_year:40,same_month_two_years_ago:36,target_month:'2027-01-01',approved_incoming:0,pending_approval:0};return {planning:{history_first_record:'2024-01-01T00:00:00Z',history_eligible_count:2,seasonal_eligible_count:1,lead_eligible_count:1,monthly_units:[{month:'2026-10-01',units:10},{month:'2026-11-01',units:30}],demand_growth:[plan],demand_decline:[],seasonal_watch:[plan],coverage_risk:[plan],purchase_pipeline:[],aged_stock:[]},kpi_set:'stores_forecast_v1',warehouse_id:warehouseId,period_from:'2026-09-01T00:00:00Z',period_to:'2026-12-01T00:00:00Z',abc_class_counts:[{abc_class:'A',sku_count:1},{abc_class:'B',sku_count:2}],tier_a_fast_movers:[fast],tier_c_slow_movers:[],open_forecast_suggestions:[],warehouse_inventory:{on_hand_qty:9,low_stock_count:1},movement:{no_sales_count:1,no_sales_stock:[slow],long_coverage_stock:[],fast_unit_movers:[fast],reorder_candidates:[fast]}};}
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jEnkAAAAASUVORK5CYII=", "base64");

const server = createServer(async (req, res) => {
  const send = (data, status = 200, type = "application/json") => {
    res.writeHead(status, { "content-type": type, "access-control-allow-origin": "http://127.0.0.1:3000", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "cache-control": "no-store" });
    res.end(type === "application/json" ? JSON.stringify(data) : data);
  };
  if (req.method === "OPTIONS") return send(null, 204);
  const url = new URL(req.url || "/", origin);
  let body = {};
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    if (raw && req.headers["content-type"]?.includes("application/json")) body = JSON.parse(raw);
  } catch { return send({ message: "invalid fixture request" }, 400); }
  const user = bearerUser(req);
  if (url.pathname === "/__fixture/health") return send({ scope: "loopback synthetic staff backend" });
  const biMoney={label:'Gross invoice total',unit:'money',reduce:'sum',requires:['currency']},biCount={label:'Invoice count',unit:'count',reduce:'sum',requires:[]},biUnits={label:'Base units',unit:'quantity',reduce:'sum',requires:['uom']};
  const biCatalog=scope=>({version:'bi-v1',datasets:scope==='warehouse'?{warehouse_stock:{label:'Selected warehouse stock',snapshot:true,dimensions:['oem','uom','warehouse'],metrics:{units:biUnits},note:'Current fixture stock'},warehouse_demand:{label:'Selected warehouse demand',snapshot:false,dimensions:['oem','uom','warehouse','month'],metrics:{units:biUnits},note:'Fixture physical demand'}}:{invoices:{label:'Posted sales invoices',snapshot:false,dimensions:['currency','month','warehouse','fulfillment'],metrics:{documents:biCount,gross_total:biMoney},note:'Fixture posted invoices'},payments:{label:'Posted payment entries',snapshot:false,dimensions:['currency','month'],metrics:{amount:{...biMoney,label:'Posted payment amount'}},note:'Fixture posted payments'}}});
  const biResult=(q,scope,from,to)=>{const d=biCatalog(scope).datasets[q.dataset];if(!d)return null;const groups=[...new Set([...(q.group_by||[]),...q.metrics.flatMap(m=>d.metrics[m]?.requires||[])])],metrics=[...q.metrics,...(q.calculate||[]).map(c=>c.id)],metric_definitions={...Object.fromEntries(q.metrics.map(m=>[m,d.metrics[m]])),...Object.fromEntries((q.calculate||[]).map(c=>[c.id,{label:'Fixture calculated result',unit:c.op==='ratio_pct'?'%':'money / count',reduce:'calculated',requires:['currency']}]))};const group=Object.fromEntries(groups.map(g=>[g,g==='currency'?'USD':g==='month'?'2026-12-01':g==='uom'?'EA':g==='oem'?'FIXTURE-OEM-1':g==='warehouse'?'MAIN':'pickup']));const values=Object.fromEntries(metrics.map(m=>[m,m==='gross_total'?300:m==='documents'?2:m==='amount'?200:m==='units'?12:150]));if(groups.includes('month')){const start=new Date(Date.parse(from)+7200000),end=Date.parse(to)+7200000,monthly=[];const cursor=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth(),1));if(cursor.getTime()<start.getTime())cursor.setUTCMonth(cursor.getUTCMonth()+1);for(let i=0;i<100&&cursor.getTime()<end;i++){const next=new Date(cursor);next.setUTCMonth(next.getUTCMonth()+1);if(next.getTime()>end)break;const n=[21,34,52,67,90,88,73,54,39,43,59,100][cursor.getUTCMonth()];monthly.push({group:{...group,month:cursor.toISOString().slice(0,10)},values:Object.fromEntries(metrics.map(m=>[m,n])),source_rows:2,observations:Object.fromEntries(metrics.map(m=>[m,2])),previous_values:null,previous_source_rows:0});cursor.setUTCMonth(cursor.getUTCMonth()+1);}return {version:'bi-v1',dataset:q.dataset,label:d.label,source:'Fixture BI source',note:d.note,snapshot:false,from,to,as_of:to,metrics,metric_definitions,group_by:groups,filters:q.filters||[],having:q.having||[],sort:q.sort||'group',direction:q.direction||'asc',limit:q.limit||25,offset:q.offset||0,total_groups:monthly.length,rows:monthly.slice(q.offset||0,(q.offset||0)+(q.limit||25)),comparison:false,ranking_note:'Fixture monthly grouping'};}return {version:'bi-v1',dataset:q.dataset,label:d.label,source:'Fixture BI source',note:d.note,snapshot:d.snapshot,from,to,as_of:to,metrics,metric_definitions,group_by:groups,required_group_by:[...new Set(q.metrics.flatMap(m=>d.metrics[m]?.requires||[]))],filters:q.filters||[],having:q.having||[],sort:q.sort||'group',direction:q.direction||'asc',limit:q.limit||25,offset:q.offset||0,total_groups:1,rows:[{group,values,source_rows:2,observations:{},previous_values:q.compare?{gross_total:150,documents:1}:null,previous_source_rows:q.compare?1:0}],comparison:!!q.compare,ranking_note:'Fixture grouping'};};
  if (url.pathname === "/__fixture/state") {
    const email = url.searchParams.get("email");
    return send(state.get(email) || {});
  }
  if (url.pathname === "/__fixture/reset" && req.method === "POST") {
    const fixtureUser = users.find((u) => u.email === body.email);
    if (!fixtureUser) return send({ message: "unknown fixture user" }, 400);
    state.set(fixtureUser.email, fresh(fixtureUser));
    return send({ ok: true });
  }
  if (url.pathname === "/__fixture/whatsapp-proof" && req.method === "POST") {
    const customer = state.get("customer@staff-fixture.test");
    if (customer?.wahaLink?.state !== "awaiting_whatsapp") return send({ ok: false }, 409);
    customer.wahaLink.state = "awaiting_confirmation";
    customer.wahaLink.contact_suffix = "0987";
    return send({ ok: true });
  }
  if (url.pathname === "/functions/v1/auth-otp" && body.action === "complete_login") {
    const customer = users.find((entry) => entry.name === "customer" &&
      entry.email === body.email && body.password === password);
    return customer
      ? send({ ok: true, ...session(customer), user_id: customer.id, email: customer.email })
      : send({ ok: false, message: "Invalid login credentials" }, 400);
  }
  if (url.pathname === "/auth/v1/token") {
    const fixtureUser = users.find((u) => (body.email === u.email && body.password === password) || body.refresh_token === `fixture-refresh-${u.name}`);
    return fixtureUser ? send(session(fixtureUser)) : send({ error_code: "invalid_credentials", message: "Invalid login credentials" }, 400);
  }
  if (url.pathname === "/auth/v1/user") return user ? send(authUser(user)) : send({ message: "invalid fixture session" }, 401);
  if (url.pathname === "/auth/v1/logout") return send(null, 204);
  if (url.pathname.startsWith("/storage/v1/")) {
    if (!user) return send({ message: "authentication required" }, 401);
    if (url.pathname.includes("/object/sign/")) return send({ signedURL: `/object/public/employee-photos/fixture.png?token=fixture` });
    if (req.method === "POST") return send({ Key: "employee-photos/fixture", Id: employeeId });
    return send(png, 200, "image/png");
  }
  if (url.pathname === "/functions/v1/storefront-assistant") {
    if (user?.name !== "customer") return send({ error: "authentication required" }, 401);
    if (body.query === "I want to return this part") return send({ matches: [], accountSupport: "returns" });
    if (typeof body.query === "string" && body.query.startsWith("Track my delivery ")) {
      return send({matches:[],accountSupport:"orders",...(body.query==="Track my delivery "+journalId?{delivery:{id:journalId,mode:"dispatch",status:"Dispatched",checkedAt:"2026-12-16T08:00:00Z"}}:{})});
    }
    if (typeof body.query === "string" && (body.query.startsWith("Return status ") || body.query.startsWith("Warranty claim status "))) {
      const warranty=body.query.startsWith("Warranty claim status ");
      return send({matches:[],accountSupport:warranty?"warranty":"returns",...(body.query===(warranty?"Warranty claim status ":"Return status ")+journalId?{caseStatus:{id:journalId,kind:warranty?"warranty":"return",status:warranty?"Open — awaiting review":"Requested — awaiting staff review",updatedAt:"2026-12-15T08:00:00Z",checkedAt:"2026-12-16T08:00:00Z"}}:{})});
    }
    if (body.query === "Submit a warranty claim") return send({matches:[],accountSupport:"warranty"});

    if (body.query === "Please prepare a quote for two bearings") return send({ matches: [], accountSupport: "quotation" });
    if (body.query === "Can I download my quotation?") return send({ matches: [], accountSupport: "quotation_account" });
    if (body.query === "Find a Nissan oil filter") {
      return send({ matches: [{ id: itemId, name: "Assistant candidate title", category: "Filters", fitment: "FITMENT_UNRESOLVED" }] });
    }
    if (typeof body.query === "string" && body.query.startsWith("Check my payment ")) {
      return send({ matches: [], accountSupport: "orders",
        ...(body.query === "Check my payment " + journalId ? { payment: {
          id: journalId, currency: "USD", total: 19, paid: 9, balance: 10, checkedAt: "2026-12-14T07:00:00Z"
        } } : {}) });
    }
    return send({
      matches: [], accountSupport: "orders",
      ...(typeof body.query === "string" && body.query.includes(journalId) ? { order: { id: journalId, status: "Dispatched" } } : {}),
    });
  }
  if (url.pathname === "/functions/v1/render-branded-doc") {
    if (!user) return send({ message: "authentication required" }, 401);
    if (body.kind === "quotation" && (user.name !== "admin" ||
      body.quotationId !== "c0000000-0000-4000-8000-000000000021")) {
      return send({ message: "quotation permission required" }, 403);
    }
    if (body.kind === "customer_quotation" && (user.name !== "customer" ||
      body.quotationId !== "c0000000-0000-4000-8000-000000000021")) {
      return send({ message: "quotation unavailable" }, 404);
    }
    state.get(user.email).calls.push({ name: "render-branded-doc", args: body });
    return send(Buffer.from("%PDF-1.4\n% Synthetic browser download fixture; real renderer has Deno tests.\n%%EOF"), 200, "application/pdf");
  }
  if (['/functions/v1/analytics-insights','/functions/v1/stores-insights'].includes(url.pathname)) {
    if(!user)return send({error:'authentication required'},401);
    const name=url.pathname.split('/').pop();state.get(user.email).calls.push({name,args:body});
    if(body.followup){if(body.followup.question==='Show revenue by currency')return send({answer:{answer:'I ran one analytical query on authorized business records.',next_steps:[],missing_information:[],sources:[{title:'Posted sales invoices',source:'Fixture BI source'}],kind:'verified',analytics:[biResult({dataset:'invoices',metrics:['gross_total']},'sales',body.from,body.to)]},error:null});if(body.followup.question==='Invalid response fixture')return send({answer:null,error:'ai_answer_invalid'});if(body.followup.question==='Unsupported evidence fixture')return send({answer:{answer:'The available specialist queries cannot answer that question reliably.',next_steps:[],missing_information:['More evidence is required.'],sources:[],kind:'unsupported'},error:null});if(body.followup.question.includes('FIXTURE-OEM-1'))return send({answer:{answer:'Part FIXTURE-OEM-1: 2 units currently in the selected warehouse.',next_steps:['Review the item record.'],missing_information:['Current stock snapshot.'],sources:[{title:'Exact OEM part evidence',source:'Authorized exact part-number lookup RPC'}],kind:'verified'},error:null});return send({answer:{answer:'Review the recorded figures before acting.',next_steps:['Check the source records.'],missing_information:['Confirm the latest figures.'],sources:[{title:'Recorded business figures',source:'Fixture specialist RPC'}],kind:'verified'},model:'fixture-only',error:null});}
    if(name==='stores-insights')return send({kpis:warehouseEvidence(),directives:[],narrative:'Review replenishment and promotion candidates.',gemini_used:true,error:null,directive_id:null});
    if(!reportFields[body.skill])return send({error:'unknown fixture specialist'},400);
    return send({evidence:skillEvidence(user,body),report:Object.fromEntries(reportFields[body.skill].map(key=>[key,['Review the recorded figures.']])),analysis:{version:body.skill+'-v1',scope:'Fixture specialist scope',facts:[{title:'Recorded figures',source:'Fixture specialist RPC',limit:'Selected period'}]},narrative:null,error:null,model:null});
  }
  if (url.pathname === "/rest/v1/pos_carts" && user?.name === "customer") {
    return send([{ id: runId, customer_id: "80000000-0000-4000-8000-000000000055", status: "open", channel: "storefront", currency: "USD" }]);
  }
  const otherChatThreadId = "80000000-0000-4000-8000-000000000026";
  if (url.pathname === "/rest/v1/chat_threads" && user?.name === "admin") {
    const thread = { id: linkedThreadId, customer_user_id: users.find((entry) => entry.name === "customer")?.id,
      status: "open", subject: "Earlier website parts request", kind: "parts", assigned_to: null,
      last_message_at: "2026-12-11T07:30:00Z", created_at: "2026-12-11T07:00:00Z" };
    const other = { ...thread, id: otherChatThreadId, subject: "Second customer enquiry", kind: "support",
      customer_user_id: "80000000-0000-4000-8000-000000000028" };
    const requested = url.searchParams.get("id");
    return send([thread, other].filter((row) => !requested || requested === "eq." + row.id));
  }
  if (url.pathname === "/rest/v1/chat_messages" && user?.name === "admin") {
    const requested = url.searchParams.get("thread_id");
    const messages = [{
      id: "80000000-0000-4000-8000-000000000025", thread_id: linkedThreadId,
      body: "Previous verified website enquiry.",
    }, {
      id: "80000000-0000-4000-8000-000000000027", thread_id: otherChatThreadId,
      body: "Second customer's conversation.",
    }];
    return send([...messages.map((row) => ({ ...row, sender_kind: "customer", created_at: "2026-12-11T07:30:00Z" })),
      ...state.get(user.email).chatWrites.map(({ requestId, ...row }) => row)]
      .filter((row) => requested === "eq." + row.thread_id));
  }
  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    const fn = url.pathname.split("/").pop();
    if (fn === "resolve_staff_login_email") return send(users.find((u) => u.email === body.p_identifier)?.email || null);
    if (!user) return send({ message: "authentication required" }, 401);
    const s = state.get(user.email);
    s.calls.push({ name: fn, args: body });
    if (fn === "list_gtr_customer_cases") {
      if(user.name!=="customer")return send([]);
      if(body.p_kind==="warranty")return send([{id:scheduleId,kind:"warranty",status:"open",updated_at:"2026-12-16T08:00:00Z",invoice_id:journalId}]);
      return send(s.returnWrites.filter(r=>r.id).map(r=>({id:r.id,kind:"return",status:"requested",updated_at:"2026-12-16T08:00:00Z",invoice_id:journalId})));
    }
    if (fn === "submit_gtr_customer_return") {
      if(user.name!=="customer"||body.p_invoice_id!==journalId||JSON.stringify(body.p_lines)!==JSON.stringify([{sales_invoice_line_id:lineId,qty:1}]))return send(null);
      const prior=s.returnWrites.find(r=>r.requestId===body.p_request_id);
      if(prior)return send(prior.id??null);
      s.returnWrites.push({requestId:body.p_request_id,id:"90000000-0000-4000-8000-000000000099"});
      return send({message:"Synthetic lost response after return accepted"},503);
    }
    if (fn === "get_gtr_customer_return_write_status")return send(user.name==="customer"?s.returnWrites.find(r=>r.requestId===body.p_request_id)?.id??null:null);
    if (fn === "abandon_gtr_customer_return_write"){
      if(user.name!=="customer")return send(null);
      const prior=s.returnWrites.find(r=>r.requestId===body.p_request_id);
      if(prior?.id)return send({status:"confirmed",case_id:prior.id});
      if(!prior)s.returnWrites.push({requestId:body.p_request_id,id:null});
      return send({status:"abandoned"});
    }
    if (fn === "chat_unread_count") return send(0);
    if (fn === "get_gtr_chat_write_status") {
      if (user.name !== "admin" || body.p_thread_id !== linkedThreadId) return send(null);
      const prior = s.chatWrites.find(row => row.requestId === body.p_request_id && row.thread_id === body.p_thread_id);
      return send(prior?.id ?? null);
    }
    if (fn === "post_gtr_chat_message") {
      if (user.name !== "admin" || body.p_thread_id !== linkedThreadId) return send(null);
      const prior = s.chatWrites.find(row => row.requestId === body.p_request_id);
      if (prior) return send(prior.body === body.p_body && prior.thread_id === body.p_thread_id ? prior.id : null);
      s.chatWrites.push({requestId:body.p_request_id,id:"80000000-0000-4000-8000-000000000029",
        thread_id:body.p_thread_id,body:body.p_body,sender_kind:"staff",sender_user_id:user.id,created_at:"2026-12-15T05:00:00Z"});
      return send({message:"Synthetic lost response after accepted write"},503);
    }
    if (fn === "list_gtr_thread_quotation_candidates") {
      if (user.name !== "admin" || body.p_thread_id !== linkedThreadId) return send([]);
      return send([{ id: "c0000000-0000-4000-8000-000000000021", number: "QT-FIXTURE-21", status: "issued", linked: Boolean(s.threadQuoteLinked) }]);
    }
    if (fn === "link_gtr_thread_quotation") {
      if (user.name !== "admin" || body.p_thread_id !== linkedThreadId ||
          body.p_quotation_id !== "c0000000-0000-4000-8000-000000000021") return send(false);
      s.threadQuoteLinked = true;
      return send(true);
    }
    if (fn === "list_my_gtr_shared_quotations") return send(user.name === "customer" ? [{
      id: "c0000000-0000-4000-8000-000000000021", number: "QT-FIXTURE-21",
      status: "issued", currency: "USD", total: "42.00", valid_until: "2026-12-19",
    }] : []);
    if (fn === "set_gtr_quotation_account_access") return send(user.name === "admin" &&
      body.p_quotation_id === "c0000000-0000-4000-8000-000000000021" && typeof body.p_share === "boolean");
    if (fn === "list_pos_quotations") return send(user.name === "admin" ? [{
      id: "c0000000-0000-4000-8000-000000000021", document_number: "QT-FIXTURE-21",
      status: "issued", currency: "USD", total: 42, line_count: 1,
      valid_until: "2026-12-19", created_at: "2026-12-12T08:00:00Z",
    }] : []);
    if (fn === "prepare_gtr_support_cart_proposal") {
      if (user.name !== "customer" || body.p_cart_id !== runId || body.p_product_id !== itemId ||
        typeof body.p_request_id !== "string") return send(null);
      s.supportCartProposal = {
        proposal_id: body.p_request_id, cart_id: runId, product_id: itemId, title: "Live Nissan oil filter",
        quantity: 1, currency: "USD", unit_price: 12.5, core_charge: 0, subtotal: 12.5,
        expires_at: new Date(Date.now() + 300000).toISOString(),
      };
      return send(s.supportCartProposal);
    }
    if (fn === "confirm_gtr_support_cart_proposal") {
      if (user.name !== "customer" || body.p_proposal_id !== s.supportCartProposal?.proposal_id) return send(null);
      return send({status:"confirmed",line_id:lineId});
    }
    if (fn === "list_public_storefront_products" && body.p_id === itemId) {
      return send([{ stock_item_id: itemId, title: "Live Nissan oil filter", category: "Filters",
        qty_saleable: 5, unit_price: 12.5, currency: "USD", discount_kind: "none",
        discount_value: 0, discount_description: null, image_paths: [] }]);
    }
    if (fn === "get_my_gtr_waha_customer_link") {
      return send(s.wahaLink ? [s.wahaLink] : []);
    }
    if (fn === "list_my_gtr_waha_conversation") {
      return send(s.wahaLink?.state === "linked" ? [
        { occurred_at: "2026-12-11T10:24:00Z", direction: "support", message_text: "Please confirm the vehicle model." },
        { occurred_at: "2026-12-11T10:23:00Z", direction: "customer", message_text: "Could you check an air filter?" },
      ] : []);
    }
    if (fn === "list_my_gtr_waha_messages") {
      return send(s.wahaLink?.state === "linked"
        ? [{ received_at: "2026-12-11T10:23:00Z", message_text: "Could you check an air filter?" }]
        : []);
    }
    if (fn === "start_gtr_waha_customer_link") {
      if (user.name !== "customer") return send([], 200);
      const expires_at = "2026-12-11T13:00:00Z";
      s.wahaLink = { state: "awaiting_whatsapp", expires_at, contact_suffix: null };
      return send([{ code: "GTR LINK 0123456789abcdef0123456789abcdef", expires_at }]);
    }
    if (fn === "confirm_gtr_waha_customer_link") {
      if (s.wahaLink?.state !== "awaiting_confirmation" || body.p_challenge_expires_at !== s.wahaLink.expires_at) return send(false);
      s.wahaLink.state = "linked";
      return send(true);
    }
    if (fn === "get_my_gtr_waha_receipt_preference") return send(s.wahaReceiptPreference);
    if (fn === "set_my_gtr_waha_receipt_preference") {
      if (s.wahaLink?.state !== "linked" || typeof body.p_enabled !== "boolean") return send(false);
      s.wahaReceiptPreference = body.p_enabled;
      return send(true);
    }
    if (fn === "revoke_my_gtr_waha_customer_link") {
      s.wahaLink = null;
      s.wahaReceiptPreference = false;
      return send(true);
    }
    if (fn === "list_gtr_waha_support_conversation_page") {
      if ((body.p_contact_suffix && body.p_contact_suffix !== "0123") ||
        (body.p_assignment === "mine" && s.wahaOwner !== user.id) ||
        (body.p_assignment === "unassigned" && s.wahaOwner)) return send([]);
      return send([{
        id: wahaConversationId, contact_suffix: "0123", last_message_at: "2026-12-11T07:00:00Z",
        assigned_to: s.wahaOwner, ownership_version: s.wahaOwnershipVersion,
      }]);
    }
    if (fn === "get_gtr_customer_service_health") {
      if (user.name === "customer") return send({message:"Chat staff access required"},403);
      return send({
        checked_at:"2026-12-15T08:00:00Z",window_start:"2026-12-14T08:00:00Z",
        first_party:{active_threads:4,unassigned_threads:2,assigned_to_me:1,awaiting_staff_reply:3,opened_24h:2,closed_24h:1},
        first_response_history:{seven_days:{opened_threads:6,customer_threads:4,replied_threads:0,median_reply_seconds:null},thirty_days:{opened_threads:12,customer_threads:9,replied_threads:7,median_reply_seconds:125}},
        whatsapp:body.p_include_whatsapp?{configured_accounts:1,held_accounts:0,inbound_messages_24h:2,awaiting_draft_24h:0,ready_replies:1,overdue_replies:0,uncertain_replies:0,uncertain_receipts:0,expired_receipt_claims:1,overdue_receipt_submissions:2}:null,
      });
    }
    if (fn === "get_gtr_waha_staff_queue_health") {
      return send([{ enabled_accounts: 1, held_accounts: 0, recent_inbound: 2, awaiting_draft: 0, submitted_receipts: 1, uncertain_receipts: 0, expired_pre_admission: 1, overdue_admitted: 2 }]);
    }
    if (fn === "get_gtr_waha_catalogue_coverage") {
      return send([body.p_days === 7
        ? { no_match_conversations: 0, no_match_messages: 0, lookup_unavailable_messages: 0 }
        : { no_match_conversations: 1, no_match_messages: 2, lookup_unavailable_messages: 3 }]);
    }
    if (fn === "list_gtr_waha_catalogue_activity") {
      return send(body.p_days === 7 ? [] : [{
        product_id: "00000000-0000-4000-8000-000000000051", product_title: "Synthetic oil filter",
        conversations: 1, messages: 2,
      }]);
    }
    const wahaDraftId = "80000000-0000-4000-8000-000000000022";
    if (fn === "approve_gtr_waha_support_draft") {
      if (body.p_draft_id !== wahaDraftId || body.p_expected_version !== s.wahaOwnershipVersion ||
        s.wahaOwner !== user.id) return send(false);
      s.wahaApprovedText = body.p_text;
      return send(true);
    }
    if (fn === "get_gtr_waha_automatic_help") return send(s.wahaAutomaticHelp);
    if (fn === "set_gtr_waha_automatic_help") {
      if (user.name !== "admin" || typeof body.p_enabled !== "boolean") return send(false);
      s.wahaAutomaticHelp = body.p_enabled;
      return send(true);
    }
    if (fn === "get_gtr_waha_staff_reply_health") {
      return send([{ ready: Number(s.wahaReplyQueued && !!s.wahaOwner), overdue: 0, uncertain: s.wahaUncertaintyReviewed ? 0 : 1, reviewed_uncertain: Number(s.wahaUncertaintyReviewed) }]);
    }
    if (fn === "queue_gtr_waha_support_reply") {
      if (body.p_draft_id !== wahaDraftId || body.p_expected_version !== s.wahaOwnershipVersion ||
        s.wahaOwner !== user.id || !s.wahaApprovedText) return send(null);
      s.wahaReplyQueued = true;
      return send("80000000-0000-4000-8000-000000000023");
    }
    if (fn === "list_gtr_waha_linked_staff_threads") {
      return send(s.wahaOwner === user.id && body.p_conversation_id === wahaConversationId ? [{
        thread_id: linkedThreadId, topic: "Earlier website parts request", thread_status: "open",
        updated_at: "2026-12-11T07:30:00Z",
      }] : []);
    }
    if (fn === "mark_chat_thread_read") return send(null, 204);
    if (fn === "review_gtr_waha_reply_uncertainty") {
      if (user.name !== "admin" || body.p_draft_id !== "80000000-0000-4000-8000-000000000026" ||
        body.p_evidence_ref !== "evidence:fixture-operator-receipt") return send(false);
      s.wahaUncertaintyReviewed = true;
      return send(true);
    }
    if (fn === "list_gtr_waha_support_messages") {
      return send(body.p_conversation_id === wahaConversationId ? [{
        received_at: "2026-12-11T07:00:00Z", message_text: "Do you stock an oil filter?",
        draft_kind: "catalog", draft_text: "One public product match is ready for review.",
        draft_id: wahaDraftId, approved_text: s.wahaApprovedText,
        reply_status: s.wahaReplyQueued ? (s.wahaOwner ? "queued" : "held") : null,
        approved_at: s.wahaApprovedText ? "2026-12-11T07:05:00Z" : null,
        product_ids: ["00000000-0000-4000-8000-000000000051"],
      }, {
        received_at: "2026-12-11T06:00:00Z", message_text: "Earlier enquiry",
        draft_kind: "handoff", draft_text: "Earlier staff draft", approved_text: "Earlier staff reply",
        draft_id: "80000000-0000-4000-8000-000000000026", approved_at: "2026-12-11T06:05:00Z",
        product_ids: [], reply_status: s.wahaUncertaintyReviewed ? "reviewed" : "uncertain",
      }] : []);
    }
    if (fn === "set_gtr_waha_support_ownership") {
      if (body.p_conversation_id !== wahaConversationId || body.p_expected_version !== s.wahaOwnershipVersion) {
        return send(null);
      }
      s.wahaOwner = body.p_take_over ? user.id : null;
      s.wahaOwnershipVersion += 1;
      return send(s.wahaOwnershipVersion);
    }
    if (fn === "my_module_access") return send(user.modules);
    if (fn === "is_pos_approver") return send(user.roles.includes("admin"));
    if (fn === "get_my_staff_profile") return send(profile(user));
    if (fn === "update_my_staff_profile") {
      if (body.p_phone_e164 !== undefined) s.phone = body.p_phone_e164;
      if (body.p_address !== undefined) s.address = body.p_address;
      if (body.p_photo_storage_path !== undefined) s.photo = body.p_photo_storage_path;
      return send(profile(user));
    }
    if (fn === "list_my_payslip_history") return send(user.name === "empty" ? [] : [{ payroll_line_id: lineId, payroll_run_id: runId, payslip_id: null, period_start: "2026-10-01", period_end: "2026-10-31", document_number: "PAY-FIXTURE-1", run_status: "submitted", currency: "USD", gross_amount: 100, deductions_amount: 20, net_amount: 80, funded: s.funded, storage_bucket: null, storage_path: null, generated_at: null }]);
    if(fn==='list_staff_bi_workspace')return send(s.biWorkspace.filter(x=>x.scope===body.p_scope&&x.kind===body.p_kind&&(x.warehouse_id??null)===(body.p_warehouse_id??null)).map(({payload,...x})=>x));
    if(fn==='save_staff_bi_workspace'){const id=body.p_id||`a1000000-0000-4000-8000-${String(s.biWorkspace.length+1).padStart(12,'0')}`,entry={id,scope:body.p_scope,warehouse_id:body.p_warehouse_id??null,kind:body.p_kind,title:body.p_title,period_from:body.p_from,period_to:body.p_to,payload:body.p_payload,updated_at:new Date().toISOString()};if(body.p_id&&!s.biWorkspace.some(x=>x.id===id))return send({message:'not found'},404);s.biWorkspace=s.biWorkspace.filter(x=>x.id!==id);s.biWorkspace.push(entry);return send(id);}
    if(fn==='get_staff_bi_workspace')return send(s.biWorkspace.find(x=>x.id===body.p_id)||null);
    if(fn==='delete_staff_bi_workspace'){s.biWorkspace=s.biWorkspace.filter(x=>x.id!==body.p_id);return send(true);}
    if(fn==='list_staff_bi_monitors')return send(s.biMonitors.filter(x=>x.scope===body.p_scope));
    if(fn==='create_staff_bi_monitor'){const e=s.biWorkspace.find(x=>x.id===body.p_saved_id);if(!e)return send({message:'saved query not found'},400);const id=`a2000000-0000-4000-8000-${String(s.biMonitors.length+1).padStart(12,'0')}`;s.biMonitors.push({id,title:e.title,scope:e.scope,cadence:body.p_cadence,lookback_days:body.p_days,enabled:true,next_run:'2026-12-12T04:00:00Z',latest:null,notify_sms:false,sms_phone_verified:true,sms_recipient_ready:false,is_exception_monitor:!!body.p_change_metric||!!e.payload.query.having?.length});return send(id);}
    if(fn==='set_staff_bi_monitor_sms'){const e=s.biMonitors.find(x=>x.id===body.p_id);if(!e||!e.is_exception_monitor)return send(false);e.notify_sms=body.p_enabled;e.sms_recipient_ready=body.p_enabled;return send(true);}
    if(fn==='set_staff_bi_monitor_enabled'){const e=s.biMonitors.find(x=>x.id===body.p_id);if(!e)return send(false);e.enabled=body.p_enabled;return send(true);}
    if(fn==='delete_staff_bi_monitor'){s.biMonitors=s.biMonitors.filter(x=>x.id!==body.p_id);return send(true);}
    if(fn==='get_staff_bi_catalog')return send(biCatalog(body.p_scope));
    if(fn==='query_staff_bi')return send(biResult(body.p_query,body.p_scope,body.p_from,body.p_to));
    if(fn==='compare_staff_bi')return send({version:'bi-v1',dataset:'aligned_comparison',label:'Posted sales invoices compared with posted payments',source:'Fixture sales and payments',note:'Fixture aligned comparison',snapshot:false,from:body.p_from,to:body.p_to,as_of:body.p_to,metrics:['left_value','right_value','calculation'],metric_definitions:{left_value:{...biMoney,label:'Invoice total'},right_value:{...biMoney,label:'Payment total'},calculation:{...biMoney,label:'Left minus right',reduce:'calculated'}},group_by:['currency'],required_group_by:['currency'],filters:[],having:[],sort:'group',direction:'asc',limit:100,offset:0,total_groups:1,rows:[{group:{currency:'USD'},values:{left_value:300,right_value:200,calculation:100},left_source_rows:2,right_source_rows:1}],comparison:false,combined:true,left_query:body.p_left,right_query:body.p_right,operation:body.p_operation});
    if (fn === "get_staff_ai_skill_data" || fn === "get_staff_ai_skill_analysis_data") return send(skillEvidence(user,body));
    if (fn === "get_staff_overview_dashboard") return send(dashboard(user, body));
    if (fn === "search_staff_overview") return send([{ kind: "part", id: itemId, label: "Nissan service filter", subtitle: "FIXTURE-OEM-1", destination: "/staff/warehouse/master-stock", filter: "FIXTURE-OEM-1" }]);
    if (fn === "verify_staff_identity") return send({ employee_id: employeeId, full_name: `Fixture ${user.name}`, employee_code: "GTR-FIXTURE-1", role_title: "Staff officer", status: "active" });
    if (fn === "list_payroll_funding_employees") return send(user.name === "empty" ? [] : [{ id: employeeId, employee_code: "GTR-FIXTURE-1", full_name: `Fixture ${user.name}`, status: "active" }]);
    if (fn === "upsert_hr_payslip_schedule") {
      const existing = s.schedules.find((r) => r.pay_frequency === body.p_pay_frequency);
      const row = existing || { id: body.p_pay_frequency === "weekly" ? "70000000-0000-4000-8000-000000000002" : "70000000-0000-4000-8000-000000000003", pay_frequency: body.p_pay_frequency, cash_account_code: "1100", currency: "USD", default_exchange_rate: 1, auto_fund: false };
      for (const [key, value] of Object.entries(body)) if (value !== undefined && value !== null) row[key.replace(/^p_/, "")] = value;
      if (!existing) s.schedules.push(row);
      return send(row.id);
    }
    if (fn === "fund_payroll_lines" || fn === "fund_payroll_run_selected") {
      s.funded = true;
      return send({ payroll_run_id: runId, funded_count: 1, skipped_count: 0, accrual_journal_id: null, payment_journal_id: journalId, total_net: 80, currency: "USD", cash_account_code: "1100", payslip_ids: [] });
    }
    if (fn === "list_staff_product_pages") return send(user.name === "empty" ? [] : (body.p_query==='FIXTURE-OEM-2'||body.p_query===otherItemId)?[{...s.product,stock_item_id:otherItemId,oem_part_number:"FIXTURE-OEM-2",catalog_title:"Nissan air filter",qty_saleable:7}]:[s.product]);
    if (fn === "upsert_staff_product_page") {
      for (const key of ["unit_price", "discount_kind", "discount_value", "discount_description", "pin_featured", "pin_movers", "pin_newest", "pin_sort"]) s.product[key] = body[`p_${key}`];
      return send(itemId);
    }
    if (["list_staff_home_carousel", "list_storefront_home_carousel", "list_storefront_home_rails"].includes(fn)) return send([]);
    if (fn === "list_staff_storefront_campaigns") return send(s.campaigns || []);
    if (fn === "save_staff_storefront_campaign") {
      s.campaigns = s.campaigns || [];
      const row = { id: body.p_id || "80000000-0000-4000-8000-000000000001", title: body.p_title, subtitle: body.p_subtitle || "", stock_item_id: body.p_stock_item_id, target_model: body.p_model || null, starts_at: body.p_start, ends_at: body.p_end, display_order: body.p_order ?? 0, enabled: Boolean(body.p_enabled) };
      const idx = s.campaigns.findIndex((c) => c.id === row.id);
      if (idx >= 0) s.campaigns[idx] = row; else s.campaigns.push(row);
      return send(row.id);
    }
    if (fn === "list_customer_vehicle_master") return send([
      { id: "VM-navara-d23", make: "nissan", model_family: "Navara", model_variant: "Nissan Navara", chassis_code: "D23", engine_code: "YS23DDTT", production_year: 2020, vin_prefix: "MNT" },
      { id: "VM-xtrail-t32", make: "nissan", model_family: "X-Trail", model_variant: "Nissan X-Trail", chassis_code: "T32", engine_code: "QR25DE", production_year: 2019, vin_prefix: "JN1" },
    ]);
    if (fn === "get_staff_storefront_product_content") return send({ description: "", specifications: [], installation_notes: "", video_url: null, published: false });
    if (fn === "save_staff_storefront_product_content") return send(true);
    if (fn === "get_storefront_product_content") return send(null);
    if (fn === "set_storefront_home_carousel") {
      s.carousel = body.p_rank == null ? [] : [{ stock_item_id: body.p_stock_item_id, home_carousel_rank: body.p_rank, home_carousel_caption: body.p_caption, stock_items: { description: s.product.catalog_title } }];
      return send(null);
    }
    if (fn === "list_my_approvals") return send([]);
    if (fn === "list_my_open_pos_till_sessions") return send([]);
    if (fn === "get_my_open_pos_till_session") return send(null);
    if (fn === "list_pos_popular_spares" || fn === "list_pos_popular_spares_at_warehouse") return send([]);
    if (fn === "list_pos_popular_pins") return send([]);
    if (fn === "list_pos_hidden_bestsellers") return send([]);
    if (fn === "list_public_collection_warehouses") return send([
      { id: warehouseId, code: "MAIN", name: "Shop Stock", is_remote: false, collection_point: "Shop counter (main store)" },
      { id: "90000000-0000-4000-8000-000000000099", code: "WH2", name: "Warehouse", is_remote: true, collection_point: "Warehouse collection point" },
    ]);
    if (fn === "list_public_item_collection_stock") {
      const ids = Array.isArray(body.p_stock_item_ids) ? body.p_stock_item_ids : [];
      return send(ids.flatMap((id) => [
        { stock_item_id: id, warehouse_id: warehouseId, warehouse_code: "MAIN", warehouse_name: "Shop Stock", is_remote: false, collection_point: "Shop counter (main store)", qty_available: 10 },
        { stock_item_id: id, warehouse_id: "90000000-0000-4000-8000-000000000099", warehouse_code: "WH2", warehouse_name: "Warehouse", is_remote: true, collection_point: "Warehouse collection point", qty_available: 0 },
      ]));
    }
    if (fn === "set_customer_cart_warehouse") return send(body.p_warehouse_id);
    if (fn === "quote_guest_cart_at_warehouse" || fn === "checkout_guest_cart_at_warehouse") return send({ lines: [], total: 0, currency: "USD", pickup_location: "Shop Stock" });
    if (fn === "get_my_pos_approver_status") {
      const ok = user.roles.includes("admin");
      return send({ is_approver: ok, source: ok ? "admin_role" : null });
    }
    return send({ message: `unimplemented browser fixture RPC: ${fn}` }, 400);
  }
  if (url.pathname.startsWith("/rest/v1/")) {
    const table = url.pathname.split("/").pop();
    if (!user) return send([], 200);
    const s = state.get(user.email);
    if (table === "sales_invoices" && user.name==="customer") return send([{id:journalId,doc_type:"invoice",document_number:"INV-CASE-FIXTURE",status:"posted",currency:"USD",total:25,created_at:"2026-12-15T08:00:00Z"}]);
    if (table === "sales_invoice_lines" && user.name==="customer") return send([{id:lineId,invoice_id:journalId,stock_item_id:itemId,uom_id:"90000000-0000-4000-8000-000000000002",qty:2,qty_base:4,qty_fulfilled:2,unit_price:12.5,is_core_charge:false,issues_stock:true,stock_items:{description:"Fixture return part"}}]);
    if (table === "profiles") return send({ id: user.id, is_staff: user.name !== "customer", must_change_password: false });
    if (table === "customers" && user.name === "customer") return send([{ id: "80000000-0000-4000-8000-000000000055", profile_id: user.id, display_name: "Fixture Customer", email: user.email }]);
    if (table === "staff_roles") return send(user.roles.map((role) => ({ role })));
    if (table === "payroll_runs") return send(user.name === "empty" ? [] : [{ id: runId, document_number: "PAY-FIXTURE-1", period_start: "2026-10-01", period_end: "2026-10-31", currency: "USD", total_net: 80, status: "submitted" }]);
    if (table === "payroll_lines") return send(user.name === "empty" ? [] : [{ id: lineId, employee_id: employeeId, gross_amount: 100, deductions_amount: 20, net_amount: 80, currency: "USD", payroll_run_id: runId, funded_at: s.funded ? new Date().toISOString() : null, payment_journal_id: s.funded ? journalId : null }]);
    if (table === "payroll_deduction_lines") return send([{ id: itemId, payroll_line_id: lineId, label: "Advance", amount: 20 }]);
    if (table === "hr_payslip_schedules") return send(s.schedules);
    if (table === "warehouses") return send([
      { id: warehouseId, code: "MAIN", name: "Shop Stock", role_code: "WH1", is_remote: false, collection_point: "Shop counter (main store)" },
      { id: "90000000-0000-4000-8000-000000000099", code: "WH2", name: "Warehouse", role_code: "WH2", is_remote: true, collection_point: "Warehouse collection point" },
    ]);
    if (table === "suppliers") return send([{id:"90000000-0000-4000-8000-000000000001",code:"FIX",name:"Fixture supplier",default_currency:"USD"}]);
    if (table === "stock_items") return send([{id:itemId,oem_part_number:"FIXTURE-OEM-1",description:"Nissan service filter",base_uom_id:"90000000-0000-4000-8000-000000000002"}]);
    if (table === "stock_item_shop_merch") return send(s.carousel);
    return send([]);
  }
  send({ message: "fixture route not found" }, 404);
});
server.listen(port, host, () => console.log(`Synthetic staff browser backend: ${origin}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
