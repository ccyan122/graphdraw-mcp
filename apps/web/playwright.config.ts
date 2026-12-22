import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/.output",
  timeout: 20_000,
  fullyParallel: true,
  workers: 4,
  use: {
    baseURL: "http://127.0.0.1:5173",
    channel: "chrome", // 설치된 Chrome을 쓴다. 없으면 `playwright install chromium` 후 이 줄을 지운다
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    trace: "retain-on-failure",
  },
  webServer: { command: "pnpm dev", url: "http://127.0.0.1:5173", reuseExistingServer: true },
});
