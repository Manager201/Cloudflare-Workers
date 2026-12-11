// Dedicated X link extractor and direct media resolver

export const MAX_ITEMS = 10;
export const UA = { "User-Agent": "Mozilla/5.0 (compatible; VareonBot/1.0)" };

// Only x.com links (www. and mobile. are still x.com)
export const X_LINK =
  /https?:\/\/(?:www\.|mobile\.)?x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;

export function extractXLinks(msg) {
  let text = msg.text || msg.caption || "";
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
export function cleanUrl(u) {
  try {
    const x = new URL(u);
    x.searchParams.delete("tag");
    return x.toString();
  } catch {
    return u;
  }
}

// Returns array of media URLs, or null if both APIs failed
export async function getMedia(user, id) {
  const path = `/${user}/status/${id}`;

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

// Convenience helper: extracts links from a Telegram message and returns final URLs
// Returns { items: string[], failed: boolean }
export async function resolveMessageMedia(msg, maxItems = MAX_ITEMS) {
  const links = extractXLinks(msg);
  if (!links.length) return { items: [], failed: false, hasLinks: false };

  const results = await Promise.all(links.map((l) => getMedia(l.user, l.id)));
  const items = [...new Set(results.flat().map(cleanUrl))].slice(0, maxItems);
  const failed = items.length === 0 && results.every((r) => r === null);

  return { items, failed, hasLinks: true };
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
  if (!out.length) out = fxMediaList(tweet.quote && tweet.quote.media);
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

function bestVideo(m) {
  if (Array.isArray(m.formats) && m.formats.length) {
    const mp4s = m.formats.filter(
      (f) => f.url && (!f.container || f.container === "mp4")
    );
    if (mp4s.length) {
      mp4s.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return mp4s[0].url;
    }
  }
  return m.url;
}

function fromVx(data) {
  let out = vxMediaList(data.media_extended);
  if (!out.length && data.qrt) out = vxMediaList(data.qrt.media_extended);
  return out;
}

function vxMediaList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m.url && (m.type === "video" || m.type === "gif" || m.type === "image"))
    .map((m) => m.url);
}
