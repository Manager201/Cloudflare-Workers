// worker.js: receives Telegram updates and passes them to the right file.
import { handleInlineQuery, reportError } from "./imdb.js";

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") {
      return new Response("Telegram Multi-Utility Worker is Running!");
    }

    try {
      const update = await request.json();

      if (update.inline_query) {
        // Reply "OK" to Telegram at once and finish the search in the background
        ctx.waitUntil(
          handleInlineQuery(update.inline_query, env)
            .catch((err) => reportError(env, "IMDb search crashed", err))
        );
      }

      // Future features (group forwarding, message editing) go here
    } catch (err) {
      ctx.waitUntil(reportError(env, "Worker could not read the update", err));
    }

    // Always OK, otherwise Telegram keeps resending the same update
    return new Response("OK");
  }
};
