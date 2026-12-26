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
      const msg = update.message || update.channel_post;
      const botId = Number(env.BOT_TOKEN.split(":")[0]);
      if (msg?.via_bot?.id === botId && msg.text) {
        ctx.waitUntil(
          removeViaTag(msg, env)
            .catch((err) => reportError(env, "Could not remove via tag", err))
        );
      }
    } catch (err) {
      ctx.waitUntil(reportError(env, "Worker could not read the update", err));
    }

    // Always OK, otherwise Telegram keeps resending the same update
    return new Response("OK");
  }
};

async function removeViaTag(msg, env) {
  const call = async (method, body) => {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`${method}: ${data.description}`);
  };

  // Send first, delete after, so nothing is lost if sending fails
  await call("sendMessage", {
    chat_id: msg.chat.id,
    message_thread_id: msg.is_topic_message ? msg.message_thread_id : undefined,
    text: msg.text,
    entities: msg.entities,                         // keeps bold and links
    link_preview_options: msg.link_preview_options  // keeps the large poster
  });
  await call("deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id });
}
