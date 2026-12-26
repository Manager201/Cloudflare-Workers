// worker.js: checks who is calling and passes each update to the right file.
import { handleInlineQuery, reportError } from "./imdb.js";
import { handleChatMessage } from "./backup.js";

// Cloudflare needs the Durable Object class exported from the main file
export { BackupQueue } from "./backup.js";

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") {
      return new Response("Telegram Multi-Utility Worker is Running!");
    }

    // Only Telegram knows this secret. Without it, anyone could send fake updates.
    if (!env.WEBHOOK_SECRET ||
        request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      console.error("Rejected request: WEBHOOK_SECRET is missing or does not match");
      return new Response("Forbidden", { status: 403 });
    }

    // Run in the background, so Telegram gets "OK" at once
    const run = (promise, where) =>
      ctx.waitUntil(promise.catch((err) => reportError(env, where, err)));

    try {
      const update = await request.json();
      const message = update.message || update.channel_post;
      const edited = update.edited_message || update.edited_channel_post;

      if (update.inline_query) {
        run(handleInlineQuery(update.inline_query, env), "IMDb search crashed");
      } else if (message || edited) {
        run(handleChatMessage(message || edited, Boolean(edited), env), "Message handling failed");
      }
    } catch (err) {
      run(Promise.reject(err), "Worker could not read the update");
    }

    return new Response("OK");
  }
};
