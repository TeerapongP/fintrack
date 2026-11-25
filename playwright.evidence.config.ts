import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

/** Evidence run: records a video and a screenshot for every test under evidence/artifacts. */
export default defineConfig({
  testDir: "./e2e/evidence",
  outputDir: "./evidence/artifacts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 45_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    video: "on",
    screenshot: "on",
    trace: "off",
    // Headless Chromium hides scrollbars by default; keep them so themed scrollbars are visible in screenshots.
    launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, video: { mode: "on", size: { width: 1280, height: 800 } } } },
    {
      name: "mobile",
      grep: /\[M\]/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, video: { mode: "on", size: { width: 375, height: 812 } } },
    },
  ],
  webServer: {
    command: `pnpm exec next build && pnpm exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 300_000,
    env: { NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "" },
  },
});
