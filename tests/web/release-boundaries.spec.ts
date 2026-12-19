import { expect, test } from "@playwright/test";

const itemId = "00000000-0000-4000-8000-000000000101";

test.beforeEach(async ({ page }) => {
  await page.route("https://api.nissangtrauto.co.zw/**", async (route) => {
    const url = new URL(route.request().url());
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "apikey,authorization,content-type,x-client-info", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (url.pathname === "/auth/v1/authorize") return route.fulfill({ contentType: "text/html", body: "<p>Isolated OAuth redirect fixture</p>", headers });
    const data = url.pathname.endsWith("/list_storefront_home_rails") ? [{
      rail: "featured", stock_item_id: itemId, oem_part_number: "PRIVATE-OEM-101",
      catalog_title: "Nissan service filter", qty_saleable: 5, unit_price: 12.5,
      currency: "USD", created_at: "2026-11-01T00:00:00Z", reorder_point: 1,
      discount_kind: "none", discount_value: 0, discount_description: null,
    }] : url.pathname.endsWith("/list_public_storefront_products") ? [{ stock_item_id: itemId, title: "Nissan service filter", qty_saleable: 5, unit_price: 12.5, currency: "USD", created_at: "2026-11-01T00:00:00Z", reorder_point: 1, category: "Filters", discount_kind: "none", discount_value: 0, discount_description: null, image_paths: [] }] : url.pathname.endsWith("/get_storefront_product_content") ? null : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data), headers });
  });
});

test("curated home shows real response fields without exposing technical part numbers", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  const product = page.getByRole("region", { name: "Featured products", exact: true }).getByRole("link").filter({ has: page.getByText("Nissan service filter", { exact: true }) });
  await expect(product).toBeVisible();
  await expect(product).toHaveAttribute("href", `/parts/${itemId}`);
  await expect(page.getByText("PRIVATE-OEM-101", { exact: true })).toHaveCount(0);
  await expect(product).toContainText("12.50");
  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("unauthenticated users cannot reach staff, procurement or technical catalog pages", async ({ page }) => {
  for (const path of ["/staff", "/staff/hr", "/procurement", "/catalog", "/staff/verify/example"]) {
    await page.goto(path);
    await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === path);
    await expect(page.getByRole("heading", { name: /^(Sign in|Staff sign in)$/i })).toBeVisible();
  }
});

test("empty guest cart cannot submit a financial mutation", async ({ page }) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (/checkout_guest_cart|prepare_customer_checkout|mark_.*settled|post_payment_entry/.test(request.url())) mutations.push(request.url());
  });
  await page.goto("/cart");
  await expect(page.getByRole("heading", { name: "Cart", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /sign in/i }).first()).toBeVisible();
  expect(mutations).toEqual([]);
});

test("Google sign-in keeps the callback on this app and rejects an external continuation", async ({ page, baseURL }) => {
  await page.goto("/login?next=" + encodeURIComponent("/\\attacker.invalid"));
  await page.getByRole("button", { name: "Google", exact: true }).click();
  await expect(page).toHaveURL((url) => url.hostname === "api.nissangtrauto.co.zw" && url.pathname === "/auth/v1/authorize");
  const oauth = new URL(page.url());
  const callback = new URL(oauth.searchParams.get("redirect_to")!);
  expect(callback.origin).toBe(baseURL);
  expect(callback.pathname).toBe("/auth/callback");
  expect(callback.searchParams.has("next")).toBe(false);
});

