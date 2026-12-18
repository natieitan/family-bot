import type { Env as BotEnv } from "../src/bot";

declare global {
  namespace Cloudflare {
    interface Env extends BotEnv {}
  }
}
