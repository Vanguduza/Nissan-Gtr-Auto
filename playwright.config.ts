import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.GTR_WEB_TEST_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid GTR_WEB_TEST_PORT");
const production = process.env.GTR_WEB_TEST_PRODUCTION === "1" || process.env.CI === "true";
const origin = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/web",
  fullyParallel: false,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  use: { baseURL: origin, trace: "retain-on-failure", screenshot: "only-on-failure" },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: `corepack pnpm --filter @gtr/web exec next ${production ? "start" : "dev --webpack"} --hostname 127.0.0.1 --port ${port}`,
    url: origin,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://api.nissangtrauto.co.zw",
      // Browser requests are intercepted with explicit fixtures. Never publish
      // this fixture value or treat these tests as provider acceptance.
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6Imh0dHBzOi8vYXBpLm5pc3Nhbmd0cmF1dG8uY28uencvYXV0aC92MSIsInByb2plY3RfcmVmIjoiNTNkMzliNWQtYmYxOS00Y2YxLTlhNWItMDkwNDE5MmQ5MGQxIiwiYXVkIjoiYXV0aGVudGljYXRlZCIsImV4cCI6NDEwMjQ0NDgwMH0.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      NEXT_PUBLIC_SITE_URL: origin,
      NEXT_PUBLIC_STOREFRONT_ASSISTANT_ENABLED: "1",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
