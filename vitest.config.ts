import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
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