test("home chrome removes redundant bars and keeps product prices on carousel cards", async ({ page }) => {
  await page.goto("/");
  const hero = page.getByRole("region", { name: "Featured parts", exact: true }).first();
  await expect(hero.getByRole("link", { name: /Nissan service filter: view part/ })).toContainText("12.50");
  if((page.viewportSize()?.width??1000)<=800) await expect(page.getByRole("navigation", { name: "Parts categories" })).toBeVisible();
  else await expect(page.getByRole("navigation", { name: "Parts categories" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Shop actions" }).getByRole("link", { name: "Alerts" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Shop actions" }).getByRole("link", { name: "Wishlist" })).toHaveCount(0);
  await expect(page.getByText("FEATURED, NEWEST & TOP MOVERS", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Select vehicle/i })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search parts" }).or(page.getByRole("textbox", { name: "Search parts" }))).toBeVisible();
  await expect(page.getByRole("heading", { name: "Categories", exact: true })).toHaveCount(0);
  await expect(page.getByText("Shopping for",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:/play carousel|pause carousel/i})).toHaveCount(0);
});

test("anonymous shoppers can search and view a priced product without login", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search parts" }).fill("filter");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/shop" && url.searchParams.get("q") === "filter",{timeout:15000});
  await expect(page.getByRole("list",{name:"Shop products"}).getByText("Nissan service filter", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.getByRole("link", { name: "View", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === `/parts/${itemId}`,{timeout:15000});
  await expect(page.getByRole("heading", { name: "Nissan service filter" })).toBeVisible();
  await expect(page.getByText("USD 12.50", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to add to wishlist" })).toBeVisible();
  await expect(page.getByRole("button",{name:"Add to cart",exact:true})).toBeVisible();
});

test("login defaults to sign in with POS GT-R artwork and signup link", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Nissan GT-R" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("customer login hides employee number until staff login is selected", async ({page}) => {
  await page.goto("/login");
  await expect(page.getByRole("button", {name:"Customer login"})).toHaveCount(0);
  await expect(page.getByRole("button", {name:"Staff login"})).toBeVisible();
  await expect(page.getByRole("tab", {name:"Employee #"})).toHaveCount(0);
  await expect(page.getByText("Email or phone for customers.",{exact:false})).toHaveCount(0);
  const logo=page.getByRole("link",{name:"Return to shop"});
  const form=page.getByRole("heading",{name:"Sign in",exact:true});
  const logoBox=await logo.boundingBox();const headingBox=await form.boundingBox();
  expect(logoBox).not.toBeNull();expect(headingBox).not.toBeNull();
  expect(Math.abs(logoBox!.x+logoBox!.width/2-headingBox!.x-headingBox!.width/2)).toBeLessThan(3);
  await page.getByRole("button",{name:"Staff login"}).click();
  await expect(page.getByRole("tab",{name:"Employee #"})).toBeVisible();
  await expect(page.getByRole("tab",{name:"Employee #"})).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("button",{name:"Google",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Customer login"}).click();
  await expect(page.getByRole("tab",{name:"Employee #"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Google",exact:true})).toBeVisible();
});

test("mobile category navigation expands without horizontal clipping", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/shop");
  const menu=page.getByRole("button",{name:"Menu",exact:true});
  await expect(menu).toBeVisible();
  await expect(menu.getByText("Menu",{exact:true})).toBeHidden();
  const nav=page.getByRole("navigation",{name:"Parts categories"});
  const toggle=nav.getByRole("button",{name:/Browse categories/});
  await expect(toggle).toHaveAttribute("aria-expanded","false");
  await expect(nav.getByRole("link",{name:"Brakes"})).toHaveCount(0);
  await toggle.click();
  await expect(nav.getByRole("link",{name:"Brakes"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await nav.getByRole("link",{name:"Brakes"}).click();
  await expect(page).toHaveURL(url=>url.searchParams.get("cat")==="brakes");
  await expect(toggle).toHaveAttribute("aria-expanded","false");
});

test("homepage uses manual mobile categories and compact product discovery", async ({page}) => {
  test.setTimeout(120_000);
  await page.route("**/rest/v1/rpc/list_storefront_home_rails", async route => {
    const headers = {"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
    if(route.request().method()==="OPTIONS") return route.fulfill({status:204,headers});
    const rows = ["featured","newest","movers"].flatMap(rail => Array.from({length:5},(_,i)=>({
      rail,stock_item_id:"00000000-0000-4000-8000-00000000010"+(i+1),oem_part_number:"PRIVATE-OEM-"+i,
      catalog_title:"Nissan service part "+(i+1),qty_saleable:5,unit_price:12.5+i,currency:"USD",
      created_at:"2026-11-01T00:00:00Z",reorder_point:1,discount_kind:"none",discount_value:0,discount_description:null
    })));
    await route.fulfill({json:rows,headers});
  });
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    await page.goto("/");
    if(width<=800){
      const nav=page.getByRole("navigation",{name:"Parts categories"});
      const toggle=nav.getByRole("button",{name:/Browse categories/});
      await expect(toggle).toHaveAttribute("aria-expanded","false");
      await expect(nav.getByRole("link",{name:"Service kits"})).toHaveCount(0);
      await toggle.click();
      await expect(nav.getByRole("link",{name:"Service kits"})).toBeVisible();
      await expect(nav.getByRole("link",{name:"See all",exact:true})).toBeVisible();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded","false");
    }else{
      const categories=page.getByRole("region",{name:"Categories",exact:true});
      const links=categories.getByRole("list").getByRole("link");
      await expect(links).toHaveCount(9);
      const ys=await links.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
      expect(Math.max(...ys)-Math.min(...ys)).toBeLessThan(2);
    }
    const rail=page.getByRole("region",{name:"Featured products",exact:true});
    const cards=rail.getByRole("listitem");
    await expect(cards).toHaveCount(5,{timeout:20000});
    if(width<=800){
      const rect=await rail.getByRole("list").boundingBox();
      const first=await cards.nth(0).boundingBox();
      const second=await cards.nth(1).boundingBox();
      expect(first!.width).toBeLessThanOrEqual(169);
      expect(second!.x+second!.width).toBeLessThanOrEqual(rect!.x+rect!.width+1);
    }
    await expect(rail.getByText("Highlighted stock",{exact:false})).toHaveCount(0);
    await expect(page.getByText("Recently added stock items",{exact:false})).toHaveCount(0);
    await expect(page.getByText("Highest on-hand qty",{exact:false})).toHaveCount(0);
    const search=page.getByRole("search");
    expect(await search.evaluate(el=>parseFloat(getComputedStyle(el.parentElement!.parentElement!).borderTopLeftRadius))).toBeGreaterThan(8);
    for(const title of ["Nissan specialists","Precision fitment","Performance & reliability","Genuine quality spares"]){
      const text=page.getByText(title,{exact:true});
      if(width<=800)await expect(text).toBeHidden();else await expect(text).toBeVisible();
    }
    const featured=page.getByRole("region",{name:"Featured products",exact:true});
    const movers=page.getByRole("region",{name:"Top movers",exact:true});
    const newest=page.getByRole("region",{name:"Newest arrivals",exact:true});
    expect((await featured.boundingBox())!.y).toBeLessThan((await movers.boundingBox())!.y);
    expect((await movers.boundingBox())!.y).toBeLessThan((await newest.boundingBox())!.y);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  }
});

test("interactive product card opens and closes quick view, records local history and guards wishlist", async ({page}) => {
 await page.goto("/");
 const rail=page.getByRole("region",{name:"Featured products",exact:true});
 const quick=rail.getByRole("button",{name:"Quick view Nissan service filter"});
 await quick.click();
 const modal=page.getByRole("dialog",{name:"Quick view Nissan service filter",exact:true});
 await expect(modal).toBeVisible();
 await expect(modal).toContainText("USD 12.50");
 await expect(modal.getByRole("link",{name:/View full product details/})).toHaveAttribute("href",`/parts/${itemId}`);
 await modal.getByRole("button",{name:"Close quick view"}).click();
 await expect(modal).toBeHidden();
 await expect(page.getByRole("region",{name:"Recently viewed",exact:true})).toBeVisible();
 await page.reload();
 await expect(page.getByRole("region",{name:"Recently viewed",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"Clear browsing history"}).click();
 await expect(page.getByRole("region",{name:"Recently viewed",exact:true})).toHaveCount(0);
 let mutations=0;
 page.on("request",r=>{if(r.url().includes("add_customer_wishlist_item"))mutations++});
 await rail.getByRole("button",{name:"Save Nissan service filter to wishlist"}).click();
 await expect(page).toHaveURL(url=>url.pathname==="/login"&&url.searchParams.get("next")===`/parts/${itemId}`,{timeout:15000});
 expect(mutations).toBe(0);
});

test("mobile navigation and live product suggestions work without authentication", async ({page})=>{
 const pageErrors:string[]=[];page.on("pageerror",error=>pageErrors.push(error.message));
 await page.setViewportSize({width:390,height:844});
 await page.goto("/");
 const nav=page.getByRole("navigation",{name:"Mobile shopping navigation"});
 await expect(nav.getByRole("link",{name:"Home",exact:true})).toHaveAttribute("aria-current","page");
 expect(await page.evaluate(()=>innerWidth<=391)).toBe(true);
 const search=page.getByRole("textbox",{name:"Search parts"});
 await search.fill("oilfilter");
 const suggestion=page.locator("#live-part-suggestions").getByRole("link",{name:/Nissan service filter/});
 await expect(suggestion).toBeVisible();
 await expect(suggestion).toContainText("USD 12.50");
 await search.press("Escape");
 await expect(suggestion).toBeHidden();
 await nav.getByRole("link",{name:"Shop",exact:true}).click();
 await expect(page).toHaveURL(/\/shop$/);
 await expect(nav.getByRole("link",{name:"Shop",exact:true})).toHaveAttribute("aria-current","page");
 expect(pageErrors).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test("product photo gallery uses supplied stock photos and supports zoom", async({page})=>{
 const headers={"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
 await page.route("**/rest/v1/rpc/list_public_storefront_products",async route=>{
  if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
  return route.fulfill({headers,json:[{stock_item_id:itemId,title:"Nissan service filter",qty_saleable:5,unit_price:12.5,currency:"USD",created_at:"2026-11-01T00:00:00Z",reorder_point:1,category:"Filters",discount_kind:"none",discount_value:0,discount_description:null,image_paths:["fixture-one.png","fixture-two.png"]}]});
 });
 await page.goto(`/parts/${itemId}`);
 await expect(page.getByRole("button",{name:"Enlarge product photo"})).toBeVisible();
 await page.getByRole("button",{name:"Show photo 2"}).click();
 await expect(page.getByRole("button",{name:"Show photo 2"})).toHaveAttribute("aria-pressed","true");
 await page.getByRole("button",{name:"Enlarge product photo"}).click();
 const dialog=page.getByRole("dialog",{name:"Product photo viewer"});
 await expect(dialog).toBeVisible();
 await dialog.getByRole("button",{name:"Zoom in"}).click();
 await expect(dialog.getByRole("button",{name:"Zoom out"})).toBeVisible();
 await dialog.getByRole("button",{name:"Close photo"}).click();
 await expect(dialog).toBeHidden();
});

test("guest cart survives reload and submits one unpaid order without signing in", async ({ page }) => {
  let submitted = 0;
  const cors = {"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
  let receipt: Record<string, unknown> | null = null;
  await page.route("**/rest/v1/rpc/quote_guest_cart", async route => {
    if(route.request().method()==="OPTIONS") return route.fulfill({status:204,headers:cors});
    const data = route.request().postDataJSON();
    const qty = data.p_lines[0].qty;
    await route.fulfill({json:{lines:[{id:itemId,title:"Nissan service filter",qty,unit_price:12.5,core_charge:0,line_total:12.5*qty}],total:12.5*qty,currency:"USD"},headers:cors});
  });
  await page.route("**/rest/v1/rpc/guest_checkout_status", async route => route.request().method()==="OPTIONS"?route.fulfill({status:204,headers:cors}):route.fulfill({json:receipt,headers:cors}));
  await page.route("**/rest/v1/rpc/checkout_guest_cart", async route => {
    if(route.request().method()==="OPTIONS") return route.fulfill({status:204,headers:cors});
    const data = route.request().postDataJSON();
    expect(data.p_lines).toEqual([{id:itemId,qty:2}]);
    expect(data.p_expected_total).toBe(25);
    expect(data.p_token).toMatch(/^[a-f0-9]{64}$/);
    expect(data.p_phone).toBe("+263700000001");
    submitted++;
    receipt={order_id:itemId,reference:"CART-TEST",total:25,state:"awaiting_payment",expires_at:"2099-01-01T00:00:00Z"};
    await route.fulfill({json:receipt,headers:cors});
  });
  await page.goto(`/parts/${itemId}`);
  await page.getByRole("button",{name:"Add to cart",exact:true}).click();
  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByText("Nissan service filter",{exact:true})).toBeVisible();
  const removeBtn = page.getByRole("button",{name:"Remove Nissan service filter from cart"});
  const stepper = page.getByRole("group",{name:"Quantity for Nissan service filter"});
  await expect(removeBtn).toBeVisible();
  expect((await removeBtn.innerText()).trim()).toBe("");
  const removeBox = await removeBtn.boundingBox();
  const stepperBox = await stepper.boundingBox();
  expect(removeBox).not.toBeNull();
  expect(stepperBox).not.toBeNull();
  expect(removeBox!.x).toBeLessThan(stepperBox!.x);
  await page.getByRole("button",{name:"Increase quantity for Nissan service filter"}).click();
  await expect(page.getByRole("group",{name:"Quantity for Nissan service filter"})).toContainText("2");
  await expect(page.getByText("USD 25.00",{exact:true})).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole("group",{name:"Quantity for Nissan service filter"})).toContainText("2");
  await expect(page.getByRole("banner").getByRole("link",{name:"Cart (2 items)"})).toBeVisible();
  await page.getByLabel("Full name").fill("Guest fixture");
  await page.getByLabel("Contact phone").fill("+263700000001");
  await page.getByRole("button",{name:"Place guest order"}).click();
  await expect(page.getByRole("heading",{name:"Guest order"})).toBeVisible();
  await expect(page.getByText("Order reference: CART-TEST")).toBeVisible();
  await expect(page.getByText("Awaiting payment — not yet paid.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Order reference: CART-TEST")).toBeVisible();
  expect(submitted).toBe(1);
});

test("guest quick-add keeps wishlist authentication separate",async({page})=>{
 await page.goto("/");
 const rail=page.getByRole("region",{name:"Featured products",exact:true});
 await rail.getByRole("button",{name:"Add Nissan service filter to cart"}).click();
 await expect(rail.getByRole("status").filter({hasText:"Added to cart"})).toBeVisible();
 const cart=await page.evaluate(()=>JSON.parse(localStorage.getItem("gtr.guest.cart.v1")??"[]"));
 expect(cart).toEqual([{id:itemId,qty:1}]);
 await rail.getByRole("button",{name:"Save Nissan service filter to wishlist"}).click();
 await expect(page).toHaveURL(url=>url.pathname==="/login");
});

test("published product content renders verified fields and safely ignores malformed responses", async ({page}) => {
  await page.route("**/rpc/get_storefront_product_content",route=>route.fulfill({status:200,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"POST,OPTIONS"},body:JSON.stringify({description:"Published filter details",specifications:[{label:"Material",value:"Paper"}],installation_notes:"Confirm fitment before service.",video_url:null})}));
  await page.goto("/parts/"+itemId);
  await expect(page.getByRole("heading",{name:"Product overview"})).toBeVisible();
  await expect(page.getByText("Published filter details")).toBeVisible();
  await expect(page.getByText("Paper",{exact:true})).toBeVisible();
  await page.unroute("**/rpc/get_storefront_product_content");
  await page.route("**/rpc/get_storefront_product_content",route=>route.fulfill({status:200,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"POST,OPTIONS"},body:"[]"}));
  await page.reload();
  await expect(page.getByRole("heading",{name:"Nissan service filter"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Product overview"})).toHaveCount(0);
});


test("guest loyalty is private and Finance redirects to sign-in",async({page})=>{
 await page.goto("/account/loyalty");
 await expect(page.getByText("Sign in to see your points balance.",{exact:true})).toBeVisible();
 await expect(page.getByRole("region",{name:"Referral rewards"})).toHaveCount(0);
 await page.goto("/staff/finance");
 await expect(page).toHaveURL(url=>url.pathname==="/login"&&url.searchParams.get("next")==="/staff/finance");
});

test("guest delivery requotes fee, preserves address and restores token-scoped receipt",async({page})=>{
 const zoneId="00000000-0000-4000-8000-000000000201";
 const headers={"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
 let receipt:Record<string,unknown>|null=null;
 let writes=0;
 const lines=[{id:itemId,title:"Nissan service filter",qty:1,unit_price:12.5,core_charge:0,line_total:12.5}];
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/rest/v1/rpc/list_guest_delivery_zones",route=>route.request().method()==="OPTIONS"?route.fulfill({status:204,headers}):route.fulfill({headers,json:[{id:zoneId,city:"Fixture City",fee_usd:7.5,min_days:1,max_days:3}]}));
 await page.route("**/rest/v1/rpc/quote_guest_cart",route=>route.request().method()==="OPTIONS"?route.fulfill({status:204,headers}):route.fulfill({headers,json:{lines,total:12.5,currency:"USD",pickup_location:"Fixture warehouse"}}));
 await page.route("**/rest/v1/rpc/quote_guest_delivery",route=>{
  if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
  expect(route.request().postDataJSON().p_zone_id).toBe(zoneId);
  return route.fulfill({headers,json:{lines,total:20,currency:"USD",delivery_fee:7.5,delivery_city:"Fixture City",min_days:1,max_days:3}});
 });
 await page.route("**/rest/v1/rpc/guest_checkout_status",route=>route.request().method()==="OPTIONS"?route.fulfill({status:204,headers}):route.fulfill({headers,json:receipt}));
 await page.route("**/rest/v1/rpc/checkout_guest_delivery",route=>{
  if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
  const v=route.request().postDataJSON();
  expect(v.p_expected_total).toBe(20);expect(v.p_zone_id).toBe(zoneId);
  expect(v.p_line1).toBe("123 Fixture Street");expect(v.p_line2).toBe("Fixture Suburb");
  expect(v.p_token).toMatch(/^[a-f0-9]{64}$/);writes++;
  receipt={order_id:itemId,reference:"DELIVERY-FIXTURE",state:"awaiting_payment",total:20,expires_at:"2099-01-01T00:00:00Z",paid:false,fulfillment_mode:"dispatch",delivery_city:"Fixture City",delivery_fee:7.5,min_days:1,max_days:3};
  return route.fulfill({headers,json:receipt});
 });
 await page.goto("/parts/"+itemId);
 await page.getByRole("button",{name:"Add to cart",exact:true}).click();
 await expect(page.getByText("Collection stock location:")).toBeVisible();
 await page.getByLabel("Fulfilment").selectOption(zoneId);
 await expect(page.getByText("USD 20.00",{exact:true})).toBeVisible();
 await expect(page.getByText(/estimated dispatch 1–3 days after payment/i)).toBeVisible();
 await page.getByLabel("Street address").fill("123 Fixture Street");
 await page.getByLabel("Suburb / additional details").fill("Fixture Suburb");
 await page.getByLabel("Full name").fill("Fixture customer");
 await page.getByLabel("Contact phone").fill("+263700000001");
 await page.getByRole("button",{name:"Place guest order"}).click();
 await expect(page.getByText("Order reference: DELIVERY-FIXTURE")).toBeVisible();
 await expect(page.getByRole("list",{name:"Order processing stages"}).locator('[aria-current="step"]')).toContainText("Order received");
 const paynowBtn=page.getByRole("button",{name:"Pay online with Paynow"});
 await expect(paynowBtn).toBeVisible();
 await expect(paynowBtn.locator('img[alt*="Paynow"]')).toBeAttached();
 await page.reload();
 await expect(page.getByText("Order reference: DELIVERY-FIXTURE")).toBeVisible();
 expect(writes).toBe(1);
 expect(errors).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test("carousel shows description and price only on the focused card",async({page})=>{
 await page.route("**/rest/v1/rpc/list_storefront_home_carousel",async route=>{
  const headers={"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
  if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
  return route.fulfill({headers,json:Array.from({length:3},(_,i)=>({stock_item_id:"00000000-0000-4000-8000-00000000010"+(i+1),title:"Hero fixture "+i,caption:"Caption fixture "+i,image_path:null,qty_saleable:2,unit_price:11+i,currency:"USD",discount_kind:"none",discount_value:0,discount_description:null}))});
 });
 await page.emulateMedia({reducedMotion:"reduce"});
 await page.goto("/");
 const hero=page.getByRole("region",{name:"Featured parts",exact:true});
 await expect(hero.getByRole("link",{name:/Hero fixture 0: view part/})).toContainText("11.00");
 await expect(hero.getByText("Caption fixture 1",{exact:true})).toHaveCount(0);
 await expect(hero.getByText("Caption fixture 2",{exact:true})).toHaveCount(0);
 await hero.locator("label[for=\"item-2\"]").last().click();
 await expect(hero.getByRole("link",{name:/Hero fixture 1: view part/})).toContainText("12.00");
 await expect(hero.getByText("Caption fixture 0",{exact:true})).toHaveCount(0);
});
test("integrated photo search requires consent and sign-in for AI requests",async({page})=>{
 await page.goto("/");
 await page.getByRole("button",{name:"Search by photo"}).click();
 const dialog=page.getByRole("dialog",{name:"Search by photo"});
 await expect(dialog).toBeVisible();
 await expect(dialog.getByRole("button",{name:"Find possible matches"})).toBeDisabled();
 await dialog.getByLabel("Describe the part").fill("Nissan oil filter");
 await expect(dialog.getByRole("button",{name:"Find possible matches"})).toBeDisabled();
 await dialog.getByRole("checkbox").check();
 await dialog.getByRole("button",{name:"Find possible matches"}).click();
 await expect(dialog.getByRole("link",{name:"Sign in",exact:true})).toBeVisible();
 await dialog.getByRole("button",{name:"Close",exact:true}).click();
 await expect(dialog).toBeHidden();
});

test("unified suggestions hydrate a typo-tolerant search hit without exposing private identifiers",async({page})=>{
 const requested:string[]=[];
 await page.route("**/functions/v1/storefront-assistant?mode=suggest",async route=>{
  const headers={"access-control-allow-origin":"*","access-control-allow-headers":"apikey,authorization,content-type,x-client-info","access-control-allow-methods":"GET,POST,OPTIONS"};
  if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
  const body=route.request().postDataJSON();
  requested.push(body.query);expect(body.limit).toBe(5);
  return route.fulfill({headers,json:{matches:[{id:itemId,name:"Nissan service filter",category:"Filters"}]}});
 });
 await page.goto("/");
 await page.getByRole("textbox",{name:"Search parts"}).fill("filtar");
 const hit=page.locator("#live-part-suggestions").getByRole("link",{name:/Nissan service filter/});
 await expect(hit).toBeVisible({timeout:15000});
 await expect(hit).toHaveAttribute("href", "/parts/"+itemId);
 expect(requested).toContain("filtar");
});
