import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The tests describe the Worker here instead of reading wrangler.jsonc: that file binds
// Cloudflare's real models, which a test must never call. The engine chain under test is the
// Gemini adapter with a faked network; the Workers AI adapter is tested with a faked binding.
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      miniflare: {
        compatibilityDate: "2026-12-01",
        durableObjects: { BOT: { className: "FamilyBot", useSQLite: true } },
        bindings: {
          TIMEZONE: "Asia/Jerusalem",
          MODEL_CHAIN: "gemini:gemini-3.5-flash,gemini:gemini-3.8-flash,gemini:gemini-4-hydrogen,~gemini:gemini-3.1-flash-lite",
          INGEST_CHAIN: "gemini:gemini-4-hydrogen,gemini:gemini-3.8-flash,gemini:gemini-3.5-flash",
          TELEGRAM_BOT_TOKEN: "424242:test-token",
          TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
          GEMINI_API_KEY: "test-gemini-key",
          JOIN_CODE: "open-sesame-family-01",
          ADMIN_CODE: "open-sesame-owner-0001",
        },
      },
    }),
  ],
});
