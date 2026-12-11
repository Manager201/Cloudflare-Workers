// Vareon Telegram bot command center: webhook auth, routing, X media, and channel callbacks
// Secrets needed: BOT_TOKEN, WEBHOOK_SECRET

import { resolveMessageMedia } from "./x-media.js";
import {
  DIRECT_MEDIA_START,
  WA_LABEL,
  handleDirectMediaMessage,
  handleOtherMessage,
} from "./MessageShare.js";

const ALLOWED_USERS = new Set([5210449511, 1074000261, 1303869964]);
const CHANNEL_ID = "-1005647994586";

// Matches links beginning with https://x.com/<user>/status/<id>
const STRICT_X_LINK = /https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;

const WELCOME =
  "Hi! Send me any https://x.com post link for direct media, a video.twimg.com / workers.dev link, " +
  "a normal message, or HTML-formatted text.";

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok");

    if (
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
      env.WEBHOOK_SECRET
    ) {
      return new Response("forbidden", { status: 403 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("ok");
    }

    if (update.callback_query) {
      return handleCallback(update.callback_query, env);
    }

    const msg = update.message || update.edited_message;
    if (!msg || !msg.from) return new Response("ok");

    if (!ALLOWED_USERS.has(msg.from.id)) return new Response("ok");

    const chatId = msg.chat.id;
    const replyTo = msg.message_id;
    const rawText = msg.text || msg.caption || "";
    const trimmed = rawText.trim();

    // 1. /start command
    if (/^\/start(@\w+)?(\s|$)/i.test(trimmed)) {
      return reply(chatId, replyTo, WELCOME, false);
    }

    // 2. Direct https://x.com link -> go straight to X media handler
    const xLinks = extractStrictXLinks(msg);
    if (xLinks.length > 0) {
      return handleXMedia(chatId, replyTo, msg);
    }

    // 3. Message starting with https:// video.twimg.com / pbs.twimg.com / *.workers.dev
    if (DIRECT_MEDIA_START.test(trimmed)) {
      return handleDirectMediaMessage(chatId, replyTo, trimmed, env);
    }

    // 4. General text or HTML message -> handle via MessageShare module
    if (!trimmed) return new Response("ok");
    return handleOtherMessage(chatId, replyTo, rawText, env);
  },
};

// ---------- X media route handler ----------

async function handleXMedia(chatId, replyTo, msg) {
  const { items, failed } = await resolveMessageMedia(msg);

  if (!items.length) {
    return reply(
      chatId,
      replyTo,
      failed
        ? "Could not reach the X APIs right now. Try again in a moment."
        : "No video, photo or GIF found in this post.",
      false
    );
  }

  return reply(chatId, replyTo, items.join("\n"), true, items[0]);
}

function extractStrictXLinks(msg) {
  let text = msg.text || msg.caption || "";
  for (const e of msg.entities || msg.caption_entities || []) {
    if (e.type === "text_link" && e.url) text += " " + e.url;
  }
  const found = new Map();
  for (const m of text.matchAll(STRICT_X_LINK)) {
    if (!found.has(m[2])) found.set(m[2], { user: m[1], id: m[2] });
  }
  return [...found.values()];
}

// ---------- Telegram helpers ----------

function reply(chatId, replyTo, text, preview, previewUrl) {
  const body = {
    method: "sendMessage",
    chat_id: chatId,
    text,
    reply_to_message_id: replyTo,
    allow_sending_without_reply: true,
    link_preview_options: preview
      ? { is_disabled: false, url: previewUrl, prefer_large_media: true }
      : { is_disabled: true },
  };
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}

async function handleCallback(cb, env) {
  const tg = (method, body) =>
    fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch(() => ({ ok: false, description: "network error" }));

  if (!ALLOWED_USERS.has(cb.from.id) || cb.data !== "post" || !cb.message) {
    await tg("answerCallbackQuery", { callback_query_id: cb.id });
    return new Response("ok");
  }

  const { text, entities } = stripWaLine(cb.message);
  const firstUrl =
    (entities.find((e) => e.type === "text_link") || {}).url ||
    (text.match(/https?:\/\/\S+/) || [])[0];

  const res = await tg("sendMessage", {
    chat_id: CHANNEL_ID,
    text,
    entities,
    link_preview_options: firstUrl
      ? { is_disabled: false, url: firstUrl, prefer_large_media: true }
      : { is_disabled: true },
  });

  if (res.ok) {
    await tg("answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "Posted ✅",
    });
    await tg("editMessageReplyMarkup", {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
  } else {
    await tg("answerCallbackQuery", {
      callback_query_id: cb.id,
      text: `Failed: ${res.description}`,
      show_alert: true,
    });
  }
  return new Response("ok");
}

function stripWaLine(msg) {
  const text = msg.text || "";
  const cut = text.lastIndexOf(WA_LABEL);
  const clean = (cut >= 0 ? text.slice(0, cut) : text).trimEnd();
  const entities = (msg.entities || [])
    .filter((e) => e.offset < clean.length)
    .map((e) => ({ ...e, length: Math.min(e.length, clean.length - e.offset) }));
  return { text: clean, entities };
}
