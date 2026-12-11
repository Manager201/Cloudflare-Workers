// Vareon Telegram & WhatsApp bot: auth, routing, channel posting, and HTML/link handling
// Secrets needed: BOT_TOKEN, WEBHOOK_SECRET

import { resolveMessageMedia } from "./x-media.js";

const ALLOWED_USERS = new Set([5210449511, 1074000261, 1303869964]);
const CHANNEL_ID = "-1005647994586";

const WA_LABEL = "📲 Click here to send this on WhatsApp";
const PREVIEW_PREFIX = "https://img.code-pulse.workers.dev/p?u=";

// Matches links beginning with https://x.com/<user>/status/<id>
const STRICT_X_LINK = /https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;

// Direct media / worker preview links pasted at the start of a message
const DIRECT_MEDIA_START =
  /^https:\/\/(?:(?:video|pbs)\.twimg\.com\/|[A-Za-z0-9-]+\.workers\.dev\/)\S*/i;

// Telegram-style HTML tags (opening tag only)
const HTML_TAG =
  /<(b|strong|i|em|u|ins|s|strike|del|a|code|pre|blockquote|tg-spoiler)[\s>]/i;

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

    // 4. Telegram hyperlinked text (text_link entity)
    const textLink = (msg.entities || msg.caption_entities || []).find(
      (e) => e.type === "text_link" && e.url
    );
    if (textLink) {
      const label = rawText.slice(textLink.offset, textLink.offset + textLink.length).trim();
      const rest = (
        rawText.slice(0, textLink.offset) +
        rawText.slice(textLink.offset + textLink.length)
      ).trim();
      const extraLine = rest ? `\n${escapeHtml(rest)}` : "";
      const html = `<a href="${escapeAttr(textLink.url)}">${escapeHtml(label || textLink.url)}</a>${extraLine}`;
      return formatReply(chatId, replyTo, html, env, {
        waOverrideText: buildTextLinkWhatsAppText(label, textLink.url, rest),
      });
    }

    // 5. General text or HTML message -> handle via HTML formatting flow
    if (!trimmed) return new Response("ok");
    return handleOtherMessage(chatId, replyTo, rawText, env);
  },
};

// ---------- Route handlers ----------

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

async function handleDirectMediaMessage(chatId, replyTo, trimmed, env) {
  const match = trimmed.match(/^(\S+)([\s\S]*)$/);
  const url = match ? match[1] : trimmed;
  const extraText = match && match[2] ? match[2].trim() : "";

  const tgHtml = extraText
    ? `${escapeHtml(url)}\n${escapeHtml(extraText)}`
    : escapeHtml(url);

  const waUrl = decodeWorkerMediaParams(url);
  const waText = extraText ? `${waUrl}\n${extraText}` : waUrl;

  return formatReply(chatId, replyTo, tgHtml, env, {
    previewUrl: url,
    waOverrideText: waText,
  });
}

