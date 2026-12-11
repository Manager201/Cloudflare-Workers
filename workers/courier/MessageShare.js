// Dedicated module for direct media/preview links, HTML/text formatting,
// and WhatsApp share link generation

export const WA_LABEL = "📲 Click here to send this on WhatsApp";
export const PREVIEW_PREFIX = "https://img.code-pulse.workers.dev/p?u=";

// Direct media / worker preview links pasted at the start of a message
export const DIRECT_MEDIA_START =
  /^https:\/\/(?:(?:video|pbs)\.twimg\.com\/|[A-Za-z0-9-]+\.workers\.dev\/)\S*/i;

// Telegram-style HTML tags (opening tag only)
export const HTML_TAG =
  /<(b|strong|i|em|u|ins|s|strike|del|a|code|pre|blockquote|tg-spoiler)[\s>]/i;

// ---------- Route handlers ----------

export async function handleDirectMediaMessage(chatId, replyTo, trimmed, env) {
  const urlMatch = trimmed.match(
    /https:\/\/(?:(?:video|pbs)\.twimg\.com\/|[A-Za-z0-9-]+\.workers\.dev\/)\S*/i
  );
  const url = urlMatch ? urlMatch[0] : trimmed.trim();

  const restRaw = trimmed
    .replace(url, "")
    .replace(/^\s+/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();

  let tgHtml;
  if (restRaw) {
    const firstWordMatch = restRaw.match(/^(\S+)([\s\S]*)$/);
    const firstWord = firstWordMatch ? firstWordMatch[1] : restRaw;
    const afterFirstWord = firstWordMatch && firstWordMatch[2] ? firstWordMatch[2] : "";
    tgHtml = `<a href="${escapeAttr(url)}">${escapeHtml(firstWord)}</a>${escapeHtml(afterFirstWord)}`;
  } else {
    tgHtml = `<a href="${escapeAttr(url)}">Watch this video</a>`;
  }

  const waUrl = decodeWorkerMediaParams(url);
  const waText = restRaw ? `${waUrl}\n${restRaw}` : waUrl;

  return formatReply(chatId, replyTo, tgHtml, env, {
    previewUrl: url,
    waOverrideText: waText,
  });
}

export async function handleOtherMessage(chatId, replyTo, rawText, env) {
  const html = HTML_TAG.test(rawText) ? rawText : escapeHtml(rawText);
  return formatReply(chatId, replyTo, html, env);
}

// ---------- Telegram reply & WhatsApp formatting ----------

export async function formatReply(chatId, replyTo, html, env, opts = {}) {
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
    if (first.ok) {
      await send(
        "WhatsApp link was too long for Telegram, so it was left out.",
        false
      );
    }
  }
  if (!first.ok) {
    await send(`HTML error: ${first.description}\n\n${html}`, false);
  }
  return new Response("ok");
}

// Telegram HTML -> WhatsApp text. The thumbnail link goes on top with your preview prefix.
export function htmlToWhatsApp(html) {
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

export function buildWhatsAppLink(html, overrideText = "") {
  const text = overrideText || htmlToWhatsApp(html);
  if (!text) return "";
  const enc = encodeURIComponent(text).replace(/[!'()*~]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return "https://wa.me/?text=" + enc;
}

// ---------- URL & HTML helpers ----------

export function decodeWorkerMediaParams(rawUrl) {
  let s = String(rawUrl || "").replace(/&amp;/gi, "&");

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

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function escapeAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}
