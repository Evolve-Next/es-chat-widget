import { defineConfig, devices } from "@playwright/test";

/**
 * Web chat in real browsers, against the BUILT files in hosting/ (`npm run build` first). Nothing is served or fetched
 * from the network: tests/browser/harness.ts answers for the customer's site, both CDN hosts and the API.
 */
export default defineConfig({
  testDir: "tests/browser",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? "100%" : 4,
  timeout: 30_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { viewport: { width: 1280, height: 800 }, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1280, height: 800 } } },
    // Playwright's WebKit build. It is close to Safari but is not Safari
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 800 } } },
  ],
});