// Handles general plain messages and HTML-formatted messages
async function handleOtherMessage(chatId, replyTo, rawText, env) {
  const html = HTML_TAG.test(rawText) ? rawText : escapeHtml(rawText);
  return formatReply(chatId, replyTo, html, env);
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

// ---------- URL & HTML helpers ----------
function decodeWorkerMediaParams(rawUrl) {
  let s = String(rawUrl || "").replace(/&amp;/gi, "&");

  // Decode any nested %3D / %26 / %3A / %2F around v= and t= if needed
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep as-is if already partially decoded or containing raw special chars
  }

  const fixFormat = (urlStr) =>
    urlStr.replace(/\?format=([a-z0-9]+)(?=&|\s|$)/gi, ".$1");

  try {
    const parsed = new URL(s);
    if (!parsed.hostname.endsWith(".workers.dev")) return fixFormat(s);

    const parts = [];
    for (const [key, val] of parsed.searchParams.entries()) {
      if (key === "v" || key === "t" || key === "u") {
        let decoded = val;
        try {
          decoded = decodeURIComponent(val);
        } catch {
          decoded = val;
        }
        parts.push(`${key}=${decoded}`);
      } else {
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(val)}`);
      }
    }

    const originAndPath = `${parsed.origin}${parsed.pathname}`;
    const built = parts.length ? `${originAndPath}?${parts.join("&")}` : originAndPath;
    return fixFormat(built);
  } catch {
    return fixFormat(s);
  }
}

function buildTextLinkWhatsAppText(label, url, extraText) {
  const cleanUrl = decodeWorkerMediaParams(url);
  const lines = [];
  if (label) lines.push(label);
  lines.push(cleanUrl);
  if (extraText) lines.push(extraText);
  return lines.join("\n");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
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

// Telegram HTML -> WhatsApp text. The thumbnail link goes on top with your preview prefix.
function htmlToWhatsApp(html) {
  let s = html;
  const hrefMatch = s.match(/href="([^"]+)"/i);
  let thumb = hrefMatch ? decodeWorkerMediaParams(hrefMatch[1]) : "";

  let first = true;
  s = s.replace(
    /<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    (m, url, label) => {
      const cleanUrl = decodeWorkerMediaParams(url);
      if (first) {
        first = false;
        return label;
      }
      return `${label} (${cleanUrl})`;
    }
  );

  if (!thumb) {
    const bare = s.match(/https?:\/\/[^\s<"]+/i);
    if (bare) {
      thumb = decodeWorkerMediaParams(bare[0]);
      s = s.replace(bare[0], "");
    }
  }

  const wrap = (tags, mark) => {
    const re = new RegExp(`<(${tags})>(\\s*)([\\s\\S]*?)(\\s*)<\\/\\1>`, "gi");
    s = s.replace(re, (m, t, a, inner, b) =>
      inner ? `${a}${mark}${inner}${mark}${b}` : a + b
    );
  };
  s = s.replace(
    /<pre>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    "```$1```"
  );
  s = s.replace(/<pre>([\s\S]*?)<\/pre>/gi, "```$1```");
  wrap("b|strong", "*");
  wrap("i|em", "_");
  wrap("s|strike|del", "~");
  wrap("code", "`");

  s = s.replace(
    /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (m, inner) =>
      "\n" +
      inner
        .trim()
        .split("\n")
        .map((l) => "> " + l.trim())
        .join("\n") +
      "\n"
  );

  s = s.replace(/<\/?(u|ins|tg-spoiler|span)[^>]*>/gi, "");
  s = s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

  s = s.replace(/\n{3,}/g, "\n\n");
  s = s.replace(/\n{2,}(?=> )/g, "\n");
  s = s.replace(/[ \t]+\n/g, "\n").trim();

  const alreadyPreview = /^https?:\/\/[^/]+\.workers\.dev\/p\?/i.test(thumb);
  return (thumb ? (alreadyPreview ? "" : PREVIEW_PREFIX) + thumb + "\n\n" : "") + s;
}

function buildWhatsAppLink(html, overrideText = "") {
  const text = overrideText || htmlToWhatsApp(html);
  if (!text) return "";
  const enc = encodeURIComponent(text).replace(/[!'()*~]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return "https://wa.me/?text=" + enc;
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

async function formatReply(chatId, replyTo, html, env, opts = {}) {
  html = html.replace(/ ?\[[^\]]*\]/g, "");
  const firstLink =
    opts.previewUrl || (html.match(/href="([^"]+)"/i) || [])[1];

  const send = async (text, useHtml) => {
    const body = {
      chat_id: chatId,
      text,
      reply_to_message_id: replyTo,
      allow_sending_without_reply: true,
      link_preview_options:
        useHtml && firstLink
          ? { is_disabled: false, url: firstLink, prefer_large_media: true }
          : { is_disabled: true },
    };
    if (useHtml) {
      body.parse_mode = "HTML";
      body.reply_markup = {
        inline_keyboard: [[{ text: "📢 Send to channel", callback_data: "post" }]],
      };
    }
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      return await res.json();
    } catch {
      return { ok: false, description: "network error" };
    }
  };

  const waLink = buildWhatsAppLink(html, opts.waOverrideText || "");
  const withWa = waLink ? `${html}\n\n<a href="${waLink}">${WA_LABEL}</a>` : html;

  let first = await send(withWa, true);
  if (!first.ok && waLink) {
    first = await send(html, true);
    if (first.ok)
      await send(
        "WhatsApp link was too long for Telegram, so it was left out.",
        false
      );
  }
  if (!first.ok) {
    await send(`HTML error: ${first.description}\n\n${html}`, false);
  }
  return new Response("ok");
}
