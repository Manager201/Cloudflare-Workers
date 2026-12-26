// backup.js: "via" tag remover and delayed silent copy.
// Variables: SOURCE_CHAT_ID, TARGET_CHAT_ID (required), DELAY_MINUTES (optional, default 5)
import { DurableObject } from "cloudflare:workers";
import { telegram, reportError } from "./imdb.js";

const CONTENT = ["text", "photo", "video", "document", "audio", "animation", "voice",
  "video_note", "sticker", "poll", "location", "venue", "contact", "dice"];
const BATCH = 100;      // Telegram's limit for copyMessages

const queue = (env) => env.BACKUP.get(env.BACKUP.idFromName("main"));
const delayMs = (env) => (Number(env.DELAY_MINUTES) > 0 ? Number(env.DELAY_MINUTES) : 5) * 60 * 1000;

export async function handleChatMessage(msg, isEdit, env) {
  const chatId = String(msg.chat.id);
  const source = String(env.SOURCE_CHAT_ID || "").trim();
  const target = String(env.TARGET_CHAT_ID || "").trim();
  if (chatId !== source && chatId !== target) return; // ignore every other chat

  const fromSource = chatId === source && source !== target;

  if (isEdit) {
    if (fromSource) await queue(env).touch(delayMs(env));
    return;
  }

  let messageId = msg.message_id;

  // Inline message from this bot: repost it without the "via" tag
  const botId = Number(env.BOT_TOKEN.split(":")[0]);
  if (msg.via_bot?.id === botId && msg.text) {
    try {
      const sent = await telegram(env, "sendMessage", {
        chat_id: msg.chat.id,
        message_thread_id: msg.is_topic_message ? msg.message_thread_id : undefined,
        text: msg.text,
        entities: msg.entities,
        link_preview_options: msg.link_preview_options,
        disable_notification: true
      });
      messageId = sent.message_id; // the bot never receives its own post, so queue it here
      await telegram(env, "deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id });
    } catch (err) {
      await reportError(env, "Could not remove via tag", err);
    }
  }

  // Service messages (pins, joins and so on) are not queued
  if (fromSource && CONTENT.some((key) => key in msg)) {
    await queue(env).add(messageId, delayMs(env));
  }
}

export class BackupQueue extends DurableObject {
  async add(messageId, delay) {
    // Padding keeps the IDs in number order
    await this.ctx.storage.put(`m:${String(messageId).padStart(12, "0")}`, messageId);
    await this.ctx.storage.setAlarm(Date.now() + delay); // restarts the timer
  }

  async touch(delay) {
    const waiting = await this.ctx.storage.list({ prefix: "m:", limit: 1 });
    if (waiting.size) await this.ctx.storage.setAlarm(Date.now() + delay);
  }

  // Runs after the quiet period
  async alarm() {
    const env = this.env;
    // Messages arriving during the copy are not in this list, so they wait their turn
    const entries = [...await this.ctx.storage.list({ prefix: "m:", limit: 1000 })];

    const target = { chat_id: env.TARGET_CHAT_ID, from_chat_id: env.SOURCE_CHAT_ID, disable_notification: true };
    // Telegram asked us to slow down: keep what is left and continue later
    const later = (err) => this.ctx.storage.setAlarm(Date.now() + (err.retryAfter + 1) * 1000);

    for (let i = 0; i < entries.length; i += BATCH) {
      const batch = entries.slice(i, i + BATCH);
      const keys = batch.map(([key]) => key);
      const ids = batch.map(([, id]) => id);

      try {
        const copied = await telegram(env, "copyMessages", { ...target, message_ids: ids });
        console.log(`Copied ${copied.length} of ${ids.length} messages`);
        await this.ctx.storage.delete(keys);
        continue;
      } catch (err) {
        if (err.retryAfter) return later(err);
        await reportError(env, `Batch copy failed for IDs ${ids.join(", ")}`, err);
        // After a timeout Telegram may still have copied them, so never send again
        if (!err.message.includes("Bad Request")) {
          await this.ctx.storage.delete(keys);
          continue;
        }
      }

      // One message is causing trouble: copy one by one, each only once
      for (const [key, id] of batch) {
        try {
          await telegram(env, "copyMessage", { ...target, message_id: id });
        } catch (err) {
          if (err.retryAfter) return later(err);
          console.error(`Skipped message ${id}: ${err.message}`);
        }
        await this.ctx.storage.delete(key);
      }
    }

    const left = await this.ctx.storage.list({ prefix: "m:", limit: 1 });
    if (left.size && !(await this.ctx.storage.getAlarm())) {
      await this.ctx.storage.setAlarm(Date.now() + delayMs(env));
    }
  }
}
