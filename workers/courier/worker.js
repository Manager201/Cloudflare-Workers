// Vareon X-link bot: Telegram webhook -> x.com link -> direct media link
// Secrets needed: BOT_TOKEN, WEBHOOK_SECRET/

const ALLOWED_USERS = new Set([5210449511, 1074000261, 1303869964]);
const MAX_ITEMS = 10;
const CHANNEL_ID = "-1005647994586";
const UA = { "User-Agent": "Mozilla/5.0 (compatible; VareonBot/1.0)" };

// Only x.com links (www. and mobile. are still x.com)
const X_LINK = /https?:\/\/(?:www\.|mobile\.)?x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;
// Telegram-style HTML tags (opening tag only) -> "format me" mode
const HTML_TAG = /<(b|strong|i|em|u|ins|s|strike|del|a|code|pre|blockquote|tg-spoiler)[\s>]/i;
const WA_LABEL = "📲 Click here to send this on WhatsApp";
const PREVIEW_PREFIX = "https://img.code-pulse.workers.dev/p?u=";

const WELCOME =
  "Hi! Send me any x.com post link and I will reply with the direct link " +
  "of its video, photo or GIF.";

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok");

    // Reject anything that is not from Telegram with our secret
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }

    let update;
    try { update = await request.json(); } catch { return new Response("ok"); }
    // Button taps arrive as callback_query, not as messages
    if (update.callback_query) {
      return handleCallback(update.callback_query, env);
    }

    const msg = update.message || update.edited_message;
    if (!msg || !msg.from) return new Response("ok");

    // Private bot: ignore everyone else silently
    if (!ALLOWED_USERS.has(msg.from.id)) return new Response("ok");

    const chatId = msg.chat.id;
    const replyTo = msg.message_id;
    const text = msg.text || "";

    // /start (also matches "/start@YourBot")
    if (/^\/start(@\w+)?(\s|$)/i.test(text)) {
      return reply(chatId, replyTo, WELCOME, false);
    }
    // Pasted AI reply with Telegram HTML tags -> send it back formatted
    if (HTML_TAG.test(text)) {
      return formatReply(chatId, replyTo, text, env);
    }

    const links = extractXLinks(msg);
    if (!links.length) return new Response("ok");

    // Collect media for all links found in the message
    const results = await Promise.all(links.map((l) => getMedia(l.user, l.id)));
    const items = [...new Set(results.flat().map(cleanUrl))].slice(0, MAX_ITEMS);

    if (!items.length) {
      const failed = results.every((r) => r === null);
      return reply(
        chatId,
        replyTo,
        failed
          ? "Could not reach the X APIs right now. Try again in a moment."
          : "No video, photo or GIF found in this post.",
        false
      );
    }

    // One message, one link per line. Preview is shown for the first link.
    return reply(chatId, replyTo, items.join("\n"), true, items[0]);
  },
};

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

  // Only your allowed users, only our button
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
    await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "Posted ✅" });
    // Remove the button so it can't be posted twice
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
  let thumb = hrefMatch ? hrefMatch[1] : "";

  // WhatsApp cannot hide links: drop the first (thumbnail) one but keep its word
  let first = true;
  s = s.replace(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, url, label) => {
    if (first) { first = false; return label; }
    return `${label} (${url})`;
  });

  // No hidden link: use a bare link and remove it from the text
  if (!thumb) {
    const bare = s.match(/https?:\/\/[^\s<"]+/i);
    if (bare) { thumb = bare[0]; s = s.replace(bare[0], ""); }
  }

  const wrap = (tags, mark) => {
    const re = new RegExp(`<(${tags})>(\\s*)([\\s\\S]*?)(\\s*)<\\/\\1>`, "gi");
    s = s.replace(re, (m, t, a, inner, b) => (inner ? `${a}${mark}${inner}${mark}${b}` : a + b));
  };
  s = s.replace(/<pre>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, "```$1```");
  s = s.replace(/<pre>([\s\S]*?)<\/pre>/gi, "```$1```");
  wrap("b|strong", "*");
  wrap("i|em", "_");
  wrap("s|strike|del", "~");
  wrap("code", "`");

  // Blockquote -> "> " on every line
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (m, inner) =>
    "\n" + inner.trim().split("\n").map((l) => "> " + l.trim()).join("\n") + "\n");

  s = s.replace(/<\/?(u|ins|tg-spoiler|span)[^>]*>/gi, "");
  s = s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

  s = s.replace(/\n{3,}/g, "\n\n");
  s = s.replace(/\n{2,}(?=> )/g, "\n"); // no blank line before or between quotes
  s = s.replace(/[ \t]+\n/g, "\n").trim();

  return (thumb ? PREVIEW_PREFIX + thumb + "\n\n" : "") + s;
}

