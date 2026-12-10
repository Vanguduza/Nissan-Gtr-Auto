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
    }] : url.pathname.endsWith("/list_public_storefront_products") ? [{ stock_item_id: itemId, title: "Nissan service filter", qty_saleable: 5, unit_price: 12.5, currency: "USD", created_at: "2026-11-01T00:00:00Z", reorder_point: 1, category: "Filters", discount_kind: "none", discount_value: 0, discount_description: null, image_paths: [] }] : [];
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
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  }
});

test("empty guest cart cannot submit a financial mutation", async ({ page }) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (/prepare_customer_checkout|mark_.*settled|post_payment_entry/.test(request.url())) mutations.push(request.url());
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
  await expect(page.getByRole("navigation", { name: "Parts categories" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Shop actions" }).getByRole("link", { name: "Alerts" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Shop actions" }).getByRole("link", { name: "Wishlist" })).toHaveCount(0);
  await expect(page.getByText("FEATURED, NEWEST & TOP MOVERS", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Select vehicle/ })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search parts" }).or(page.getByRole("textbox", { name: "Search parts" }))).toBeVisible();
  await expect(page.getByRole("heading", { name: "Categories", exact: true })).toBeVisible();
});

test("anonymous shoppers can search and view a priced product without login", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search parts" }).fill("filter");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/shop" && url.searchParams.get("q") === "filter");
  await expect(page.getByText("Nissan service filter", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.getByRole("link", { name: "View", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === `/parts/${itemId}`);
  await expect(page.getByRole("heading", { name: "Nissan service filter" })).toBeVisible();
  await expect(page.getByText("USD 12.50", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to add to wishlist" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to cart", exact: true })).toBeVisible();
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
  await expect(page.getByRole("button", {name:"Customer login"})).toHaveAttribute("aria-pressed","true");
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
  await page.getByRole("spinbutton",{name:"Quantity for Nissan service filter"}).fill("2");
  await expect(page.getByText("USD 25.00",{exact:true})).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole("spinbutton",{name:"Quantity for Nissan service filter"})).toHaveValue("2");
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
