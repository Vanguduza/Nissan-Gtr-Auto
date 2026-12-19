import { expect, test, type Page, type TestInfo } from "@playwright/test";

// Synthetic loopback backend only. Native SQL smokes validate authorization.
const backend = "http://127.0.0.1:54329";
const employeeId = "20000000-0000-4000-8000-000000000001";
const lineId = "40000000-0000-4000-8000-000000000001";
const browserErrors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(error.message));
});
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page) || [], "screen must not raise an unhandled browser error").toEqual([]);
});

async function login(page: Page, role = "admin", path = "/staff") {
  await page.request.post(`${backend}/__fixture/reset`, { data: { email: `${role}@staff-fixture.test` } });
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  const loginLabel = path.startsWith("/account") ? "Email" : "Emp # / email / phone";
  await page.getByLabel(loginLabel, { exact: true }).fill(`${role}@staff-fixture.test`);
  await page.getByLabel("Password", { exact: true }).fill("staff-browser-fixture-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === (role === "customer" ? "/account" : path), { timeout: 45_000 });
  await expect.poll(async () => (await page.context().cookies()).some((c) => c.name.includes("auth-token"))).toBe(true);
}

async function fixtureState(page: Page, role = "admin") {
  return (await page.request.get(`${backend}/__fixture/state?email=${encodeURIComponent(`${role}@staff-fixture.test`)}`)).json();
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}

test("admin overview renders live response metrics, bounded search and date validation", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page);
  await expect(page.getByRole("region", { name: "Overview KPIs" })).toContainText("$125.00");
  const reports = page.getByRole("region", { name: "Detailed business reports" });
  await expect(reports.getByRole("link", { name: /Recent Orders/ })).toBeVisible();
  await expect(reports.getByRole("link")).toHaveCount(5);
  await expect(page.getByRole("link", { name: "INV-FIXTURE-1", exact: true })).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Sales revenue trend in USD equivalent" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Staff overview navigation" })).toBeVisible();
  await screenshot(page, info, "staff-overview-desktop");
  const from = await page.getByLabel("From", { exact: true }).inputValue();
  const to = await page.getByLabel("To", { exact: true }).inputValue();
  await reports.getByRole("link", { name: /Recent Orders/ }).click();
  await expect(page).toHaveURL(url => url.pathname === "/staff/overview/recent-orders" && url.searchParams.get("from") === from && url.searchParams.get("to") === to);
  await expect(page.getByRole("link", { name: "INV-FIXTURE-1", exact: true })).toHaveAttribute("href", "/staff/finance/transactions/60000000-0000-4000-8000-000000000001");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(from);
  await expect(page.getByLabel("To", { exact: true })).toHaveValue(to);
  await screenshot(page, info, "staff-overview-recent-orders-detail");
  await page.getByRole("link", { name: /Back to overview/ }).click();
  await expect(page).toHaveURL(url => url.pathname === "/staff");
  await page.getByLabel("Search Nissan GTR Auto staff records").fill("filter");
  const result = page.getByRole("listbox", { name: "Staff search results" }).getByRole("link", { name: /Nissan service filter/ });
  await expect(result).toHaveAttribute("href", /\/staff\/warehouse\/master-stock\?overview_q=FIXTURE-OEM-1/);
  await page.getByLabel("From", { exact: true }).fill("2026-12-31");
  await page.getByLabel("To", { exact: true }).fill("2026-01-01");
  await expect(page.getByRole("alert").filter({ hasText: "End date must be on or after start date" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("empty overview communicates missing activity without invented metrics", async ({ page }, info) => {
  await login(page, "empty");
  await expect(page.getByText("No sales in this period", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Overview KPIs" })).toContainText("$0.00");
  await screenshot(page, info, "staff-overview-empty");
  await page.getByRole("region", { name: "Detailed business reports" }).getByRole("link", { name: /Recent Orders/ }).click();
  await expect(page.getByText("No posted orders in this period.", { exact: true })).toBeVisible();
});

test("My Account edits own contacts, uploads a photo and requests an ID download", async ({ page }, info) => {
  await login(page, "admin", "/staff/account");
  await expect(page.getByRole("heading", { name: "Identity", exact: true })).toBeVisible();
  await expect(page.getByText("Unfunded · submitted", { exact: true })).toBeVisible();
  await page.getByLabel("Phone (E.164)", { exact: true }).fill("+263771000099");
  await page.getByRole("textbox", { name: "Address", exact: true }).fill("99 Synthetic Avenue");
  await page.getByRole("button", { name: "Save details", exact: true }).click();
  await expect(page.getByText("Profile saved.", { exact: true })).toBeVisible();
  const stored = await fixtureState(page);
  expect(stored.phone).toBe("+263771000099");
  expect(stored.address).toBe("99 Synthetic Avenue");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jEnkAAAAASUVORK5CYII=", "base64");
  await page.locator('input[type="file"]').setInputFiles({ name: "portrait.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Photo uploaded.", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Your staff photo" })).toBeVisible();
  expect((await fixtureState(page)).photo).toMatch(new RegExp(`^${employeeId}/portrait-.*\\.png$`));
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download ID card", exact: true }).click();
  expect((await download).suggestedFilename()).toContain(".pdf");
  await expect(page.getByText("ID card PDF downloaded (CR80).", { exact: true })).toBeVisible();
  await screenshot(page, info, "staff-account-desktop");
});

test("unlinked staff account shows onboarding and payslip empty states", async ({ page }, info) => {
  await login(page, "empty", "/staff/account");
  await expect(page.getByText(/No employee record is linked to this login/)).toBeVisible();
  await expect(page.getByText("No payslips yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download ID card", exact: true })).toHaveCount(0);
  await screenshot(page, info, "staff-account-empty");
});

test("finance records selected-line funding and saves explicit schedule terms", async ({ page }, info) => {
  await login(page, "finance", "/staff/hr/payroll");
  await expect(page.getByRole("heading", { name: "Payroll & payslips", exact: true })).toBeVisible();
  await page.getByLabel("Select GTR-FIXTURE-1", { exact: true }).check();
  await page.getByRole("button", { name: "Fund selected (1)", exact: true }).click();
  await expect(page.getByText("No unfunded payroll lines visible.", { exact: true })).toBeVisible();
  const funded = (await fixtureState(page, "finance")).calls.find((c: { name: string }) => c.name === "fund_payroll_lines");
  expect(funded.args.p_payroll_line_ids).toEqual([lineId]);
  expect(funded.args.p_cash_account_code).toBe("1100");
  await page.getByRole("combobox", { name: "Currency", exact: true }).selectOption("ZIG");
  await page.getByLabel("Exchange rate", { exact: true }).fill("2");
  await page.getByLabel("Next run date (06:00 UTC)", { exact: true }).fill("2026-12-25");
  await page.getByRole("button", { name: "Save schedule", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Schedule saved");
  expect((await page.getByRole("checkbox", { name: "Active", exact: true }).boundingBox())?.width).toBeLessThan(25);
  const saved = (await fixtureState(page, "finance")).calls.findLast((c: { name: string }) => c.name === "upsert_hr_payslip_schedule");
  expect(saved.args.p_currency).toBe("ZIG");
  expect(saved.args.p_default_exchange_rate).toBe(2);
  expect(saved.args.p_next_run_at).toBe("2026-12-25T06:00:00.000Z");
  await screenshot(page, info, "staff-payroll-finance");
  await page.goto("/staff/hr");
  await expect(page.getByRole("heading", { name: "Access denied", exact: true })).toBeVisible();
});

test("HR cannot fund or edit an automatic schedule and can prepare an unfunded schedule", async ({ page }, info) => {
  await login(page, "hr", "/staff/hr/payroll");
  await expect(page.getByRole("button", { name: "Fund entire run", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Cash CoA", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save schedule", exact: true })).toBeDisabled();
  await expect(page.getByText(/Finance approval is required to change this automatically funded schedule/)).toBeVisible();
  await page.getByRole("combobox", { name: "Frequency", exact: true }).selectOption("weekly");
  await expect(page.getByRole("button", { name: "Save schedule", exact: true })).toBeEnabled();
  await page.getByLabel("Next run date (06:00 UTC)", { exact: true }).fill("2026-12-07");
  await page.getByRole("button", { name: "Save schedule", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Schedule saved");
  const calls = (await fixtureState(page, "hr")).calls;
  expect(calls.some((c: { name: string }) => c.name.startsWith("fund_payroll"))).toBe(false);
  const saved = calls.findLast((c: { name: string }) => c.name === "upsert_hr_payslip_schedule");
  expect(saved.args.p_pay_frequency).toBe("weekly");
  for (const key of ["p_cash_account_code", "p_currency", "p_default_exchange_rate", "p_auto_fund"]) expect(saved.args).not.toHaveProperty(key);
  await screenshot(page, info, "staff-payroll-hr");
});

test("independent merchandising pins preserve the existing home carousel controls", async ({ page }, info) => {
  await login(page, "admin", "/staff/crm/product-pages");
  await expect(page.getByText("Nissan service filter", { exact: true }).first()).toBeVisible();
  await page.getByLabel("Target model (optional)").fill("Nav");
  await expect(page.getByRole("listbox", { name: "Model suggestions" }).getByRole("option", { name: /Nissan Navara/ })).toBeVisible();
  await page.getByLabel("Product on promotion").fill("service");
  await expect(page.getByRole("listbox", { name: "Product suggestions" }).getByRole("option", { name: /Nissan service filter/ })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/\/staff\/crm\/product-pages\//);
  await page.getByLabel("Pin to Featured products", { exact: true }).check();
  expect((await page.getByRole("checkbox", { name: "Pin to Featured products", exact: true }).boundingBox())?.width).toBeLessThan(25);
  await page.getByLabel("Pin to Newest additions", { exact: true }).check();
  await expect(page.getByLabel("Pin to Fast movers", { exact: true })).not.toBeChecked();
  await page.getByLabel("Pin sort (lower = earlier among pins)", { exact: true }).fill("8");
  await page.getByRole("button", { name: "Save merchandising", exact: true }).click();
  await expect(page.getByText(/Saved price, discount, and home-rail pins/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Home page carousel", exact: true })).toBeVisible();
  const stored = await fixtureState(page);
  expect(stored.product).toMatchObject({ pin_featured: true, pin_movers: false, pin_newest: true, pin_sort: 8 });
  expect(stored.calls.some((c: { name: string }) => c.name === "set_storefront_home_carousel")).toBe(false);
  await page.getByRole("combobox", { name: "Position", exact: true }).selectOption("3");
  await page.getByRole("button", { name: "Save carousel", exact: true }).click();
  await expect(page.getByText(/Home carousel updated \(position 3\)/)).toBeVisible();
  const afterCarousel = await fixtureState(page);
  expect(afterCarousel.carousel[0].home_carousel_rank).toBe(3);
  expect(afterCarousel.product).toMatchObject({ pin_featured: true, pin_movers: false, pin_newest: true, pin_sort: 8 });
  await screenshot(page, info, "staff-product-pages-pins-and-carousel");
});

test("warehouse overview suppresses finance metrics and direct payroll access is denied", async ({ page }) => {
  await login(page, "warehouse");
  await expect(page.getByText("On Hand", { exact: true })).toBeVisible();
  await expect(page.getByText("Total Revenue", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Staff overview navigation" }).getByRole("link", { name: "Finance", exact: true })).toHaveCount(0);
  await page.goto("/staff/hr/payroll");
  await expect(page.getByRole("heading", { name: "Access denied", exact: true })).toBeVisible();
});

test("identity verification uses protected normal login and presents only minimal identity", async ({ page }, info) => {
  const path = `/staff/verify/${employeeId}`;
  await page.goto(path);
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === path);
  await login(page, "admin", path);
  await expect(page.getByRole("heading", { name: "Staff identity", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fixture admin", exact: true })).toBeVisible();
  await expect(page.getByText(/Access still requires the employee’s own sign-in/)).toBeVisible();
  await expect(page.getByText("+263771000001", { exact: true })).toHaveCount(0);
  await expect(page.getByText("1 Synthetic Road", { exact: true })).toHaveCount(0);
  await screenshot(page, info, "staff-identity-verification");
});

test("customer session is rejected by middleware before staff content appears", async ({ page }) => {
  await login(page, "customer");
  await page.goto("/staff/account");
  await expect(page).toHaveURL((url) => url.pathname === "/account" && url.searchParams.get("notice") === "staff-only");
  await expect(page.getByRole("heading", { name: "Identity", exact: true })).toHaveCount(0);
});

test("overview and My Account fit phone viewport", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await expect(page.getByRole("region", { name: "Overview KPIs" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  for (const locator of [page.getByRole("heading", { level: 1 }), page.getByLabel("To", { exact: true }), page.getByRole("img", { name: "Sales revenue trend in USD equivalent" })]) {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }
  await expect(page.getByRole("link", { name: "My Account", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await screenshot(page, info, "staff-overview-phone");
  await page.goto("/staff/account");
  await expect(page.getByRole("heading", { name: "Identity", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect((await page.getByRole("textbox", { name: "Address", exact: true }).boundingBox())?.width).toBeGreaterThan(200);
  await screenshot(page, info, "staff-account-phone");
});

test('all ten specialists render their own report structure and scoped follow-up',async({page},info)=>{
 await login(page,'admin','/staff/intelligence');
 const cases=[['Business intelligence','Business health'],['Marketing & CRM','Customer segments'],['Finance','Profit and loss'],['Human resources','Recorded attendance events'],['Sales','Sales movement'],['Item performance','Best-selling items by revenue'],['Stock management','Stock availability'],['Procurement','Purchase order pipeline'],['Logistics','Delivery workflow'],['Fleet','Vehicle availability and status']];
 for(const [name,heading] of cases){await page.getByRole('button',{name:new RegExp('^'+name.replace('&','&'))}).first().click();await page.getByRole('button',{name:'Run specialist analysis',exact:true}).click();await expect(page.getByRole('heading',{name:heading,exact:true})).toBeVisible();await expect(page.getByRole('region',{name:'Ask this specialist'})).toBeVisible();await expect(page.getByText('Review the recorded figures.',{exact:true}).first()).toBeVisible();await expect(page.getByRole('heading',{name:'Evidence and calculation definitions',exact:true})).toBeVisible();}
 await page.getByLabel('Your question').fill('What should we review first?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Check the source records.',{exact:true})).toBeVisible();await page.getByLabel('Your question').fill('What information is missing?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Check the source records.',{exact:true})).toHaveCount(2);const calls=(await fixtureState(page)).calls.filter((c:{name:string,args:{followup?:unknown}})=>c.name==='analytics-insights'&&c.args.followup);expect(calls.at(-1).args.skill).toBe('fleet');expect(calls.at(-1).args.followup.previous_questions).toEqual(['What should we review first?']);expect(calls.at(-1).args).not.toHaveProperty('evidence');
 await page.getByText('Evidence sources',{exact:true}).first().click();await expect(page.getByText('Recorded business figures: Fixture specialist RPC',{exact:true}).first()).toBeVisible();await page.getByLabel('Your question').fill('Unsupported evidence fixture');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Evidence unavailable',{exact:true})).toBeVisible();await page.getByLabel('Your question').fill('Invalid response fixture');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByRole('region',{name:'Ask this specialist'}).getByRole('alert')).toContainText('could not return a readable answer');await page.getByRole('button',{name:'Clear conversation'}).click();await expect(page.getByText('Check the source records.',{exact:true})).toHaveCount(0);await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await screenshot(page,info,'specialist-fleet-mobile');
});

test('warehouse actions preselect exact products without automatically saving orders or discounts',async({page},info)=>{
 await login(page,'admin','/staff/warehouse/insights');const demand=page.getByRole('region',{name:'WhatsApp catalogue demand'});await expect(demand.getByText('Synthetic oil filter',{exact:true})).toBeVisible();await expect(demand.getByText('Messages affected by lookup failures',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Run insights',exact:true}).click();await expect(page.getByRole('heading',{name:'Warehouse stock decisions',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Demand is increasing',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Prepare for seasonal changes',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Check incoming orders before purchasing',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'Review purchase quantity',exact:true})).toHaveAttribute('href',/insight_qty=8/);await expect(page.getByText('No posted sales in this period; stock is currently on hand.',{exact:false})).toBeVisible();await screenshot(page,info,'warehouse-report-desktop');await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await screenshot(page,info,'warehouse-report-mobile');await page.getByLabel('Your question').fill('Which item should we reorder?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Check the source records.',{exact:true})).toBeVisible();const follow=(await fixtureState(page)).calls.find((c:{name:string,args:{followup?:unknown}})=>c.name==='stores-insights'&&c.args.followup);expect(follow.args.warehouse_id).toBe('80000000-0000-4000-8000-000000000001');expect(follow.args.from).toBe('2026-09-01T00:00:00Z');await page.getByLabel('Your question').fill('How much stock for part number \"FIXTURE-OEM-1\"?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Part FIXTURE-OEM-1: 2 units currently in the selected warehouse.',{exact:true})).toBeVisible();await page.getByText('Evidence sources',{exact:true}).last().click();await expect(page.getByText('Exact OEM part evidence: Authorized exact part-number lookup RPC',{exact:true})).toBeVisible();
 await page.getByRole('link',{name:'Add to purchase list',exact:true}).click();await expect(page.getByLabel('Search part',{exact:true})).toHaveValue('FIXTURE-OEM-1');await expect(page.getByLabel('Qty',{exact:true})).toHaveValue('8');await expect(page.getByLabel('Quoted unit price',{exact:true})).toHaveValue('');await expect(page.getByText(/Stock insight selected/)).toBeVisible();await page.getByLabel('Quoted unit price',{exact:true}).fill('5');await page.getByRole('button',{name:'Add line',exact:true}).click();await expect(page.getByRole('row').filter({hasText:'FIXTURE-OEM-1'})).toContainText('8');
 await page.goto('/staff/warehouse/insights');await page.getByRole('button',{name:'Run insights',exact:true}).click();await page.getByRole('link',{name:'Review discount',exact:true}).click();await expect(page.getByText(/Stock insight selected/)).toBeVisible();await expect(page.getByRole('heading',{name:'Edit · FIXTURE-OEM-2',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'Discount type',exact:true})).toHaveValue('none');await expect(page.getByText('Nissan air filter',{exact:true}).first()).toBeVisible();const calls=(await fixtureState(page)).calls;expect(calls.some((c:{name:string})=>['create_purchase_list_orders','upsert_staff_product_page'].includes(c.name))).toBe(false);
});

test('composable BI explorer calculates, filters, aligns and exports authorized datasets',async({page},info)=>{
 await login(page,'admin','/staff/intelligence');await page.getByRole('button',{name:/^Business intelligence/}).first().click();await page.getByRole('button',{name:'Open data explorer',exact:true}).click();await expect(page.getByLabel('Dataset',{exact:true})).toHaveValue('invoices');await page.getByLabel('Gross invoice total',{exact:true}).check();await expect(page.getByLabel('Currency (required unit group)',{exact:true})).toBeChecked();await page.getByRole('button',{name:'Add dimension filter',exact:true}).click();await page.getByLabel('Field 1',{exact:true}).selectOption('currency');await page.getByLabel('Filter value 1',{exact:true}).fill('USD');await page.getByRole('button',{name:'Add calculation',exact:true}).click();await page.getByLabel('First measure 1',{exact:true}).selectOption('gross_total');await page.getByLabel('Calculation 1',{exact:true}).selectOption('ratio');await page.getByLabel('Second measure 1',{exact:true}).selectOption('documents');await page.getByRole('button',{name:'Run custom query',exact:true}).click();await expect(page.getByRole('heading',{name:'Posted sales invoices',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'300 USD',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'150 money / count',exact:true})).toBeVisible();
 const query=(await fixtureState(page)).calls.filter((c:{name:string})=>c.name==='query_staff_bi').at(-1).args;expect(query.p_scope).toBe('business');expect(query.p_query.metrics).toEqual(['documents','gross_total']);expect(query.p_query.filters).toEqual([{field:'currency',op:'eq',value:'USD'}]);expect(query.p_query.calculate).toEqual([{id:'calc_1',op:'ratio',left:'gross_total',right:'documents'}]);await page.getByText('Query definitions and evidence',{exact:true}).click();await expect(page.getByText(/Fixture BI source/).first()).toBeVisible();const dl=page.waitForEvent('download');await page.getByRole('button',{name:'Export displayed CSV',exact:true}).click();expect((await dl).suggestedFilename()).toBe('bi-invoices.csv');
 await page.getByRole('button',{name:'Build aligned comparison',exact:true}).click();await page.getByLabel('Left measure',{exact:true}).selectOption('gross_total');await page.getByLabel('Comparison dataset',{exact:true}).selectOption('payments');await page.getByLabel('Right measure',{exact:true}).selectOption('amount');await page.getByLabel('Comparison operation',{exact:true}).selectOption('difference');await page.getByRole('button',{name:'Run aligned comparison',exact:true}).click();await expect(page.getByRole('heading',{name:'Posted sales invoices compared with posted payments',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'100 USD',exact:true})).toBeVisible();const comparison=(await fixtureState(page)).calls.filter((c:{name:string})=>c.name==='compare_staff_bi').at(-1).args;expect(comparison.p_operation).toBe('difference');expect(comparison.p_right.group_by).toEqual(['currency']);await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await screenshot(page,info,'bi-explorer-mobile');
 await page.getByRole('button',{name:'Refine group',exact:true}).click();await expect(page.getByLabel('Filter value 1',{exact:true})).toHaveValue('USD');await page.getByRole('button',{name:'Close data explorer',exact:true}).click();await page.getByRole('button',{name:/^Sales/}).first().click();await page.getByRole('button',{name:'Run specialist analysis',exact:true}).click();await page.getByLabel('Your question').fill('Show revenue by currency');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByRole('heading',{name:'Posted sales invoices',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'300 USD',exact:true})).toBeVisible();
});

test('BI private workspace, schedules, scenario and conversation restore',async({page},info)=>{
 await login(page,'admin','/staff/intelligence');await page.getByRole('button',{name:/^Business intelligence/}).first().click();await page.getByRole('button',{name:'Open data explorer',exact:true}).click();await expect(page.getByLabel('Dataset',{exact:true})).toHaveValue('invoices');await page.getByRole('button',{name:'Run custom query',exact:true}).click();await expect(page.getByRole('heading',{name:'Posted sales invoices',exact:true})).toBeVisible();await page.getByRole('button',{name:'Open saved analyses',exact:true}).click();await page.getByLabel('Save name',{exact:true}).fill('Daily sales check');await page.getByRole('button',{name:'Save new analysis',exact:true}).click();await expect(page.getByRole('button',{name:'Load Daily sales check',exact:true})).toBeVisible();await page.getByRole('button',{name:'Load Daily sales check',exact:true}).click();await expect(page.getByText('Saved entry loaded.',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Run custom query',exact:true}).click();await expect(page.getByRole('heading',{name:'Posted sales invoices',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Open scheduled analyses',exact:true}).click();await page.getByLabel('Schedule cadence',{exact:true}).selectOption('weekly');await page.getByLabel('Completed days to analyse',{exact:true}).fill('7');await page.getByRole('button',{name:'Create analysis schedule',exact:true}).click();await expect(page.getByRole('button',{name:'Pause Daily sales check',exact:true})).toBeVisible();await page.getByRole('button',{name:'Pause Daily sales check',exact:true}).click();await expect(page.getByRole('button',{name:'Resume Daily sales check',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Open scenario model',exact:true}).click();for(const [name,v] of [['Baseline expected units','100'],['Baseline selling price per unit','20'],['Baseline variable cost per unit','10'],['Fixed costs for the period','200'],['Selling price discount (%)','10'],['Assumed volume change (%)','20'],['Current available units','50'],['Confirmed incoming units','30'],['Additional planned purchase units','20'],['Purchase cost per unit','8']])await page.getByLabel(name,{exact:true}).fill(v);await page.getByRole('button',{name:'Calculate scenario',exact:true}).click();await expect(page.getByText(/Assumed profit change: -40/)).toBeVisible();await expect(page.getByText(/Supply shortfall: 20/)).toBeVisible();
 await page.getByRole('button',{name:'Close data explorer',exact:true}).click();await page.getByRole('button',{name:'Run specialist analysis',exact:true}).click();await page.getByLabel('Your question').fill('What should we review first?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect(page.getByText('Check the source records.',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Open saved conversations',exact:true}).click();await page.getByLabel('Save name',{exact:true}).fill('Management review');await page.getByRole('button',{name:'Save new conversation',exact:true}).click();await expect(page.getByRole('button',{name:'Load Management review',exact:true})).toBeVisible();await page.getByRole('button',{name:'Clear conversation',exact:true}).click();await page.getByRole('button',{name:'Load Management review',exact:true}).click();await expect(page.getByText('Saved historical conversation. Ask again to refresh any figures.',{exact:true})).toBeVisible();await page.getByLabel('Your question').fill('What information is missing?');await page.getByRole('button',{name:'Ask specialist',exact:true}).click();await expect.poll(async()=>{const s=await fixtureState(page);return s.biWorkspace.find((x:{title:string})=>x.title==='Management review')?.payload.turns.length;}).toBe(2);await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await screenshot(page,info,'persistent-bi-mobile');
});

test("customer return survives lost response and page reload without duplicate submission",async({page})=>{
 await login(page,"customer","/account");
 await page.goto("/account/returns");
 await page.getByLabel("Posted invoice").selectOption("60000000-0000-4000-8000-000000000001");
 await page.getByRole("checkbox",{name:"Fixture return part"}).check();
 await expect(page.getByLabel("Return qty")).toHaveValue("1");
 await page.getByRole("button",{name:"Submit return request"}).click();
 await expect(page.getByText("Submission could not be confirmed. Check the previous request before trying again.")).toBeVisible();
 await page.reload();
 await expect(page.getByRole("button",{name:"Check previous return request"})).toBeVisible();
 await page.getByRole("button",{name:"Check previous return request"}).click();
 await expect(page.getByText(/Previous return request .* confirmed/)).toBeVisible();
 const history=page.getByRole("region",{name:"Your return and warranty cases"});
 await expect(history.getByText("Requested — awaiting staff review",{exact:true})).toBeVisible();
 await expect(history.getByText("90000000-0000-4000-8000-000000000099",{exact:true})).toBeVisible();
 await history.getByRole("button",{name:"Warranty claims"}).click();
 await expect(history.getByText("Open — awaiting review",{exact:true})).toBeVisible();
 const state=await fixtureState(page,"customer");
 expect(state.returnWrites.filter((row:{id:string|null})=>row.id)).toHaveLength(1);
 expect(state.calls.filter((call:{name:string})=>call.name==="submit_gtr_customer_return")).toHaveLength(1);
});

test("customer service reports exact case and delivery status without approving a claim", async ({ page }) => {
  await login(page,"customer","/account");
  await page.goto("/parts-assistant");
  const id="60000000-0000-4000-8000-000000000001";
  const other="60000000-0000-4000-8000-000000000002";
  await page.getByRole("checkbox").check();
  const ask=async(query:string)=>{
    await page.getByLabel("Describe the part").fill(query);
    await page.getByRole("button",{name:"Find possible matches"}).click();
  };
  await ask("Track my delivery "+id);
  await expect(page.getByText("Recorded delivery status: Dispatched.",{exact:true})).toBeVisible();
  await expect(page.getByText(/not live tracking or an arrival estimate/)).toBeVisible();
  await ask("Return status "+id);
  await expect(page.getByText("Return request: Requested — awaiting staff review.",{exact:true})).toBeVisible();
  await expect(page.getByRole("link",{name:"Open returns"})).toHaveAttribute("href","/account/returns");
  await ask("Warranty claim status "+id);
  await expect(page.getByText("Warranty claim: Open — awaiting review.",{exact:true})).toBeVisible();
  await expect(page.getByRole("link",{name:"Ask our support team about your warranty"})).toHaveAttribute("href","/account/chat?kind=support&subject=Warranty%20enquiry");
  await ask("Warranty claim status "+other);
  await expect(page.getByRole("link",{name:"Ask our support team about your warranty"})).toBeVisible();
  await expect(page.getByText("Warranty claim: Open — awaiting review.",{exact:true})).toHaveCount(0);
  await ask("Submit a warranty claim");
  await expect(page.getByText(/Coverage is subject to review/)).toBeVisible();
});

test("signed-in website support opens an exact order with a verified status", async ({ page }) => {
  await login(page, "customer", "/account");
  await page.goto("/parts-assistant");
  const orderId = "60000000-0000-4000-8000-000000000001";
  await page.getByLabel("Describe the part").fill("Track my order " + orderId);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Find possible matches" }).click();
  const status = page.getByRole("status").filter({ hasText: "Dispatched." });
  await expect(status).toBeVisible();
  await expect(status.getByRole("link", { name: "Open this order" }))
    .toHaveAttribute("href", "/account/orders/" + orderId);
  await page.getByLabel("Describe the part").fill("Check my payment " + orderId);
  await page.getByRole("button", { name: "Find possible matches" }).click();
  const payment = page.getByRole("status").filter({ hasText: "Recorded payment: USD 9.00" });
  await expect(payment).toContainText("Recorded balance: USD 10.00");
  await expect(payment.getByRole("link", { name: "Open this order" })).toHaveAttribute("href", "/account/orders/" + orderId);
  await page.getByLabel("Describe the part").fill("Check my payment 60000000-0000-4000-8000-000000000002");
  await page.getByRole("button", { name: "Find possible matches" }).click();
  await expect(page.getByRole("link", { name: "Open your orders" })).toHaveAttribute("href", "/account/orders");
  await expect(payment).toHaveCount(0);
  await page.getByLabel("Describe the part").fill("I want to return this part");
  await page.getByRole("button", { name: "Find possible matches" }).click();
  await expect(page.getByRole("link", { name: "Open returns" })).toHaveAttribute("href", "/account/returns");
  await page.getByLabel("Describe the part").fill("Find a Nissan oil filter");
  await page.getByRole("button", { name: "Find possible matches" }).click();
  const matches = page.getByRole("region", { name: "Possible matches" });
  await expect(matches.getByRole("link", { name: "Live Nissan oil filter" })).toBeVisible();
  await expect(matches.getByText("In stock at last check")).toBeVisible();
  await expect(matches.getByText(/12\.50 at last check/)).toBeVisible();
  await expect(matches.getByText("Fitment needs confirmation")).toBeVisible();
  await expect(matches.getByText("Assistant candidate title")).toHaveCount(0);
  await matches.getByRole("button", { name: "Add Live Nissan oil filter to cart" }).click();
  await expect(matches.getByText("Item subtotal: USD 12.50")).toBeVisible();
  await expect(matches.getByText(/Stock is not reserved/)).toBeVisible();
  const prepared = await fixtureState(page, "customer");
  expect(prepared.calls.filter((call: { name: string }) => call.name === "confirm_gtr_support_cart_proposal")).toHaveLength(0);
  await matches.getByRole("button", { name: "Confirm add to cart" }).click();
  await expect(matches.getByRole("status")).toContainText("Added to cart.");
  await expect(matches.getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
  const state = await fixtureState(page, "customer");
  const request = state.calls.find(
    (call: { name: string }) => call.name === "prepare_gtr_support_cart_proposal",
  );
  expect(request.args).toMatchObject({
    p_cart_id: "30000000-0000-4000-8000-000000000001",
    p_product_id: "50000000-0000-4000-8000-000000000001",
  });
  expect(request.args.p_request_id).toMatch(/^[0-9a-f-]{36}$/);
  const confirmation = state.calls.filter((call: { name: string }) => call.name === "confirm_gtr_support_cart_proposal");
  expect(confirmation).toHaveLength(1);
  expect(confirmation[0].args).toEqual({p_proposal_id:request.args.p_request_id});
  expect(state.calls.filter((call: { name: string }) => call.name === "add_gtr_support_cart_product")).toHaveLength(0);
});

test("POS staff downloads the exact issued quotation without recording dispatch", async ({ page }) => {
  await login(page, "admin", "/staff/pos");
  await page.getByRole("navigation", { name: "POS" }).getByRole("button", { name: "Orders", exact: true }).click();
  await page.getByRole("button", { name: /Quotations/ }).click();
  const downloadPending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download quotation PDF QT-FIXTURE-21" }).click();
  const download = await downloadPending;
  expect(download.suggestedFilename()).toBe("gtr-quotation-QT-FIXTURE-21.pdf");
  expect(await download.failure()).toBeNull();
  const calls = (await fixtureState(page)).calls as Array<{ name: string; args: unknown }>;
  expect(calls.find((call) => call.name === "render-branded-doc")?.args).toEqual({
    kind: "quotation",
    quotationId: "c0000000-0000-4000-8000-000000000021",
  });
  expect(calls.some((call) => call.name === "send_pos_quotation")).toBe(false);
  await page.getByText("Customer account access", { exact: true }).click();
  await page.getByRole("button", { name: "Share in customer account" }).click();
  await expect(page.getByText("Quotation available in the verified customer's account.")).toBeVisible();
  await page.getByRole("button", { name: "Remove customer access" }).click();
  await expect(page.getByText("Customer account access removed.")).toBeVisible();
});

test("verified customer downloads a shared quotation from their account", async ({ page }) => {
  await login(page, "customer", "/account");
  await page.goto("/parts-assistant");
  await page.getByLabel("Describe the part").fill("Can I download my quotation?");
  await page.getByRole("checkbox", { name: /I agree to send this description/ }).check();
  await page.getByRole("button", { name: "Find possible matches" }).click();
  await page.getByRole("link", { name: "Open your quotations" }).click();
  await expect(page.getByRole("heading", { name: "QT-FIXTURE-21" })).toBeVisible();
  const downloadPending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download quotation QT-FIXTURE-21" }).click();
  const download = await downloadPending;
  expect(download.suggestedFilename()).toBe("gtr-quotation-QT-FIXTURE-21.pdf");
  expect(await download.failure()).toBeNull();
  const calls = (await fixtureState(page, "customer")).calls as Array<{ name: string; args: unknown }>;
  expect(calls.find((call) => call.name === "render-branded-doc")?.args).toEqual({
    kind: "customer_quotation",
    quotationId: "c0000000-0000-4000-8000-000000000021",
  });
});

test("quotation enquiry opens a parts chat with a prefilled subject", async ({ page }) => {
  await login(page, "customer", "/account");
  await page.goto("/parts-assistant");
  await page.getByLabel("Describe the part").fill("Please prepare a quote for two bearings");
  await page.getByRole("checkbox", { name: /I agree to send this description/ }).check();
  await page.getByRole("button", { name: "Find possible matches" }).click();
  await page.getByRole("link", { name: "Ask the parts counter for a quotation" }).click();
  await expect(page.getByRole("heading", { name: "Live chat" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Thread kind" })).toHaveValue("parts");
  await expect(page.getByPlaceholder("Subject (optional)")).toHaveValue("Quotation request");
  await expect(page.getByPlaceholder("First message (optional)")).toHaveValue("");
});

test("verified customer explicitly links and removes a WhatsApp contact", async ({ page }) => {
  await login(page, "customer", "/account");
  await page.goto("/account/chat");
  const link = page.getByRole("region", { name: "Link WhatsApp" });
  await link.getByRole("button", { name: "Create WhatsApp link code" }).click();
  await expect(link.getByText("GTR LINK 0123456789abcdef0123456789abcdef", { exact: true })).toBeVisible();
  await expect(link.getByRole("button", { name: "Confirm WhatsApp link" })).toHaveCount(0);
  const proof = await page.request.post(backend + "/__fixture/whatsapp-proof");
  expect(proof.ok()).toBe(true);
  await link.getByRole("button", { name: "Check WhatsApp", exact: true }).click();
  await expect(link.getByText(/contact ending 0987/)).toBeVisible();
  await link.getByRole("button", { name: "Confirm WhatsApp link" }).click();
  await expect(link.getByText("Linked WhatsApp contact ending 0987.", { exact: true })).toBeVisible();
  await link.getByRole("button", { name: "Use linked WhatsApp for future receipts" }).click();
  await expect(link.getByRole("button", { name: "Turn off linked WhatsApp receipts" })).toBeVisible();
  await link.getByRole("button", { name: "Turn off linked WhatsApp receipts" }).click();
  await expect(link.getByRole("button", { name: "Use linked WhatsApp for future receipts" })).toBeVisible();
  await link.getByRole("button", { name: "View recent WhatsApp messages" }).click();
  await expect(link.getByText("Could you check an air filter?", { exact: true })).toBeVisible();
  await expect(link.getByText("Please confirm the vehicle model.", { exact: true })).toBeVisible();
  await link.getByRole("button", { name: "Remove WhatsApp link", exact: true }).click();
  await expect(link.getByRole("button", { name: "Create WhatsApp link code" })).toBeVisible();
  await expect(link.getByText("Could you check an air filter?", { exact: true })).toHaveCount(0);
});

test("staff reviews WhatsApp drafts and controls conversation ownership", async ({ page }) => {
  await login(page, "admin", "/staff/chat");
  const inbox = page.getByRole("region", { name: "WhatsApp support" });
  await expect(page.getByRole("heading", { name: "Live chat inbox" })).toBeVisible();
  await expect(inbox.getByText("Receipts awaiting reconciliation", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Expired receipt claims", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Admitted receipts without an outcome", { exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: "Enable automatic help replies" }).click();
  await expect(inbox.getByRole("button", { name: "Pause automatic help replies" })).toBeVisible();
  await inbox.getByRole("button", { name: "Pause automatic help replies" }).click();
  await expect(inbox.getByRole("button", { name: "Enable automatic help replies" })).toBeVisible();
  await inbox.getByLabel("Contact suffix").fill("9999");
  await inbox.getByRole("button", { name: "Search", exact: true }).click();
  await expect(inbox.getByText("No WhatsApp conversations.")).toBeVisible();
  await inbox.getByLabel("Contact suffix").fill("0123");
  await inbox.getByRole("button", { name: "Search", exact: true }).click();
  await inbox.getByRole("button", { name: /Contact ending 0123/ }).click();
  await expect(inbox.getByText("Do you stock an oil filter?", { exact: true })).toBeVisible();
  await expect(inbox.getByText("One public product match is ready for review.")).toBeVisible();
  await expect(inbox.getByRole("link", { name: "View product 1" })).toHaveAttribute("href", "/parts/00000000-0000-4000-8000-000000000051");
  await expect(inbox.getByRole("button", { name: "Edit draft" })).toHaveCount(0);
  await inbox.getByRole("button", { name: "Take over", exact: true }).click();
  await expect(inbox.getByRole("status")).toContainText("Draft processing is paused.");
  await expect(inbox.getByRole("button", { name: /Assigned to you/ })).toBeVisible();
  await expect(inbox.getByRole("link", { name: "Earlier website parts request" }))
    .toHaveAttribute("href", "/staff/chat?thread=80000000-0000-4000-8000-000000000024#staff-live-thread");
  await inbox.getByRole("button", { name: "Edit draft", exact: true }).click();
  await inbox.getByLabel("Response to approve").fill("Please confirm the vehicle and engine code.");
  await inbox.getByRole("button", { name: "Approve draft", exact: true }).click();
  await expect(inbox.getByRole("status")).toContainText("Draft approved for internal review.");
  await expect(inbox.getByText("Please confirm the vehicle and engine code.", { exact: true })).toBeVisible();
  await expect(inbox.getByText("One public product match is ready for review.")).toBeVisible();
  await inbox.getByRole("button", { name: "Queue WhatsApp reply", exact: true }).click();
  await expect(inbox.getByText("Reply queued", { exact: true })).toBeVisible();
  await expect(inbox.getByRole("button", { name: "Queue WhatsApp reply" })).toHaveCount(0);
  await inbox.getByLabel("Independent evidence reference").fill("evidence:fixture-operator-receipt");
  await inbox.getByRole("button", { name: "Record review", exact: true }).click();
  await expect(inbox.getByText("Submission uncertainty reviewed", { exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: "Resume draft processing", exact: true }).click();
  await expect(inbox.getByRole("status")).toContainText("Draft processing resumed.");
  const ownershipCalls = (await fixtureState(page)).calls
    .filter((call: { name: string }) => call.name === "set_gtr_waha_support_ownership");
  expect(ownershipCalls.map((call: { args: object }) => call.args)).toEqual([
    { p_conversation_id: "80000000-0000-4000-8000-000000000021", p_expected_version: 1, p_take_over: true },
    { p_conversation_id: "80000000-0000-4000-8000-000000000021", p_expected_version: 2, p_take_over: false },
  ]);
  await expect(inbox.getByRole("link", { name: "Earlier website parts request" })).toHaveCount(0);
  await page.goto("/staff/chat?thread=80000000-0000-4000-8000-000000000024");
  await expect(page.getByText("Previous verified website enquiry.", { exact: true })).toBeVisible();
  await page.getByText("Quotations for this conversation", { exact: true }).click();
  await page.getByRole("button", { name: "Link quotation QT-FIXTURE-21" }).click();
  await expect(page.getByText("Linked to this conversation", { exact: true })).toBeVisible();
  const links = (await fixtureState(page)).calls
    .filter((call: { name: string }) => call.name === "link_gtr_thread_quotation");
  expect(links.map((call: { args: object }) => call.args)).toEqual([{
    p_thread_id: "80000000-0000-4000-8000-000000000024",
    p_quotation_id: "c0000000-0000-4000-8000-000000000021",
  }]);
});

test("staff can review distinct WhatsApp product-match conversations", async ({ page }) => {
  await login(page, "admin", "/staff/chat");
  const inbox = page.getByRole("region", { name: "WhatsApp support" });
  await inbox.getByRole("link", { name: "Product matches" }).click();
  await expect(page.getByRole("heading", { name: "WhatsApp product matches" })).toBeVisible();
  const row = page.getByRole("row", { name: /Synthetic oil filter/ });
  await expect(row.getByRole("cell")).toHaveText(["1", "2"]);
  const coverage = page.locator('dl[aria-label="Catalogue coverage"]').locator("dd").filter({ hasText: /^3$/ });
  await expect(coverage).toBeVisible();
  await expect(page.getByText("Messages affected by lookup failures")).toBeVisible();
  await page.getByLabel("Activity period").selectOption("7");
  await expect(page.getByText("No product matches in this period.")).toBeVisible();
});


test('extended monthly history enables annual forecast through the governed explorer',async({page})=>{
 await login(page,'admin','/staff/intelligence');
 await page.getByRole('button',{name:/^Business intelligence/}).first().click();
 await page.getByRole('button',{name:'Open data explorer',exact:true}).click();
 await expect(page.getByLabel('Dataset',{exact:true})).toHaveValue('invoices');
 await page.getByLabel('Analysis from',{exact:true}).fill('2025-01-01');
 await page.getByLabel('Analysis to',{exact:true}).fill('2025-12-31');
 await page.getByLabel('Month',{exact:true}).check();
 await page.getByRole('button',{name:'Run custom query',exact:true}).click();
 await page.getByRole('button',{name:'Open forecast',exact:true}).click();
 await page.getByRole('button',{name:'Load multi-year history',exact:true}).click();
 await expect(page.getByText('Extended historical results loaded.',{exact:true})).toBeVisible();
 await expect(page.getByText('Annual seasonal pattern',{exact:true})).toBeVisible();
 await expect(page.getByText(/36 observed periods/)).toBeVisible();
});


test('BI exception SMS is disabled by default and explicitly enabled or disabled by its owner',async({page})=>{
 await login(page,'admin','/staff/intelligence');
 await page.getByRole('button',{name:/^Business intelligence/}).first().click();
 await page.getByRole('button',{name:'Open data explorer',exact:true}).click();
 await expect(page.getByLabel('Dataset',{exact:true})).toHaveValue('invoices');
 await page.getByRole('button',{name:'Add result threshold',exact:true}).click();
 await page.getByLabel('Threshold 1',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Run custom query',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Posted sales invoices',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Open saved analyses',exact:true}).click();
 await page.getByLabel('Save name',{exact:true}).fill('Exception watch');
 await page.getByRole('button',{name:'Save new analysis',exact:true}).click();
 await expect(page.getByRole('button',{name:'Load Exception watch',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Open scheduled analyses',exact:true}).click();
 await page.getByRole('button',{name:'Create analysis schedule',exact:true}).click();
 await expect(page.getByText('Exception SMS: Off',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Enable exception SMS',exact:true}).click();
 await expect(page.getByText('Exception SMS: Enabled',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Disable exception SMS',exact:true}).click();
 await expect(page.getByText('Exception SMS: Off',{exact:true})).toBeVisible();
 await expect.poll(async()=>{const s=await fixtureState(page);return s.biMonitors.find((x:{title:string})=>x.title==='Exception watch')?.notify_sms;}).toBe(false);
});

test("staff thread switches isolate drafts and ignore delayed history from another customer", async ({ page }) => {
  await login(page, "admin", "/staff/chat");
  const inbox = page.locator("#staff-live-thread");
  const first = inbox.getByRole("button", { name: /Earlier website parts request/ });
  const second = inbox.getByRole("button", { name: /Second customer enquiry/ });
  const previousBody = inbox.getByText("Previous verified website enquiry.", { exact: true });
  const currentBody = inbox.getByText("Second customer's conversation.", { exact: true });

  await first.click();
  await expect(previousBody).toBeVisible();
  await inbox.getByRole("textbox", { name: "Message", exact: true }).fill("Unsent draft for the first customer");
  await second.click();
  await expect(currentBody).toBeVisible();
  await expect(inbox.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");

  const previousHistory = (url: URL) => url.pathname === "/rest/v1/chat_messages" &&
    url.searchParams.get("thread_id") === "eq.80000000-0000-4000-8000-000000000024";
  let releasePrevious = () => {};
  const blocked = new Promise<void>((resolve) => { releasePrevious = resolve; });
  await page.route(previousHistory, async (route) => {
    await blocked;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest((request) => previousHistory(new URL(request.url())));
    await first.click();
    await requested;
    await second.click();
    await expect(currentBody).toBeVisible();
    const delayed = page.waitForResponse((response) => previousHistory(new URL(response.url())));
    releasePrevious();
    await (await delayed).finished();
    await page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    ));
    await expect(currentBody).toBeVisible();
    await expect(previousBody).toHaveCount(0);
  } finally {
    releasePrevious();
  }
});


test("staff chat retains the same request ID when an accepted write loses its response", async ({ page }) => {
  await login(page, "admin", "/staff/chat");
  const inbox = page.locator("#staff-live-thread");
  await inbox.getByRole("button", { name: /Earlier website parts request/ }).click();
  await expect(inbox.getByText("Previous verified website enquiry.", { exact: true })).toBeVisible();
  const composer = inbox.getByRole("textbox", { name: "Message", exact: true });
  const send = inbox.getByRole("button", { name: "Send", exact: true });
  const body = "Retry-safe staff response";
  await composer.fill(body);
  await send.click();
  await expect(send).toBeEnabled();
  await expect(composer).toHaveValue(body);
  await send.click();
  await expect(composer).toHaveValue("");
  await expect(inbox.getByText(body, { exact: true })).toHaveCount(1);
  const result = await fixtureState(page);
  const calls = result.calls.filter((call: { name: string }) => call.name === "post_gtr_chat_message");
  expect(calls).toHaveLength(2);
  expect(calls[0].args.p_request_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls[1].args).toEqual(calls[0].args);
  expect(result.chatWrites).toHaveLength(1);
});

test("staff chat recovers an accepted send after reload without resending private text", async ({ page }) => {
  await login(page, "admin", "/staff/chat");
  const inbox = page.locator("#staff-live-thread");
  await inbox.getByRole("button", { name: /Earlier website parts request/ }).click();
  await expect(inbox.getByText("Previous verified website enquiry.", { exact: true })).toBeVisible();
  const body = "Private reload recovery fixture";
  await inbox.getByRole("textbox", { name: "Message", exact: true }).fill(body);
  await inbox.getByRole("button", { name: "Send", exact: true }).click();
  await expect(inbox.getByRole("button", { name: "Check previous send" })).toBeEnabled();
  const saved = await page.evaluate(() => Object.keys(sessionStorage)
    .filter(key => key.startsWith("gtr.chat.pending.v1:"))
    .map(key => sessionStorage.getItem(key)));
  expect(saved).toHaveLength(1);
  expect(saved[0]).not.toContain(body);
  await page.reload();
  await inbox.getByRole("button", { name: /Earlier website parts request/ }).click();
  await expect(inbox.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
  await inbox.getByRole("textbox", { name: "Message", exact: true }).fill("Different body");
  await inbox.getByRole("button", { name: "Send", exact: true }).click();
  await expect(inbox.getByText(/This differs from your previous unconfirmed message/)).toBeVisible();
  await inbox.getByRole("button", { name: "Check previous send" }).click();
  await expect(inbox.getByText("Previous message confirmed.", { exact: true })).toBeVisible();
  await expect(inbox.getByText(body, { exact: true })).toHaveCount(1);
  const result = await fixtureState(page);
  expect(result.calls.filter((call: { name: string }) => call.name === "post_gtr_chat_message")).toHaveLength(1);
  expect(result.calls.filter((call: { name: string }) => call.name === "get_gtr_chat_write_status")).toHaveLength(1);
  expect(result.chatWrites).toHaveLength(1);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("gtr.chat.pending.v1:")).length)).toBe(0);
});

test("staff service health uses server counts with distinct channels and explicit refresh", async ({ page }) => {
  await login(page,"admin","/staff/chat");
  const health=page.getByRole("region",{name:"Customer service health"});
  await expect(health.getByText("Website and app conversations",{exact:true})).toBeVisible();
  await expect(health.getByText("Waiting for staff reply",{exact:true})).toBeVisible();
  await expect(health.locator("dl").first().getByText("3",{exact:true})).toBeVisible();
  await expect(health.getByText(/not a read-receipt/)).toBeVisible();
  await expect(health.getByRole("heading",{name:"First staff response history"})).toBeVisible();
  await expect(health.getByRole("heading",{name:"Last 7 days"})).toBeVisible();
  await expect(health.getByRole("heading",{name:"Last 30 days"})).toBeVisible();
  await expect(health.getByText("No replies recorded",{exact:true})).toBeVisible();
  await expect(health.getByText("2 min 5 sec",{exact:true})).toBeVisible();
  await health.getByRole("button",{name:"Refresh service metrics"}).click();
  await expect(health.getByText("Website and app conversations",{exact:true})).toBeVisible();
  const calls=(await fixtureState(page)).calls.filter((call:{name:string})=>call.name==="get_gtr_customer_service_health");
  expect(calls.length).toBeGreaterThanOrEqual(2);
});