function buildWhatsAppLink(html) {
  const text = htmlToWhatsApp(html);
  if (!text) return "";
  // encodeURIComponent skips ! ' ( ) * ~ so encode those too
  const enc = encodeURIComponent(text).replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return "https://wa.me/?text=" + enc;
}

// Rebuild a message without the WhatsApp line, from Telegram's own text + formatting
function stripWaLine(msg) {
  const text = msg.text || "";
  const cut = text.lastIndexOf(WA_LABEL);
  const clean = (cut >= 0 ? text.slice(0, cut) : text).trimEnd();
  const entities = (msg.entities || [])
    .filter((e) => e.offset < clean.length)
    .map((e) => ({ ...e, length: Math.min(e.length, clean.length - e.offset) }));
  return { text: clean, entities };
}
// Sends pasted HTML back with formatting. If Telegram rejects the HTML,
// sends the raw text as plain text with the error, so you are never left in silence.
async function formatReply(chatId, replyTo, html, env) {
  // Remove citation-style markers like [1], [2, 3], [source 4] (and the space before them)
  html = html.replace(/ ?\[[^\]]*\]/g, "");
  const firstLink = (html.match(/href="([^"]+)"/i) || [])[1];

  const send = async (text, useHtml) => {
    const body = {
      chat_id: chatId,
      text,
      reply_to_message_id: replyTo,
      allow_sending_without_reply: true,
      link_preview_options: useHtml && firstLink
        ? { is_disabled: false, url: firstLink, prefer_large_media: true }
        : { is_disabled: true },
    };
    if (useHtml) body.parse_mode = "HTML";
    if (useHtml) {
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

  const waLink = buildWhatsAppLink(html);
  const withWa = waLink ? `${html}\n\n<a href="${waLink}">${WA_LABEL}</a>` : html;

  let first = await send(withWa, true);
  if (!first.ok && waLink) {
    // Telegram may refuse a very long link: send without it and say so
    first = await send(html, true);
    if (first.ok) await send("WhatsApp link was too long for Telegram, so it was left out.", false);
  }
  if (!first.ok) {
    await send(`HTML error: ${first.description}\n\n${html}`, false);
  }
  return new Response("ok");
}

function extractXLinks(msg) {
  let text = msg.text || msg.caption || "";
  // Also catch links hidden behind text (text_link entities)
  for (const e of msg.entities || msg.caption_entities || []) {
    if (e.type === "text_link" && e.url) text += " " + e.url;
  }
  const found = new Map();
  for (const m of text.matchAll(X_LINK)) {
    if (!found.has(m[2])) found.set(m[2], { user: m[1], id: m[2] });
  }
  return [...found.values()];
}

// Removes the "?tag=29" part only, keeps any other query parameters
function cleanUrl(u) {
  try {
    const x = new URL(u);
    x.searchParams.delete("tag");
    return x.toString();
  } catch {
    return u;
  }
}

// ---------- Media fetching ----------

// Returns array of media URLs, or null if both APIs failed
async function getMedia(user, id) {
  const path = `/${user}/status/${id}`;

  // Start both at once for speed; prefer FXTwitter's answer
  const fxP = fetchJson("https://api.fxtwitter.com" + path);
  const vxP = fetchJson("https://api.vxtwitter.com" + path);

  const fx = await fxP;
  const fxMedia = fx ? fromFx(fx) : [];
  if (fxMedia.length) return fxMedia;

  const vx = await vxP;
  const vxMedia = vx ? fromVx(vx) : [];
  if (vxMedia.length) return vxMedia;

  return fx || vx ? [] : null;
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function fromFx(data) {
  const tweet = data.tweet;
  if (!tweet) return [];
  let out = fxMediaList(tweet.media);
  if (!out.length) out = fxMediaList(tweet.quote && tweet.quote.media); // quote tweet
  return out;
}

function fxMediaList(media) {
  if (!media) return [];
  const all = Array.isArray(media.all)
    ? media.all
    : [...(media.photos || []), ...(media.videos || [])];
  const out = [];
  for (const m of all) {
    if (m.type === "photo" && m.url) out.push(m.url);
    else if ((m.type === "video" || m.type === "gif") && (m.url || m.formats)) {
      out.push(bestVideo(m));
    }
  }
  return out.filter(Boolean);
}

// Pick highest-bitrate mp4 if quality options exist
function bestVideo(m) {
  if (Array.isArray(m.formats) && m.formats.length) {
    const mp4s = m.formats.filter((f) => f.url && (!f.container || f.container === "mp4"));
    if (mp4s.length) {
      mp4s.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return mp4s[0].url;
    }
  }
  return m.url;
}

function fromVx(data) {
  let out = vxMediaList(data.media_extended);
  if (!out.length && data.qrt) out = vxMediaList(data.qrt.media_extended); // quote tweet
  return out;
}

function vxMediaList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m.url && (m.type === "video" || m.type === "gif" || m.type === "image"))
    .map((m) => m.url);
}
